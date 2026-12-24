use std::rc::Rc;

use wgpu_types as wgt;

use crate::{node_api::Result, platform as gpu, resources::MappedBuffer};

pub(crate) struct Readback {
    pub staging: Rc<MappedBuffer>,
    pub serial: u64,
    row: usize,
    pitch: usize,
    rows: usize,
}

impl Readback {
    pub fn new(
        device: &Rc<gpu::Device>,
        max_size: u64,
        row: u32,
        pitch: u32,
        rows: u32,
    ) -> Result<Self> {
        let size = u64::from(pitch) * u64::from(rows);
        if size == 0 || size > max_size || usize::try_from(size).is_err() {
            return Err("Readback exceeds the device buffer size limit.".into());
        }
        let staging = Rc::new(MappedBuffer::new(
            device,
            size,
            wgt::BufferUses::COPY_DST | wgt::BufferUses::MAP_READ,
        )?);
        Ok(Self {
            staging,
            serial: 0,
            row: row as usize,
            pitch: pitch as usize,
            rows: rows as usize,
        })
    }

    pub fn len(&self) -> usize {
        self.row * self.rows
    }

    pub fn copy_into(&self, data: &mut [u8]) {
        let mapped = self.staging.read();
        for (source, destination) in mapped
            .chunks_exact(self.pitch)
            .zip(data.chunks_exact_mut(self.row))
        {
            destination.copy_from_slice(&source[..self.row]);
        }
    }
}
