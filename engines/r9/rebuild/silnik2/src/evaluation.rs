mod accumulator;
mod cache;
pub mod feature;
pub mod stats;
#[cfg(any(feature = "pressure-eval", feature = "pressure-sample"))]
pub mod pressure;

mod simd {
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    mod wasm128;
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    pub use wasm128::*;

    #[cfg(target_feature = "avx512f")]
    mod avx512;
    #[cfg(target_feature = "avx512f")]
    pub use avx512::*;

    #[cfg(all(target_feature = "avx2", not(target_feature = "avx512f")))]
    mod avx2;
    #[cfg(all(target_feature = "avx2", not(target_feature = "avx512f")))]
    pub use avx2::*;

    #[cfg(all(
        target_feature = "neon",
        not(any(target_feature = "avx2", target_feature = "avx512f"))
    ))]
    mod neon;
    #[cfg(all(
        target_feature = "neon",
        not(any(target_feature = "avx2", target_feature = "avx512f"))
    ))]
    pub use neon::*;
}

use crate::board::file::File;
use crate::board::moves::Move;
use crate::board::piece::Piece;
use crate::board::piece::Piece::{Bishop, King, Knight, Pawn, Queen, Rook};
use crate::board::side::Side;
use crate::board::side::Side::{Black, White};
use crate::board::square::Square;
use crate::board::{castling, Board};
use crate::evaluation::accumulator::Accumulator;
use crate::evaluation::cache::RefreshCache;
use crate::evaluation::feature::psq::PieceSquareFeature;
use crate::search::MAX_PLY;
use crate::tools::utils::boxed_and_zeroed;
use accumulator::psq;

pub const MAX_ACCUMULATORS: usize = MAX_PLY + 8;

/// The R9 network: (768 inputs -> 1024) x 2 perspectives -> 1 output, squared clipped ReLU,
/// int16 weights. Its layout, constants and arithmetic are implemented by the R9 evaluator here,
/// with a fixed-point inference path for browser WebAssembly.
pub const L0_FEATURES: usize = 768;
pub const INPUT_BUCKETS: usize = if cfg!(feature = "compact-king") { 4 } else { 1 };
pub const L1_SIZE: usize = if cfg!(feature = "king-512") { 512 } else if cfg!(feature = "compact-king") { 256 } else { 1024 };
#[cfg(all(feature = "compact-king", feature = "phase-heads"))]
compile_error!("the registered phase heads require the original 1024-neuron network");
pub const QA: i32 = 255;
pub const QB: i32 = 64;
pub const SCALE: i32 = 400;

// `SEARCH_EVAL_PERCENT`, fixed at build time (see build.rs).
include!(concat!(env!("OUT_DIR"), "/search_eval.rs"));

/// Bound of the evaluation handed to the search, far below the mate scores.
const SEARCH_EVAL_LIMIT: i32 = 20_000;

/// Material values used by the R9 evaluation scaling (`SEE_VALS` of LEM Chess Lite).
const MATERIAL_KNIGHT: i32 = 450;
const MATERIAL_BISHOP: i32 = 450;
const MATERIAL_ROOK: i32 = 650;
const MATERIAL_QUEEN: i32 = 1250;

pub type PieceSquareWeights = [i16; L0_FEATURES * L1_SIZE];

/// The network file as it is stored on disk: feature weights `[input][neuron]`, feature biases,
/// the output weights for the side to move and for the other side, and the output bias, padded
/// to 64 bytes. Its size equals the file size that build.rs checks, so the transmute below only
/// compiles for a file of exactly the right size.
#[repr(C, align(64))]
pub struct Network {
    pub l0_weights: [PieceSquareWeights; INPUT_BUCKETS],
    pub l0_biases: [i16; L1_SIZE],
    pub output_weights: [[i16; L1_SIZE]; 2],
    pub output_bias: i16,
}

#[cfg(not(feature = "packed-network"))]
pub(crate) static NETWORK: Network =
    unsafe { std::mem::transmute(*include_bytes!(env!("NETWORK_PATH"))) };

