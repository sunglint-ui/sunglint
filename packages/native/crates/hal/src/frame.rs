use std::{
    any::Any,
    collections::VecDeque,
    iter,
    rc::Rc,
    sync::{Arc, Mutex},
};

use wgpu_hal::{self as hal, CommandEncoder as _, Device as _, Queue as _};
use wgpu_types as wgt;

use crate::{
    node_api::Result,
    platform::{self as gpu, Drawable, Timestamp},
    resources::{MappedBuffer, Owned},
};

const IN_FLIGHT: usize = 3;
const MAX_ASYNC_FLIGHTS: usize = 64;
const TIMING_CAPACITY: usize = 4096;

struct Arena {
    memory: Option<Rc<MappedBuffer>>,
    used: u64,
    usage: wgt::BufferUses,
    initial_size: u64,
}

impl Arena {
    fn new(usage: wgt::BufferUses, initial_size: u64) -> Self {
        Self {
            memory: None,
            used: 0,
            usage: usage | wgt::BufferUses::MAP_WRITE,
            initial_size,
        }
    }

    fn allocate(
        &mut self,
        device: &Rc<gpu::Device>,
        keep: &mut Vec<Rc<dyn Any>>,
        len: u64,
        alignment: u64,
    ) -> Result<(Rc<MappedBuffer>, u64)> {
        let mut offset = self.used.next_multiple_of(alignment);
        let end = offset.checked_add(len).ok_or("Upload arena overflow.")?;
        if self
            .memory
            .as_ref()
            .is_none_or(|memory| end > memory.buffer.size())
        {
            // The old arena can already be referenced by this frame's command buffer.
            let size = self
                .initial_size
                .max(end)
                .checked_next_power_of_two()
                .ok_or("Upload arena overflow.")?;
            let memory = Rc::new(MappedBuffer::new(device, size, self.usage)?);
            if let Some(previous) = self.memory.replace(memory) {
                keep.push(previous);
            }
            offset = 0;
        }
        self.used = offset + len;
        Ok((self.memory.as_ref().unwrap().clone(), offset))
    }

    fn reset(&mut self) {
        self.used = 0;
        // An exceptional large upload must not permanently grow every frame slot.
        if self
            .memory
            .as_ref()
            .is_some_and(|memory| memory.buffer.size() > self.initial_size * 16)
        {
            self.memory = None;
        }
    }
}

pub(crate) struct Frame {
    pub encoder: gpu::Encoder,
    device: Rc<gpu::Device>,
    upload: Arena,
    uniforms: Arena,
    uniform_alignment: u64,
    copy_alignment: u64,
    keep: Vec<Rc<dyn Any>>,
    encoding: bool,
}

impl Frame {
    fn new(
        device: &Rc<gpu::Device>,
        queue: &gpu::Queue,
        uniform_alignment: u64,
        copy_alignment: u64,
    ) -> Result<Self> {
        let encoder = unsafe {
            device.create_command_encoder(&hal::CommandEncoderDescriptor { label: None, queue })?
        };
        Ok(Self {
            encoder,
            device: device.clone(),
            uniform_alignment,
            copy_alignment,
            upload: Arena::new(
                wgt::BufferUses::COPY_SRC | wgt::BufferUses::VERTEX | wgt::BufferUses::INDEX,
                64 * 1024,
            ),
            uniforms: Arena::new(wgt::BufferUses::UNIFORM, 4 * 1024),
            keep: Vec::new(),
            encoding: false,
        })
    }

    pub fn retain<T: 'static>(&mut self, value: &Rc<T>) {
        self.keep.push(value.clone());
    }

    pub fn temporary<T: 'static>(&mut self, value: T) -> Rc<T> {
        let value = Rc::new(value);
        self.retain(&value);
        value
    }

    pub fn staging_alignment(&self) -> u64 {
        self.copy_alignment.max(4)
    }

    pub fn staging(&mut self, size: u64) -> Result<(Rc<MappedBuffer>, u64)> {
        let alignment = self.staging_alignment();
        self.upload
            .allocate(&self.device, &mut self.keep, size, alignment)
    }

    pub fn upload(&mut self, bytes: &[u8]) -> Result<(Rc<MappedBuffer>, u64)> {
        let (memory, offset) = self.staging(bytes.len() as u64)?;
        memory.write(offset, bytes);
        Ok((memory, offset))
    }

    pub fn uniform(&mut self, bytes: &[u8]) -> Result<(Rc<MappedBuffer>, u64)> {
        let (memory, offset) = self.uniforms.allocate(
            &self.device,
            &mut self.keep,
            bytes.len() as u64,
            self.uniform_alignment.max(256),
        )?;
        memory.write(offset, bytes);
        Ok((memory, offset))
    }

    fn reset(&mut self, command: gpu::Command) {
        unsafe { self.encoder.reset_all(iter::once(command)) };
        // Bind groups and views must be released before their textures and buffers.
        while self.keep.pop().is_some() {}
        self.uniforms.reset();
        self.upload.reset();
    }
}

