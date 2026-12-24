use std::sync::{Arc, Mutex};

use crate::node_api::Result;

pub const SAMPLE_RATE: u32 = 48_000;
pub const FRAME_BYTES: u32 = 2;

#[derive(Clone, Copy, Default)]
pub enum CaptureStatus {
    #[default]
    Starting,
    Capturing,
    Ended,
}

pub type SharedSamples = Arc<Mutex<CaptureSamples>>;

#[derive(Default)]
pub struct CaptureSamples {
    pub status: CaptureStatus,
    pub paused: bool,
    error: Option<String>,
    data: Vec<u8>,
}

impl CaptureSamples {
    pub fn append(
        &mut self,
        len: usize,
        fill: impl FnOnce(&mut [u8]) -> Result<()>,
    ) -> Result<()> {
        if self.paused || matches!(self.status, CaptureStatus::Ended) {
            return Ok(());
        }
        // Bound capture memory even if JS or the destination filesystem stalls.
        const MAX_PENDING_BYTES: usize = (SAMPLE_RATE * FRAME_BYTES * 4) as usize;
        let start = self.data.len();
        if len > MAX_PENDING_BYTES - start {
            return Err("The recorder could not keep up with the audio input.".into());
        }
        self.data.resize(start + len, 0);
        fill(&mut self.data[start..])
    }

    pub fn finish(&mut self, result: Result<()>) {
        if let Err(error) = result {
            self.error = Some(error.to_string());
            self.data.clear();
        }
        self.status = CaptureStatus::Ended;
    }

    pub fn read(&mut self) -> Result<(CaptureStatus, Vec<u8>)> {
        if let Some(error) = &self.error {
            return Err(error.clone().into());
        }
        Ok((self.status, std::mem::take(&mut self.data)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pause_keeps_pending_samples_and_discards_new_input_until_resume() {
        let mut queue = CaptureSamples::default();
        let append = |queue: &mut CaptureSamples, sample: u8| {
            queue
                .append(2, |target| {
                    target.copy_from_slice(&[sample, 0]);
                    Ok(())
                })
                .unwrap();
        };
        append(&mut queue, 1);
        queue.paused = true;
        append(&mut queue, 2);
        queue.paused = false;
        append(&mut queue, 3);
        queue.finish(Ok(()));
        let (status, bytes) = queue.read().unwrap();
        assert!(matches!(status, CaptureStatus::Ended));
        assert_eq!(bytes, [1, 0, 3, 0]);
        assert!(queue.read().unwrap().1.is_empty());
    }
}
