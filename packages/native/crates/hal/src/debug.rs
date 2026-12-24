//! `SUNGLINT_GPU_DEBUG=1` turns on the graphics API's validation layer and prints what it reports.

use std::sync::OnceLock;

struct Stderr;

impl log::Log for Stderr {
    fn enabled(&self, metadata: &log::Metadata) -> bool {
        metadata.level() <= log::Level::Warn
    }

    fn log(&self, record: &log::Record) {
        if self.enabled(record.metadata()) {
            eprintln!("[gpu {}] {}", record.level().as_str().to_lowercase(), record.args());
        }
    }

    fn flush(&self) {}
}

/// wgpu reports validation errors through `log`, so without a logger they would be lost.
pub fn instance_flags() -> wgpu_types::InstanceFlags {
    static ENABLED: OnceLock<bool> = OnceLock::new();
    let enabled = *ENABLED.get_or_init(|| {
        let enabled = std::env::var_os("SUNGLINT_GPU_DEBUG").is_some_and(|value| value == "1");
        if enabled && log::set_logger(&Stderr).is_ok() {
            log::set_max_level(log::LevelFilter::Warn);
        }
        enabled
    });
    if enabled {
        wgpu_types::InstanceFlags::DEBUG | wgpu_types::InstanceFlags::VALIDATION
    } else {
        wgpu_types::InstanceFlags::empty()
    }
}
