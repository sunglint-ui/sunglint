use std::{collections::HashMap, iter, num::NonZeroU64, rc::Rc};

use wgpu_hal::{self as hal, CommandEncoder as _};
use wgpu_types as wgt;

use crate::{frame::Frame, node_api::Result, platform as gpu, resources::Buffer};

struct Write {
    buffer: Rc<Buffer>,
    offset: u64,
    bytes: Box<[u8]>,
}

pub(crate) struct StorageBuffers {
    buffers: HashMap<u32, Rc<Buffer>>,
    uninitialized: Vec<Rc<Buffer>>,
    writes: Vec<Write>,
    next_id: u32,
    max_size: u64,
}

impl StorageBuffers {
    pub fn new(max_size: u64) -> Self {
        Self {
            buffers: HashMap::new(),
            uninitialized: Vec::new(),
            writes: Vec::new(),
            next_id: 1,
            max_size,
        }
    }

    pub fn create(&mut self, device: &Rc<gpu::Device>, size: u32) -> Result<u32> {
        if size == 0 || !size.is_multiple_of(4) || u64::from(size) > self.max_size {
            return Err("Invalid storage buffer size.".into());
        }
        let buffer = Rc::new(Buffer::new(
            device,
            u64::from(size),
            wgt::BufferUses::COPY_DST
                | wgt::BufferUses::COPY_SRC
                | wgt::BufferUses::UNIFORM
                | wgt::BufferUses::STORAGE_READ_ONLY
                | wgt::BufferUses::STORAGE_READ_WRITE,
        )?);
        let id = allocate_id(&mut self.next_id)?;
        self.uninitialized.push(buffer.clone());
        self.buffers.insert(id, buffer);
        Ok(id)
    }

    pub fn get(&self, id: u32) -> Option<&Rc<Buffer>> {
        self.buffers.get(&id)
    }

    pub fn write(&mut self, id: u32, offset: u32, bytes: &[u8]) -> Result<()> {
        let buffer = self.get(id).ok_or("Unknown storage buffer.")?;
        if !offset.is_multiple_of(4)
            || !bytes.len().is_multiple_of(4)
            || u64::from(offset) + bytes.len() as u64 > buffer.size()
        {
            return Err("Invalid storage buffer write.".into());
        }
        if !bytes.is_empty() {
            self.writes.push(Write {
                buffer: buffer.clone(),
                offset: u64::from(offset),
                bytes: bytes.into(),
            });
        }
        Ok(())
    }

    pub fn release(&mut self, id: u32) {
        if let Some(buffer) = self.buffers.remove(&id) {
            self.uninitialized.retain(|item| !Rc::ptr_eq(item, &buffer));
            self.writes
                .retain(|write| !Rc::ptr_eq(&write.buffer, &buffer));
        }
    }

    pub fn prepare(&mut self, frame: &mut Frame) -> Result<()> {
        for buffer in self.uninitialized.drain(..) {
            buffer.transition(&mut frame.encoder, wgt::BufferUses::COPY_DST);
            unsafe { frame.encoder.clear_buffer(buffer.raw(), 0..buffer.size()) };
            frame.retain(&buffer);
        }
        for write in self.writes.drain(..) {
            let (staging, offset) = frame.upload(&write.bytes)?;
            write
                .buffer
                .transition(&mut frame.encoder, wgt::BufferUses::COPY_DST);
            unsafe {
                frame.encoder.copy_buffer_to_buffer(
                    staging.buffer.raw(),
                    write.buffer.raw(),
                    iter::once(hal::BufferCopy {
                        src_offset: offset,
                        dst_offset: write.offset,
                        size: NonZeroU64::new(write.bytes.len() as u64).unwrap(),
                    }),
                )
            };
            frame.retain(&write.buffer);
        }
        Ok(())
    }
}

pub(crate) fn allocate_id(next: &mut u32) -> Result<u32> {
    let id = *next;
    *next = id.checked_add(1).ok_or("Resource IDs exhausted.")?;
    Ok(id)
}