#[cfg(feature = "packed-network")]
pub(crate) static NETWORK: std::sync::LazyLock<Box<Network>> =
    std::sync::LazyLock::new(|| {
        let bytes = include_bytes!(env!("PACKED_NETWORK_PATH"));
        let mut cursor = 0;
        // Network contains only signed integers and padding, and can be zero-initialized.
        let mut net: Box<Network> = unsafe { boxed_and_zeroed() };
        for weight in net.l0_weights.iter_mut().flatten() {
            let first = bytes[cursor];
            cursor += 1;
            *weight = if first == 0x80 {
                let value = i16::from_le_bytes([bytes[cursor], bytes[cursor+1]]);
                cursor += 2;
                value
            } else {
                first as i8 as i16
            };
        }
        let tail = bytes[cursor..].chunks_exact(2).map(|v| i16::from_le_bytes([v[0],v[1]]));
        let params = net.l0_biases.iter_mut().chain(net.output_weights.iter_mut().flatten()).chain(std::iter::once(&mut net.output_bias));
        for (target, value) in params.zip(tail) { *target = value; }
        net
    });

#[cfg(feature = "phase-heads")]
#[repr(C, align(64))]
struct PhaseHead {
    weights: [[i16; L1_SIZE]; 2],
    bias: i16,
}

#[cfg(feature = "phase-heads")]
static PHASE_HEADS: [PhaseHead; 8] =
    unsafe { std::mem::transmute(*include_bytes!(env!("PHASE_HEAD_FILE"))) };

pub struct NNUE {
    pub stack: Box<[Accumulator; MAX_ACCUMULATORS]>,
    pub cache: RefreshCache,
    pub current: usize,
}

impl Default for NNUE {
    fn default() -> Self {
        NNUE {
            current: 0,
            cache: RefreshCache::default(),
            stack: unsafe { boxed_and_zeroed() },
        }
    }
}

impl NNUE {
    /// Forward pass through the network. Any pending accumulator updates are applied first, so
    /// that the current accumulator holds the hidden-layer pre-activations of both perspectives.
    /// The result is the R9 engine's static evaluation, from the side to move's view.
    pub fn evaluate(&mut self, board: &Board) -> i32 {
        psq::apply_lazy_updates(self, board);

        let acc = &self.stack[self.current].psq;
        debug_assert!(
            acc.features(White) == &features_from_scratch(board, White)
                && acc.features(Black) == &features_from_scratch(board, Black),
            "incrementally updated accumulator differs from a full refresh"
        );

        let us = acc.features(board.stm);
        let them = acc.features(!board.stm);
        #[cfg(not(feature = "phase-heads"))]
        let (weights, bias) = (&NETWORK.output_weights, NETWORK.output_bias);
        #[cfg(feature = "phase-heads")]
        let (weights, bias) = {
            let bucket = (board.occ().count() as usize).saturating_sub(2) / 4;
            let head = &PHASE_HEADS[bucket.min(7)];
            (&head.weights, head.bias)
        };
        let sum = screlu_dot(us, &weights[0]).wrapping_add(screlu_dot(them, &weights[1]));
        let raw = (sum / QA)
            .wrapping_add(i32::from(bias))
            .wrapping_mul(SCALE)
            / (QA * QB);

        let score = scale_evaluation(board, raw);
        #[cfg(feature = "pressure-eval")]
        let score = score + pressure::correction(board);
        score
    }

    /// The static evaluation handed to search is scaled by
    /// `SEARCH_EVAL_PERCENT` / 100. The R9 build uses a fixed factor for this release.
    /// Search-pruning thresholds remain calibrated to the configured score scale,
    /// so keep the chosen value recorded with this engine build.
    pub fn evaluate_for_search(&mut self, board: &Board) -> i32 {
        let score = self.evaluate(board);







        (score * SEARCH_EVAL_PERCENT / 100).clamp(-SEARCH_EVAL_LIMIT, SEARCH_EVAL_LIMIT)
    }

