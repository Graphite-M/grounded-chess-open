use crate::board::observer::BoardObserver;
use crate::board::piece::Piece;
use crate::board::side::Side;
use crate::board::square::Square;
use crate::board::Board;
use crate::evaluation::accumulator::psq::PieceSquareAccumulator;
use crate::evaluation::feature::psq::PieceSquareFeature;

pub mod psq;

#[derive(Default)]
pub struct Accumulator {
    pub psq: PieceSquareAccumulator,
}

/// The Accumulator is passed in as a `BoardObserver` to `Board::make_move`, and the relevant updates
/// to the `PieceSquareAccumulator` are recorded to later be applied lazily during evaluation.
impl BoardObserver for Accumulator {
    fn on_piece_create(&mut self, _: &Board, pc: Piece, side: Side, sq: Square) {
        self.psq.adds.push(PieceSquareFeature::new(pc, sq, side));
    }

    fn on_piece_destroy(&mut self, _: &Board, pc: Piece, side: Side, sq: Square) {
        self.psq.subs.push(PieceSquareFeature::new(pc, sq, side));
    }

    fn on_piece_teleport(&mut self, _: &Board, pc: Piece, side: Side, from: Square, to: Square) {
        self.psq.subs.push(PieceSquareFeature::new(pc, from, side));
        self.psq.adds.push(PieceSquareFeature::new(pc, to, side));
    }

    fn on_piece_transform(
        &mut self,
        _: &Board,
        old_pc: Piece,
        old_side: Side,
        new_pc: Piece,
        new_side: Side,
        sq: Square,
    ) {
        self.psq
            .subs
            .push(PieceSquareFeature::new(old_pc, sq, old_side));
        self.psq
            .adds
            .push(PieceSquareFeature::new(new_pc, sq, new_side));
    }
}
