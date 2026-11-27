import { Chess } from "chess.js";
import type { R9CompletedCandidate } from "../r9/opponent";

export type R9Difficulty = "beginner" | "casual" | "club" | "strong";

/** Every level searches R9 for the same 100 ms budget. */
export const R9_THINK_TIME_MS = 100;

const CANDIDATE_QUANTILE: Record<R9Difficulty, number> = {
  beginner: 0,
  casual: 1 / 3,
  club: 2 / 3,
  strong: 1,
};

/**
 * Select a legal move from roots R9 surfaced during its completed search depths.
 * The candidate list is ordered by most recent completed depth. Strong preserves
 * R9's final bestmove. Lower levels select progressively later candidates.
 */
export function selectR9MoveForDifficulty(options: {
  fen: string;
  candidates: readonly R9CompletedCandidate[];
  bestmove: string;
  difficulty: R9Difficulty;
}): string {
  const legalMoves = new Set(new Chess(options.fen).moves({ verbose: true }).map((move) => move.lan));
  if (!legalMoves.has(options.bestmove)) {
    throw new Error("R9 did not return a legal move for this position.");
  }
  if (options.difficulty === "strong") return options.bestmove;

  const candidates = new Map<string, R9CompletedCandidate>();
  for (const candidate of options.candidates) {
    if (legalMoves.has(candidate.uci)) candidates.set(candidate.uci, candidate);
  }
  candidates.set(
    options.bestmove,
    candidates.get(options.bestmove) ?? {
      uci: options.bestmove,
      depth: Number.POSITIVE_INFINITY,
      score: { type: "cp", value: 0 },
      pv: [options.bestmove],
    },
  );
  const ordered = [...candidates.values()].sort((a, b) => a.depth - b.depth);
  const index = Math.round(CANDIDATE_QUANTILE[options.difficulty] * (ordered.length - 1));
  return ordered[index].uci;
}