    /// Activate the entire board from scratch. This initializes the accumulators based on the
    /// current board state, iterating over all pieces and their squares. Should be called only
    /// at the top of search, and then efficiently updated with each move.
    pub fn activate(&mut self, board: &Board) {
        self.current = 0;
        self.cache = RefreshCache::default();

        let mut acc = Accumulator::default();
        for side in [White, Black] {
            acc.psq.refresh(board, side, &mut self.cache);
        }
        self.stack[self.current] = acc;
    }

    /// Efficiently update the accumulators for the current move. The update is recorded on the
    /// next accumulator by the board observer during makemove and applied lazily on evaluation.
    /// A king crossing between the d and e files changes the horizontal mirroring of its side's
    /// perspective, which requires a refresh of that perspective.
    pub fn update(&mut self, mv: &Move, pc: Piece, board: &Board) {
        let us = board.stm;
        self.current += 1;

        let prev_psq_refresh = self.stack[self.current - 1].psq.needs_refresh;
        let acc = &mut self.stack[self.current];
        acc.psq.adds.clear();
        acc.psq.subs.clear();
        acc.psq.computed = [false; 2];

        acc.psq.needs_refresh = prev_psq_refresh;
        acc.psq.needs_refresh[us] |= king_features_changed(board, *mv, pc);
    }

    /// Undo the last move by decrementing the current accumulator index.
    pub fn undo(&mut self) {
        self.current = self.current.saturating_sub(1);
    }
}

/// Resolve the king's destination square, accounting for FRC castling where the move target
/// is the rook square rather than the king's final square.
#[inline]
fn king_dest_sq(board: &Board, mv: Move) -> Square {
    if mv.is_castle() && board.is_frc() {
        let kingside = castling::is_kingside(mv.from(), mv.to());
        castling::king_to(board.stm, kingside)
    } else {
        mv.to()
    }
}

#[inline]
fn king_features_changed(board: &Board, mv: Move, pc: Piece) -> bool {
    if pc != King {
        return false;
    }
    let destination = king_dest_sq(board, mv);
    should_mirror(mv.from()) != should_mirror(destination)
        || input_bucket(board.stm, mv.from()) != input_bucket(board.stm, destination)
}

#[inline(always)]
fn should_mirror(king_sq: Square) -> bool {
    File::of(king_sq) > File::D
}

/// Use the same king groups as the four-bucket records written by the original engine.
#[inline(always)]
fn input_bucket(side: Side, sq: Square) -> usize {
    if INPUT_BUCKETS == 1 {
        return 0;
    }
    let square = if side == Black { sq.flip_rank() } else { sq };
    match square.0 / 8 {
        0 => usize::from(matches!(square.0 % 8, 2..=5)),
        1 => 2,
        _ => 3,
    }
}

/// Sum over the hidden layer of `clamp(x, 0, QA)^2 * w`, in wrapping 32-bit arithmetic like the
/// R9 inference path. Each product fits in 32 bits (255^2 * 32768 < 2^31).
#[inline]
#[cfg(not(all(feature = "wasm-dot", target_arch = "wasm32", target_feature = "simd128")))]
fn screlu_dot(features: &[i16; L1_SIZE], weights: &[i16; L1_SIZE]) -> i32 {
    let mut sum = 0i32;
    for (&x, &w) in features.iter().zip(weights.iter()) {
        let clipped = i32::from(x.clamp(0, QA as i16));
        sum = sum.wrapping_add(clipped * clipped * i32::from(w));
    }
    sum
}

