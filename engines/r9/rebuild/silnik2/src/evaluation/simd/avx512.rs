use std::{arch::x86_64::*, mem::size_of};

pub const I16_LANES: usize = size_of::<__m512i>() / size_of::<i16>();

#[inline(always)]
pub unsafe fn load_i16(ptr: *const i16) -> __m512i {
    _mm512_loadu_si512(ptr as *const __m512i)
}

#[inline(always)]
pub unsafe fn store_i16(ptr: *mut i16, v: __m512i) {
    _mm512_storeu_si512(ptr as *mut __m512i, v)
}

#[inline(always)]
pub unsafe fn add_i16(a: __m512i, b: __m512i) -> __m512i {
    _mm512_add_epi16(a, b)
}

#[inline(always)]
pub unsafe fn sub_i16(a: __m512i, b: __m512i) -> __m512i {
    _mm512_sub_epi16(a, b)
}
