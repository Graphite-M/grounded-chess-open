import {
  positionFromText,
  PIECE_NAMES,
  type MoveConsequences,
} from "@grounded-chess/chess-core";
import type { ExplainInGameFeedbackInput } from "./types.js";
import {
  colorName,
  otherColor,
  safeConsequences,
  type KeyReason,
} from "./key-reason.js";
import { inGameKeyReason } from "./grounding.js";

const CENTER_SQUARES = ["d4", "e4", "d5", "e5"] as const;

/**
 * Gives the Live Coach one short, beginner-friendly reason grounded in the
 * played position. Tactical losses come from the checked key-reason analysis.
 * Quieter moves are explained from the actual piece movement and attacks.
 */
export function beginnerMoveReason(
  input: ExplainInGameFeedbackInput,
  checkedReason: KeyReason | null = inGameKeyReason(input),
): string | null {
  const played = safeConsequences(input.fenBefore, input.playedSan);
  if (!played) return null;

  if (checkedReason && checkedReason.kind !== "engine_preference") {
    return checkedReason.statement;
  }

  if (input.classification === "inaccuracy" || input.classification === "mistake" || input.classification === "blunder") {
    const better = safeConsequences(input.fenBefore, input.bestSan);
    if (better && better.san !== played.san) {
      return explainBetterMove(played, better);
    }
  }

  if (checkedReason) return checkedReason.statement;
  return explainMove(played);
}

function explainBetterMove(
  played: MoveConsequences,
  better: MoveConsequences,
): string {
  const comparison = played.piece === "p" && isHomeKnightOrBishop(better) && !played.captured
    ? `${played.san} moves your pawn and leaves your ${better.pieceName} on ${better.from}.`
    : `The engine prefers ${better.san} to ${played.san}.`;
  return `${comparison} ${explainMove(better)}`;
}

function explainMove(move: MoveConsequences): string {
  if (move.givesMate) return `${move.san} is checkmate: the king is in check and has no legal way to escape.`;
  if (move.givesCheck) return `${move.san} checks the king. Your opponent has to answer the check before playing another move.`;
  if (move.promotion) return `${move.san} promotes your pawn to a ${move.promotion}.`;
  if (move.castle) return describeCastle(move);
  if (move.captured) {
    return `${move.san} takes your opponent's ${move.captured.name} on ${move.captured.square}.`;
  }

  if (move.attackedTargets.length > 0) {
    const target = move.attackedTargets[0];
    const opponent = colorName(otherColor(move.color));
    return `${move.san} moves your ${move.pieceName} to ${move.to}, where it attacks ${opponent}'s ${target.name} on ${target.square}.`;
  }

  const movement = movementDescription(move);
  if (movement) return movement;

  return `${move.san} moves your ${move.pieceName} from ${move.from} to ${move.to}.`;
}

function movementDescription(move: MoveConsequences): string | null {
  const developsFromHome = isHomeKnightOrBishop(move);
  const occupiedCenter = (CENTER_SQUARES as readonly string[]).includes(move.to);
  const influence = centralInfluence(move);

  if (influence.length > 0 && (developsFromHome || occupiedCenter || influence.length > 1)) {
    const controls = joinPhrases(influence);
    if (developsFromHome) {
      return `${move.san} develops your ${move.pieceName} from ${move.from} to ${move.to}. From ${move.to}, it ${controls}.`;
    }
    if (occupiedCenter) {
      return `${move.san} puts your ${move.pieceName} on the central square ${move.to}. It ${controls}.`;
    }
    return `${move.san} moves your ${move.pieceName} from ${move.from} to ${move.to}. From ${move.to}, it ${controls}.`;
  }

  if (developsFromHome) {
    return `${move.san} develops your ${move.pieceName} from ${move.from} to ${move.to}, bringing a piece into play.`;
  }

  if (influence.length > 0) {
    return `${move.san} moves your ${move.pieceName} from ${move.from} to ${move.to} and ${joinPhrases(influence)}.`;
  }

  if (move.piece === "p") {
    const rank = Number(move.to[1]) + (move.color === "w" ? 1 : -1);
    const covered = [-1, 1]
      .map((offset) => move.to.charCodeAt(0) + offset)
      .filter((file) => file >= 97 && file <= 104)
      .map((file) => String.fromCharCode(file) + rank);
    return `${move.san} moves your pawn to ${move.to}, where it covers ${joinPhrases(covered)}.`;
  }
  return null;
}

function centralInfluence(move: MoveConsequences): string[] {
  const board = positionFromText(move.fenAfter);
  const influence: string[] = [];
  for (const square of CENTER_SQUARES) {
    if (square === move.to || !board.attackers(square, move.color).some((from) => from === move.to)) continue;
    const occupant = board.get(square);
    if (occupant?.color === move.color) {
      influence.push(`protects your ${PIECE_NAMES[occupant.type].toLowerCase()} on ${square}`);
    } else if (occupant) {
      influence.push(`attacks ${colorName(occupant.color)}'s ${PIECE_NAMES[occupant.type].toLowerCase()} on ${square}`);
    } else {
      const enemy = otherColor(move.color);
      const [otherFrom] = board.attackers(square, enemy);
      const other = otherFrom && board.get(otherFrom);
      influence.push(other
        ? `contests ${square} with ${colorName(enemy)}'s ${PIECE_NAMES[other.type].toLowerCase()} on ${otherFrom}`
        : `controls ${square}`);
    }
  }
  return influence;
}

function isHomeKnightOrBishop(move: MoveConsequences): boolean {
  if (move.piece !== "n" && move.piece !== "b") return false;
  const homeRank = move.color === "w" ? "1" : "8";
  const homeSquares = move.piece === "n"
    ? [`b${homeRank}`, `g${homeRank}`]
    : [`c${homeRank}`, `f${homeRank}`];
  return homeSquares.includes(move.from);
}

function joinPhrases(phrases: string[]): string {
  if (phrases.length === 1) return phrases[0];
  return `${phrases.slice(0, -1).join(", ")} and ${phrases[phrases.length - 1]}`;
}

function describeCastle(move: MoveConsequences): string {
  const rank = move.color === "w" ? "1" : "8";
  const rookFrom = move.castle === "kingside" ? `h${rank}` : `a${rank}`;
  const rookTo = move.castle === "kingside" ? `f${rank}` : `d${rank}`;
  return `${move.san} moves your king from ${move.from} to ${move.to}, away from the center, and brings the rook from ${rookFrom} to ${rookTo}.`;
}