impl Drop for Frame {
    fn drop(&mut self) {
        if self.encoding {
            unsafe { self.encoder.discard_encoding() };
        }
        while self.keep.pop().is_some() {}
    }
}

struct Flight {
    serial: u64,
    frame: Frame,
    command: gpu::Command,
    timestamp: Option<Timestamp>,
    drawables: [Option<Drawable>; 2],
}

pub(crate) struct Submission {
    flights: VecDeque<Flight>,
    idle: Vec<Frame>,
    fence: Option<Owned<gpu::Fence>>,
    pub queue: gpu::Queue,
    device: Rc<gpu::Device>,
    serial: u64,
    times: VecDeque<f64>,
    presented_times: Arc<Mutex<VecDeque<f64>>>,
    last_gpu_end: f64,
    uniform_alignment: u64,
    copy_alignment: u64,
}

impl Submission {
    pub fn new(
        device: &Rc<gpu::Device>,
        queue: gpu::Queue,
        uniform_alignment: u32,
        copy_alignment: u64,
    ) -> Result<Self> {
        let fence = unsafe { device.create_fence()? };
        Ok(Self {
            queue,
            fence: Some(Owned::new(device, fence, gpu::RawDevice::destroy_fence)),
            device: device.clone(),
            flights: VecDeque::new(),
            idle: Vec::new(),
            serial: 0,
            times: VecDeque::new(),
            presented_times: Arc::new(Mutex::new(VecDeque::new())),
            last_gpu_end: 0.0,
            uniform_alignment: u64::from(uniform_alignment),
            copy_alignment,
        })
    }

    pub fn fence(&self) -> &gpu::Fence {
        self.fence.as_ref().unwrap().raw()
    }

    fn completed(&mut self, finished: u64) {
        while self
            .flights
            .front()
            .is_some_and(|flight| flight.serial <= finished)
        {
            let Flight {
                mut frame,
                command,
                timestamp,
                drawables,
                ..
            } = self.flights.pop_front().unwrap();
            if let Some((start, end)) = timestamp.and_then(|time| time.interval()) {
                let elapsed = (end - start.max(self.last_gpu_end)).max(0.0) * 1000.0;
                self.last_gpu_end = self.last_gpu_end.max(end);
                if self.times.len() == TIMING_CAPACITY {
                    self.times.pop_front();
                }
                self.times.push_back(elapsed);
            }
            frame.reset(command);
            drop(drawables);
            if self.idle.len() < IN_FLIGHT {
                self.idle.push(frame);
            }
        }
    }

    pub fn poll(&mut self) -> Result<()> {
        if !self.flights.is_empty() {
            let finished = unsafe { self.device.get_fence_value(self.fence())? };
            self.completed(finished);
        }
        Ok(())
    }

    pub fn wait_all(&mut self) -> Result<()> {
        if !self.flights.is_empty() {
            if !unsafe { self.device.wait(self.fence(), self.serial, None)? } {
                return Err("GPU fence did not complete.".into());
            }
            self.poll()?;
        }
        Ok(())
    }

    pub fn begin(&mut self) -> Result<Frame> {
        self.poll()?;
        if self.flights.len() >= IN_FLIGHT {
            let first = self.flights.front().unwrap().serial;
            if !unsafe { self.device.wait(self.fence(), first, None)? } {
                return Err("GPU frame slot did not complete.".into());
            }
            self.poll()?;
        }
        self.begin_encoding()
    }

