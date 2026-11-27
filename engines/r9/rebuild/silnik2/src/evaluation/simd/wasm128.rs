use std::arch::wasm32::{i16x8_add, i16x8_sub, v128, v128_load, v128_store};

pub const I16_LANES: usize = 8;

#[inline(always)]
pub unsafe fn load_i16(ptr: *const i16) -> v128 {
    v128_load(ptr.cast())
}

#[inline(always)]
pub unsafe fn store_i16(ptr: *mut i16, value: v128) {
    v128_store(ptr.cast(), value)
}

#[inline(always)]
pub fn add_i16(a: v128, b: v128) -> v128 {
    i16x8_add(a, b)
}

#[inline(always)]
pub fn sub_i16(a: v128, b: v128) -> v128 {
    i16x8_sub(a, b)
}
