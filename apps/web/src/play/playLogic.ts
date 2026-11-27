import { Chess, DEFAULT_POSITION } from "chess.js";
import {
  isBuiltInAgent,
  measuredRating,
  strengthLevelName,
  type EngineScore,
  type MoveClassification,
  type OpponentTwinProfile,
  type TwinMoveDecision,
} from "@grounded-chess/chess-core";
import { findKeyReason, matedIn, sideToMoveOf } from "@grounded-chess/hybrid-ai";
import type {
  PlayGameOverInfo,
  PlayedMove,
} from "../context/AppContext";

export const CLASSIFICATION_STYLE: Record<
  MoveClassification,
  { label: string; color: string }
> = {
  best: { label: "Best", color: "var(--best)" },
  good: { label: "Good", color: "var(--ink-2)" },
  inaccuracy: { label: "Minor slip", color: "var(--inaccuracy)" },
  mistake: { label: "Mistake", color: "var(--mistake)" },
  blunder: { label: "Big mistake", color: "var(--blunder)" },
};

/** Shown instead of "Good" or "Best" when every legal move loses to a forced mate. */
export const MATE_UNSTOPPABLE_STYLE = {
  label: "Mate can't be stopped",
  color: "var(--mistake)",
} as const;

export function gradeStyle(
  classification: MoveClassification,
  mateUnstoppable = false,
): { label: string; color: string } {
  return mateUnstoppable ? MATE_UNSTOPPABLE_STYLE : CLASSIFICATION_STYLE[classification];
}

export interface GradedMoveFacts {
  fenBefore: string;
  playedSan: string;
  bestSan: string;
  replySan?: string;
  cpLoss: number;
  /** Engine score of the best move before the move (White's point of view). */
  scoreBefore?: EngineScore;
  /** Engine score after the move (White's point of view). */
  scoreAfter?: EngineScore;
}

/** One line saying why no move stops the mate, from the engine's reply and scores. */
export function mateUnstoppableReason(move: GradedMoveFacts): string {
  const reason = findKeyReason(move);
  return reason.kind === "mate_unstoppable"
    ? reason.statement
    : "Every move here loses to a forced mate.";
}

/**
 * The cost shown next to a weaker move: "−1.2" pawns, or "Allows mate" /
 * "Misses mate" when a mate decides it (a pawn count means nothing there).
 */
export function formatMoveCost(move: GradedMoveFacts): string {
  const mover = sideToMoveOf(move.fenBefore);
  const opponent = mover === "w" ? "b" : "w";
  if (matedIn(move.scoreAfter, mover) !== null) return "Allows mate";
  if (matedIn(move.scoreBefore, opponent) !== null && matedIn(move.scoreAfter, opponent) === null) {
    return "Misses mate";
  }
  return formatPawnLoss(move.cpLoss);
}

export function isSlip(classification: MoveClassification): boolean {
  return (
    classification === "inaccuracy" ||
    classification === "mistake" ||
    classification === "blunder"
  );
}

/** Replays a played move list from its recorded origin position. */
export function replayMoves(
  moves: readonly PlayedMove[],
  startFen = DEFAULT_POSITION,
): Chess {
  const chess = new Chess(startFen);
  for (const m of moves) {
    chess.move({ from: m.from, to: m.to, promotion: m.promotion });
  }
  return chess;
}

/** Detects any finished-game condition on a fully replayed board. */
export function detectGameOver(
  chess: Chess,
  playerColor: "w" | "b",
): PlayGameOverInfo | null {
  if (chess.isCheckmate()) {
    const loser = chess.turn();
    const result = loser === "w" ? "0-1" : "1-0";
    return {
      result,
      reason: "Checkmate",
      winner: loser === playerColor ? "twin" : "human",
    };
  }
  let reason: string | null = null;
  if (chess.isStalemate()) reason = "Stalemate";
  else if (chess.isInsufficientMaterial()) reason = "Insufficient material";
  else if (chess.isThreefoldRepetition()) reason = "Threefold repetition";
  else if (chess.isDrawByFiftyMoves()) reason = "50-move rule";
  if (!reason) return null;
  return { result: "1/2-1/2", reason, winner: "draw" };
}

export function resignationOutcome(playerColor: "w" | "b"): PlayGameOverInfo {
  return {
    result: playerColor === "w" ? "0-1" : "1-0",
    reason: "Resignation",
    winner: "twin",
  };
}

/** Number of plies to remove so it is the human's turn again before their last move. */
export function takeBackCount(
  moves: readonly PlayedMove[],
  playerColor: "w" | "b",
): number {
  let lastHumanIdx = -1;
  for (let i = moves.length - 1; i >= 0; i--) {
    if (moves[i].color === playerColor) {
      lastHumanIdx = i;
      break;
    }
  }
  if (lastHumanIdx < 0) return 0;
  return moves.length - lastHumanIdx;
}