    /// Enqueue standalone work on the same queue without waiting for a render slot.
    pub fn begin_async(&mut self) -> Result<Frame> {
        self.poll()?;
        if self.flights.len() >= MAX_ASYNC_FLIGHTS {
            let first = self.flights.front().unwrap().serial;
            if !unsafe { self.device.wait(self.fence(), first, None)? } {
                return Err("GPU async submission slot did not complete.".into());
            }
            self.poll()?;
        }
        self.begin_encoding()
    }

    pub fn serial(&self) -> u64 {
        self.serial
    }

    pub fn is_complete(&mut self, serial: u64) -> Result<bool> {
        self.poll()?;
        Ok(self
            .flights
            .front()
            .is_none_or(|flight| flight.serial > serial))
    }

    fn begin_encoding(&mut self) -> Result<Frame> {
        let mut frame = match self.idle.pop() {
            Some(frame) => frame,
            None => Frame::new(
                &self.device,
                &self.queue,
                self.uniform_alignment,
                self.copy_alignment,
            )?,
        };
        unsafe { frame.encoder.begin_encoding(None)? };
        frame.encoding = true;
        Ok(frame)
    }

    pub fn submit(
        &mut self,
        frame: Frame,
        drawable: Option<Drawable>,
        show: bool,
        timed: bool,
    ) -> Result<bool> {
        self.submit_layered(frame, drawable, show, None, false, timed)
    }

    pub fn submit_layered(
        &mut self,
        mut frame: Frame,
        content_drawable: Option<Drawable>,
        show_content: bool,
        overlay_drawable: Option<Drawable>,
        show_overlay: bool,
        timed: bool,
    ) -> Result<bool> {
        let mut drawables = [content_drawable, overlay_drawable];
        let shows = [show_content, show_overlay];
        for (index, (drawable, show)) in drawables.iter().zip(shows).enumerate() {
            if show && let Some(drawable) = drawable {
                if index == 0 {
                    drawable.register_presented_handler(&self.presented_times);
                }
                drawable.schedule_present(&frame.encoder);
            }
        }
        let timestamp = if timed {
            Timestamp::new(&frame.encoder)
        } else {
            None
        };
        let command = unsafe { frame.encoder.end_encoding()? };
        frame.encoding = false;
        let serial = self
            .serial
            .checked_add(1)
            .ok_or("GPU fence sequence overflow.")?;
        let mut surfaces = Vec::with_capacity(2);
        for drawable in drawables.iter().flatten() {
            if let Some(surface) = drawable.surface_texture() {
                surfaces.push(surface);
            }
        }
        let submitted = unsafe {
            self.queue.submit(
                &[&command],
                surfaces.as_slice(),
                (self.fence(), serial),
            )
        };
        if let Err(error) = submitted {
            // Device loss can leave a command pending without its signal.
            let _ = unsafe { self.queue.wait_for_idle() };
            frame.reset(command);
            return Err(error.into());
        }
        self.serial = serial;
        let mut presented = true;
        let mut error: Option<Box<dyn std::error::Error>> = None;
        for (slot, show) in drawables.iter_mut().zip(shows) {
            if let Some(drawable) = slot {
                if show {
                    match drawable.present(&self.queue) {
                        Ok(ok) => presented &= ok,
                        Err(err) => {
                            presented = false;
                            if error.is_none() {
                                error = Some(err);
                            }
                        }
                    }
                } else {
                    drawable.discard();
                    presented = false;
                }
            }
        }
        // Even a failed presentation must keep everything used by the draw alive.
        self.flights.push_back(Flight {
            serial,
            frame,
            command,
            timestamp,
            drawables,
        });
        if let Some(err) = error {
            return Err(err);
        }
        Ok(presented)
    }

    pub fn timings(&mut self) -> Result<Vec<f64>> {
        self.poll()?;
        Ok(self.times.drain(..).collect())
    }

    pub fn presented_times(&mut self) -> Vec<f64> {
        self.presented_times
            .lock()
            .map(|mut times| times.drain(..).collect())
            .unwrap_or_default()
    }
    pub fn drain(&mut self) {
        if self.wait_all().is_err() {
            let _ = unsafe { self.queue.wait_for_idle() };
            self.completed(u64::MAX);
        }
    }
}

impl Drop for Submission {
    fn drop(&mut self) {
        self.drain();
    }
}
