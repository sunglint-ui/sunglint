//! Bounded high-frequency input coalescing shared by macOS AppKit and Windows Win32 bridges.
//!
//! Guarantees O(1) memory per window even when the UI worker stalls under 240Hz-1000Hz input:
//! - Wheel batches preserve the initial sample, update the terminal position/timestamp, and fold
//!   overflow deltas into the terminal entry so total `(dx, dy)` scroll displacement is conserved.
//! - Pointer move histories preserve the initial pressed sample and retain the latest chronological
//!   tail up to `MAX_POINTER_SAMPLES`.

pub const MAX_WHEEL_SAMPLES: usize = 128;
pub const MAX_POINTER_SAMPLES: usize = 64;

/// Append `[x, y, delta_x, delta_y, timestamp]` to a bounded wheel batch, conserving `sum(delta)`.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn push_bounded_wheel_sample(samples: &mut Vec<[f64; 5]>, sample: [f64; 5]) {
    if samples.len() < MAX_WHEEL_SAMPLES {
        samples.push(sample);
        return;
    }
    if let Some(tail) = samples.last_mut() {
        tail[0] = sample[0];
        tail[1] = sample[1];
        tail[2] += sample[2];
        tail[3] += sample[3];
        tail[4] = sample[4];
    }
}

/// Append `[x, y, timestamp]` to a bounded coalesced pointer history, preserving `samples[0]`
/// (stroke origin) and the newest `MAX_POINTER_SAMPLES - 1` chronological points.
pub fn push_bounded_pointer_sample(samples: &mut Vec<[f64; 3]>, sample: [f64; 3]) {
    if samples.len() < MAX_POINTER_SAMPLES {
        samples.push(sample);
        return;
    }
    // Preserve index 0 (first boundary point) and shift the interior window left by one.
    samples.copy_within(2..MAX_POINTER_SAMPLES, 1);
    samples[MAX_POINTER_SAMPLES - 1] = sample;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wheel_samples_stay_bounded_and_conserve_total_delta() {
        let mut samples = Vec::new();
        let mut expected_dx = 0.0;
        let mut expected_dy = 0.0;
        for i in 0..500 {
            let dx = (i % 7) as f64 - 3.0;
            let dy = (i % 11) as f64 - 5.0;
            expected_dx += dx;
            expected_dy += dy;
            push_bounded_wheel_sample(&mut samples, [i as f64, i as f64 * 2.0, dx, dy, i as f64 * 4.0]);
        }
        assert_eq!(samples.len(), MAX_WHEEL_SAMPLES);
        // First boundary preserved intact.
        assert_eq!(samples[0], [0.0, 0.0, -3.0, -5.0, 0.0]);
        // Latest terminal coordinates & timestamp preserved.
        let tail = samples.last().unwrap();
        assert_eq!(tail[0], 499.0);
        assert_eq!(tail[1], 998.0);
        assert_eq!(tail[4], 499.0 * 4.0);
        // Total delta strictly conserved.
        let sum_dx: f64 = samples.iter().map(|s| s[2]).sum();
        let sum_dy: f64 = samples.iter().map(|s| s[3]).sum();
        assert!((sum_dx - expected_dx).abs() < 1e-9);
        assert!((sum_dy - expected_dy).abs() < 1e-9);
    }

    #[test]
    fn pointer_samples_stay_bounded_preserving_origin_and_latest_tail() {
        let mut samples = Vec::new();
        for i in 0..300 {
            push_bounded_pointer_sample(&mut samples, [i as f64, i as f64 * 0.5, i as f64 * 2.0]);
        }
        assert_eq!(samples.len(), MAX_POINTER_SAMPLES);
        // First point preserved.
        assert_eq!(samples[0], [0.0, 0.0, 0.0]);
        // Latest point preserved at tail.
        assert_eq!(samples[MAX_POINTER_SAMPLES - 1], [299.0, 149.5, 598.0]);
        // Chronological timestamps strictly increasing.
        for w in samples.windows(2) {
            assert!(w[0][2] < w[1][2]);
        }
    }
}
