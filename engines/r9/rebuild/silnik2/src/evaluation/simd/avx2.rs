use std::{arch::x86_64::*, mem::size_of};

pub const I16_LANES: usize = size_of::<__m256i>() / size_of::<i16>();

#[inline(always)]
pub unsafe fn load_i16(ptr: *const i16) -> __m256i {
    _mm256_loadu_si256(ptr as *const __m256i)
}

#[inline(always)]
pub unsafe fn store_i16(ptr: *mut i16, v: __m256i) {
    _mm256_storeu_si256(ptr as *mut __m256i, v)
}

#[inline(always)]
pub unsafe fn add_i16(a: __m256i, b: __m256i) -> __m256i {
    _mm256_add_epi16(a, b)
}

#[inline(always)]
pub unsafe fn sub_i16(a: __m256i, b: __m256i) -> __m256i {
    _mm256_sub_epi16(a, b)
}
