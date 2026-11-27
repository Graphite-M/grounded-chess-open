export interface TacticalPreset {
  id: string;
  label: string;
  fen: string;
  orientation: "w" | "b";
}

export const TACTICAL_PRESETS: TacticalPreset[] = [
  {
    id: "fried-liver",
    label: "Fried Liver Fork",
    fen: "r1bqkb1r/ppp2ppp/2n5/3np1N1/2B5/8/PPPP1PPP/RNBQK2R w KQkq - 0 6",
    orientation: "w",
  },
  {
    id: "opera-mate",
    label: "Opera Mate Sacrifice",
    fen: "4kb1r/p2n1ppp/4q3/4p1B1/4P3/1Q6/PPP2PPP/2KR4 w k - 0 16",
    orientation: "w",
  },
  {
    id: "endgame-opposition",
    label: "Endgame Opposition",
    fen: "8/8/4k3/8/4P3/4K3/8/8 w - - 0 1",
    orientation: "w",
  },
  {
    id: "startpos",
    label: "Starting Position",
    fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    orientation: "w",
  },
];