/// Same integer dot product used by the browser network evaluator.
/// build.rs checks that the first multiplication fits a signed 16-bit lane.
#[cfg(all(feature = "wasm-dot", target_arch = "wasm32", target_feature = "simd128"))]
#[inline]
fn screlu_dot(features: &[i16; L1_SIZE], weights: &[i16; L1_SIZE]) -> i32 {
    use std::arch::wasm32::{i16x8_max, i16x8_min, i16x8_mul, i16x8_splat,
        i32x4_add, i32x4_dot_i16x8, i32x4_extract_lane, i32x4_splat, v128_load};

    let mut sum = i32x4_splat(0);
    for (activation, weight) in features.chunks_exact(8).zip(weights.chunks_exact(8)) {
        // Both slices contain eight contiguous i16 values; unaligned loads are supported.
        let (x, w) = unsafe {
            (v128_load(activation.as_ptr().cast()), v128_load(weight.as_ptr().cast()))
        };
        let clipped = i16x8_min(i16x8_max(x, i16x8_splat(0)), i16x8_splat(QA as i16));
        sum = i32x4_add(sum, i32x4_dot_i16x8(clipped, i16x8_mul(clipped, w)));
    }
    i32x4_extract_lane::<0>(sum)
        .wrapping_add(i32x4_extract_lane::<1>(sum))
        .wrapping_add(i32x4_extract_lane::<2>(sum))
        .wrapping_add(i32x4_extract_lane::<3>(sum))
}

/// The R9 material scaling, applied to the network output: `eval * (700 + material / 32)
/// / 1024`, where material counts knights, bishops, rooks and queens of both sides.
#[inline]
fn scale_evaluation(board: &Board, eval: i32) -> i32 {
    eval * (700 + material(board) / 32) / 1024
}

#[inline]
fn material(board: &Board) -> i32 {
    let knights = board.pieces(Knight).count() as i32;
    let bishops = board.pieces(Bishop).count() as i32;
    let rooks = board.pieces(Rook).count() as i32;
    let queens = board.pieces(Queen).count() as i32;

    MATERIAL_KNIGHT * knights
        + MATERIAL_BISHOP * bishops
        + MATERIAL_ROOK * rooks
        + MATERIAL_QUEEN * queens
}

/// Hidden-layer pre-activations of one perspective computed directly from the board, without the
/// accumulator stack or the refresh cache. Used to check the incremental updates.
fn features_from_scratch(board: &Board, perspective: Side) -> [i16; L1_SIZE] {
    let mirror = should_mirror(board.king_sq(perspective));
    let weights = &NETWORK.l0_weights[input_bucket(perspective, board.king_sq(perspective))];
    let mut features = NETWORK.l0_biases;
    for side in [White, Black] {
        for pc in [Pawn, Knight, Bishop, Rook, Queen, King] {
            for sq in board.pieces(pc) & board.side(side) {
                let index = PieceSquareFeature::new(pc, sq, side).index(perspective, mirror);
                let row = &weights[index * L1_SIZE..(index + 1) * L1_SIZE];
                for (value, &weight) in features.iter_mut().zip(row.iter()) {
                    *value = value.wrapping_add(weight);
                }
            }
        }
    }
    features
}

#[cfg(test)]
mod tests {
    use super::{features_from_scratch, NNUE};
    use crate::board::movegen::MoveFilter;
    use crate::board::moves::MoveList;
    use crate::board::side::Side::{Black, White};
    use crate::board::{ray, Board};

    #[cfg(feature = "compact-king")]
    #[test]
    fn king_groups_match_the_r9_feature_orientation() {
        use crate::board::square::Square;
        for (white, expected) in [(0,0),(1,0),(2,1),(4,1),(6,0),(7,0),(8,2),(15,2),(16,3),(63,3)] {
            assert_eq!(super::input_bucket(White, Square(white)), expected);
            assert_eq!(super::input_bucket(Black, Square(white ^ 56)), expected);
        }
    }

    /// Positions with castling on both wings, en passant, promotions with and without capture,
    /// and kings next to the d/e boundary, so that mirror changes and refreshes are exercised.
    const FENS: [&str; 6] = [
        "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
        "r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1",
        "8/2P5/8/8/8/8/5p2/K6k w - - 0 1",
        "rnb1kbnr/pp1ppppp/8/2pP4/8/8/PPP1PPPP/RNBQKBNR w KQkq c6 0 3",
        "1r2k3/2P5/8/3Kp3/8/8/5p2/6R1 b - - 0 1",
    ];

