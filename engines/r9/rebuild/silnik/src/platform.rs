//! The two things the engine needs from its host: a millisecond clock and a way to emit one line.
//! Natively these are the process clock and stdout; in WebAssembly the embedding page provides them.

#[cfg(not(target_arch = "wasm32"))]
mod host {
    use std::{sync::OnceLock, time::Instant};

    static START: OnceLock<Instant> = OnceLock::new();

    pub fn now_ms() -> u128 {
        START.get_or_init(Instant::now).elapsed().as_millis()
    }

    pub fn emit(line: &str) {
        println!("{line}");
    }
}

#[cfg(target_arch = "wasm32")]
mod host {
    #[link(wasm_import_module = "host")]
    extern "C" {
        #[link_name = "now_ms"]
        fn host_now_ms() -> f64;
        #[link_name = "emit"]
        fn host_emit(ptr: *const u8, len: usize);
    }

    pub fn now_ms() -> u128 {
        // SAFETY: the host function takes no arguments and returns a plain number.
        let value = unsafe { host_now_ms() };
        if value.is_finite() && value > 0.0 {
            value as u128
        } else {
            0
        }
    }

    pub fn emit(line: &str) {
        // SAFETY: the pointer and length describe a live UTF-8 buffer for the duration of the call.
        unsafe { host_emit(line.as_ptr(), line.len()) }
    }
}

pub use host::{emit, now_ms};