/** Strips pack suffixes: "Paul Morphy — Sharp Attacker (1857–1863)" → "Paul Morphy · 1857–1863". */
export function twinDisplayName(twin: OpponentTwinProfile): string {
  const pack = twin.name.match(/^(.*?)\s+—\s+[^()]*\(([^()]+)\)\s*$/);
  if (pack) return `${pack[1].trim()} · ${pack[2].trim()}`;
  return twin.name;
}

export function twinShortName(twin: OpponentTwinProfile): string {
  const pack = twin.name.match(/^(.*?)\s+—\s+/);
  return (pack ? pack[1] : twin.name).trim();
}

const RATING_SITE: Record<OpponentTwinProfile["source"], string> = {
  lichess: "Lichess",
  chesscom: "Chess.com",
  pgn: "Rated",
  preset: "",
};

/**
 * Short strength label. A measured rating is shown with where it comes from
 * ("Lichess ~1650"); a twin without one shows its plain level ("Strong"); presets show
 * nothing, because their name already is the level.
 */
export function twinRatingLabel(twin: OpponentTwinProfile): string {
  const rating = measuredRating(twin);
  if (rating !== null) return `${RATING_SITE[twin.source] || "Rated"} ~${rating}`;
  if (twin.source === "preset") return "";
  return strengthLevelName(twin.style.targetElo);
}

/**
 * The pill next to an opponent's name: a style measured from imported games,
 * or an R9 practice setting for built-in agents.
 */
export function twinTraitLabel(twin: OpponentTwinProfile): string {
  return isBuiltInAgent(twin) ? "R9 practice setting" : twin.style.styleLabel;
}

export function twinKindLabel(twin: OpponentTwinProfile): string {
  if (twin.source === "preset") return "AI Agent";
  return "Opponent Twin";
}

/** Plain-English Agent Decision Pill text. */
export function decisionLabel(
  decision: TwinMoveDecision,
  twin: OpponentTwinProfile,
): string {
  if (decision.source === "r9") {
    if (decision.r9Profile === "A" || decision.r9Profile === "B") {
      return `R9 · Profile ${decision.r9Profile}`;
    }
    if (decision.policyCandidates) return "R9 · Player style";
    if (decision.r9Proof && decision.r9Profile === "Personal") {
      return "R9 · Personal fit";
    }
    const level = {
      beginner: "Beginner",
      casual: "Casual",
      club: "Club",
      strong: "Strong",
    }[decision.r9Difficulty ?? "strong"];
    return `R9 · ${level}`;
  }
  if (decision.source === "opening_book") {
    // A built-in agent's book is a few set lines, not games anyone played.
    if (isBuiltInAgent(twin)) return "Opening book · set opening";
    const count = decision.bookCount ?? 1;
    const total = decision.bookTotal ?? count;
    return `Opening book · played in ${count} of ${total} game${total === 1 ? "" : "s"}`;
  }
  return `Engine choice · ${strengthLevelName(twin.style.targetElo)} level`;
}

/** Plain-English pawn swing: "−1.2", or "Mate" for a swing a pawn count cannot express. */
export function formatPawnLoss(cpLoss: number): string {
  if (cpLoss >= 900) return "Mate";
  if (cpLoss <= 4) return "0.0";
  return `−${(cpLoss / 100).toFixed(1)}`;
}

export function matchTitle(
  twin: OpponentTwinProfile,
  playerColor: "w" | "b",
): string {
  const opp = twinShortName(twin);
  return playerColor === "w" ? `You vs ${opp}` : `${opp} vs You`;
}

/** Exports the played game as PGN for the one-click Review handoff. */
export function buildPlayPgn(options: {
  moves: readonly PlayedMove[];
  playerColor: "w" | "b";
  twin: OpponentTwinProfile;
  result: PlayGameOverInfo["result"] | "*";
  startedAt: number;
  startFen?: string;
}): string {
  const startFen = options.startFen ?? DEFAULT_POSITION;
  const chess = replayMoves(options.moves, startFen);
  const d = new Date(options.startedAt);
  const date = `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, "0")}.${String(d.getDate()).padStart(2, "0")}`;
  const opp = twinShortName(options.twin);
  chess.setHeader("Event", "Play vs Agent");
  chess.setHeader("Site", "Grounded Chess");
  chess.setHeader("Date", date);
  chess.setHeader("White", options.playerColor === "w" ? "You" : opp);
  chess.setHeader("Black", options.playerColor === "b" ? "You" : opp);
  const oppRating = measuredRating(options.twin);
  if (oppRating !== null) {
    chess.setHeader(options.playerColor === "w" ? "BlackElo" : "WhiteElo", String(oppRating));
  }
  chess.setHeader("Result", options.result);
  if (startFen !== DEFAULT_POSITION) {
    chess.setHeader("SetUp", "1");
    chess.setHeader("FEN", startFen);
  }
  return chess.pgn();
}

export function outcomeHeadline(info: PlayGameOverInfo): string {
  if (info.winner === "human") return "You won";
  if (info.winner === "twin") return "You lost";
  return "Draw";
}
