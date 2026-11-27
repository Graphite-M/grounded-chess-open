//! WebAssembly exports. The page allocates a buffer, writes one UTF-8 UCI line into it and calls
//! `lcl_command`; output lines come back through the imported `host.emit`.

use std::cell::RefCell;

use crate::engine::{Engine, Outcome};

thread_local! {
    static ENGINE: RefCell<Option<Engine>> = const { RefCell::new(None) };
}

/// Reserves `len` bytes for an incoming command. Returns a null pointer when `len` is zero.
#[no_mangle]
pub extern "C" fn lcl_alloc(len: usize) -> *mut u8 {
    if len == 0 {
        return std::ptr::null_mut();
    }
    let mut buffer = Vec::<u8>::with_capacity(len);
    let ptr = buffer.as_mut_ptr();
    std::mem::forget(buffer);
    ptr
}

/// Releases a buffer obtained from `lcl_alloc` with the same `len`.
///
/// # Safety
/// `ptr` must come from `lcl_alloc(len)` and must not be used afterwards.
#[no_mangle]
pub unsafe extern "C" fn lcl_free(ptr: *mut u8, len: usize) {
    if !ptr.is_null() && len != 0 {
        drop(Vec::from_raw_parts(ptr, 0, len));
    }
}

/// Runs one UCI line. Returns 1 to continue, 0 after `quit`, -1 when the bytes are not UTF-8.
///
/// # Safety
/// `ptr` and `len` must describe a readable buffer for the duration of the call.
#[no_mangle]
pub unsafe extern "C" fn lcl_command(ptr: *const u8, len: usize) -> i32 {
    let bytes: &[u8] = if ptr.is_null() || len == 0 {
        &[]
    } else {
        std::slice::from_raw_parts(ptr, len)
    };

    let Ok(line) = std::str::from_utf8(bytes) else {
        return -1;
    };

    ENGINE.with(|slot| {
        let mut slot = slot.borrow_mut();
        let engine = slot.get_or_insert_with(Engine::new);
        match engine.command(line) {
            Outcome::Continue => 1,
            Outcome::Quit => 0,
        }
    })
}
