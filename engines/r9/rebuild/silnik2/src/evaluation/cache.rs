use crate::board::bitboard::Bitboard;
use crate::board::side::Side;
use crate::evaluation::{INPUT_BUCKETS, L1_SIZE, NETWORK};

/// When the king changes its mirror half or input bucket, the accumulator needs a refresh. This service
/// implements a technique to improve the performance of this refresh known as 'Finny tables'.
///
/// We keep a cache of the last accumulator and board state used for each perspective, input bucket and mirror
/// state. When refreshing, instead of starting from an empty board, we start from the last board
/// state used for that mirror state. We therefore only need to apply the diff between the last
/// board state and the current board state to the accumulator.
#[derive(Clone, Default)]
#[repr(align(64))]
pub struct RefreshCache {
    entries: Box<[[CacheEntry; 2 * INPUT_BUCKETS]; 2]>,
}

#[derive(Clone)]
pub struct CacheEntry {
    pub features: [i16; L1_SIZE],
    pub pieces: [Bitboard; 6],
    pub colours: [Bitboard; 2],
}

impl Default for CacheEntry {
    fn default() -> Self {
        CacheEntry {
            features: NETWORK.l0_biases,
            pieces: [Bitboard::empty(); 6],
            colours: [Bitboard::empty(); 2],
        }
    }
}

impl RefreshCache {
    pub fn get(&mut self, perspective: Side, mirror: bool, bucket: usize) -> &mut CacheEntry {
        &mut self.entries[perspective][bucket * 2 + mirror as usize]
    }
}