    /// Chess960 positions where both sides can castle on both wings, with the king starting on
    /// the e or d file, so that FRC castling (king takes own rook) crosses the mirror boundary.
    const FRC_FENS: [&str; 2] = [
        "1r2k1r1/pppppppp/8/8/8/8/PPPPPPPP/1R2K1R1 w GBgb - 0 1",
        "r2k2r1/pppppppp/8/8/8/8/PPPPPPPP/R2K2R1 w GAga - 0 1",
    ];

    /// Walks the move tree the way the search does (`update`, `make` on a copy, `undo`). At every
    /// remaining depth `d` whose bit is set in `evaluated`, the incrementally computed evaluation
    /// is compared with one computed from scratch. Skipped depths leave accumulators pending, as
    /// in the search, so that lazy updates and refresh flags are carried over several moves.
    fn walk(
        board: &Board,
        nnue: &mut NNUE,
        fresh: &mut NNUE,
        depth: usize,
        evaluated: u32,
        checked: &mut usize,
    ) {
        if evaluated & (1 << depth) != 0 {
            let incremental = nnue.evaluate(board);
            fresh.activate(board);
            let scratch = fresh.evaluate(board);
            assert_eq!(incremental, scratch, "evaluation differs at {}", board.to_fen());
            let acc = &nnue.stack[nnue.current].psq;
            assert!(acc.features(White) == &features_from_scratch(board, White));
            assert!(acc.features(Black) == &features_from_scratch(board, Black));
            *checked += 1;
        }

        if depth == 0 {
            return;
        }
        let mut moves = MoveList::new();
        board.gen_moves(MoveFilter::All, &mut moves);
        for entry in moves.iter() {
            let mv = entry.mv;
            let Some(pc) = board.piece_at(mv.from()) else {
                panic!("no piece on the start square of {}", mv.to_uci());
            };
            let mut child = *board;
            nnue.update(&mv, pc, board);
            child.make(&mv, &mut nnue.stack[nnue.current]);
            walk(&child, nnue, fresh, depth - 1, evaluated, checked);
            nnue.undo();
        }
    }

    #[test]
    fn incremental_matches_scratch() {
        ray::init();
        let mut nnue = NNUE::default();
        let mut fresh = NNUE::default();
        // every node; only the leaves; every other ply; the last two plies
        for evaluated in [0b1111, 0b0001, 0b0101, 0b0011] {
            let mut checked = 0;
            for fen in FENS {
                let board = match Board::from_fen(fen) {
                    Ok(board) => board,
                    Err(err) => panic!("invalid test FEN {fen}: {err}"),
                };
                nnue.activate(&board);
                walk(&board, &mut nnue, &mut fresh, 3, evaluated, &mut checked);
            }
            assert!(checked > 10_000, "only {checked} positions were checked");
        }
    }

    #[test]
    fn incremental_matches_scratch_frc() {
        ray::init();
        let mut nnue = NNUE::default();
        let mut fresh = NNUE::default();
        for fen in FRC_FENS {
            let mut board = match Board::from_fen(fen) {
                Ok(board) => board,
                Err(err) => panic!("invalid test FEN {fen}: {err}"),
            };
            board.set_frc(true);

            let mut moves = MoveList::new();
            board.gen_moves(MoveFilter::All, &mut moves);
            let castles = moves.iter().filter(|entry| entry.mv.is_castle()).count();
            assert_eq!(castles, 2, "expected castling on both wings in {fen}");

            for evaluated in [0b1111, 0b0001] {
                let mut checked = 0;
                nnue.activate(&board);
                walk(&board, &mut nnue, &mut fresh, 3, evaluated, &mut checked);
                assert!(checked > 1_000, "only {checked} positions were checked");
            }
        }
    }
}
