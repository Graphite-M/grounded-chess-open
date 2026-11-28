import {
  describeMoveConsequences,
  hasDefenceToImmediateMate,
  positionFromText,
  squareAttackers,
  type MoveConsequences,
  type PieceOnSquare,
} from "@grounded-chess/chess-core";
import type { EngineScore } from "./types.js";

/**
 * The key reason behind a weaker move: the one concrete, checked fact a
 * player needs to hear (the piece and square that is lost, the mate that
 * follows, or what the better move would have won). It is computed from
 * chess.js facts about the played move, the engine's best reply to it and the
 * engine's better move, then:
 * - stated to the model as the fact its answer must give,
 * - required by the answer check (an answer that leaves it out is rejected),
 * - and used as the first sentence of the offline coach's answer.
 */

export type PlayerColor = "w" | "b";

export function colorName(color: PlayerColor): "White" | "Black" {
  return color === "w" ? "White" : "Black";
}

export function otherColor(color: PlayerColor): PlayerColor {
  return color === "w" ? "b" : "w";
}

export function sideToMoveOf(fen: string): PlayerColor {
  return fen.split(" ")[1] === "b" ? "b" : "w";
}

/** chess.js facts about a move, or null when the move is missing or illegal. */
export function safeConsequences(fen: string, move: string | undefined): MoveConsequences | null {
  if (!move) return null;
  try {
    return describeMoveConsequences(fen, move);
  } catch {
    return null;
  }
}

export function joinNames(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

export function listPieces(owner: string, pieces: PieceOnSquare[]): string {
  return joinNames(pieces.slice(0, 3).map((p) => `${owner} ${p.name} on ${p.square}`));
}

export function formatPawns(pawns: number): string {
  const rounded = Math.round(Math.abs(pawns) * 10) / 10;
  if (rounded === 1) return "1 pawn";
  return `${rounded.toFixed(1)} pawns`;
}

export function formatPoints(points: number): string {
  return `${points} ${points === 1 ? "point" : "points"}`;
}

/** Usual material values; the king counts as priceless when it captures. */
export const PIECE_POINT_VALUES: Record<MoveConsequences["piece"], number> = {
  p: 1,
  n: 3,
  b: 3,
  r: 5,
  q: 9,
  k: 100,
};

/** Moves until the side `color` is mated, from an engine score in White's view; null when no mate against it. */
export function matedIn(score: EngineScore | undefined, color: PlayerColor): number | null {
  if (!score || score.type !== "mate" || score.value === 0) return null;
  const whiteMates = score.value > 0;
  const colorIsMated = color === "w" ? !whiteMates : whiteMates;
  return colorIsMated ? Math.abs(score.value) : null;
}

export type KeyReasonKind =
  | "mate_unstoppable"
  | "allows_mate"
  | "allows_forced_mate"
  | "loses_piece"
  | "allows_double_attack"
  | "loses_pawn"
  | "leaves_piece_hanging"
  | "misses_mate"
  | "misses_piece"
  | "misses_double_attack"
  | "engine_preference";

export interface KeyReason {
  kind: KeyReasonKind;
  /** Short takeaway used by the offline coach, e.g. "Bh6 loses the rook on h1". */
  headline: string;
  /** The key reason in one plain sentence, as the prompt states it. */
  statement: string;
  /**
   * What a shown answer must contain: one term from every group. A term is a
   * word ("rook", "mate"), a square ("h1") or a move ("Rg1").
   */
  mustMention: ReadonlyArray<ReadonlyArray<string>>;
  /** What the answer must say, for the route log when it does not. */
  subject: string;
  /** Whether a checkmate is part of the reason, so an answer may speak of mate. */
  involvesMate: boolean;
  /** The net loss in points of material the statement gives, when it gives one (a lost piece, minus what the move took). */
  lossPoints?: number;
  /** The lost piece's own value, which an answer may also quote ("a loss of 3 points" for a knight). */
  lostPieceValue?: number;
  /** The piece or pawn the reason says is lost or left hanging; an answer must not call it safe. */
  lost?: { name: string; square: string };
  /** The opponent's move that wins it, or delivers the mate; an answer must not say it cannot happen. */
  decisiveMove?: string;
  /** The move played and the engine's better move, which an answer may talk about freely. */
  playedMove?: string;
  betterMove?: string;
}

export interface KeyReasonInput {
  /** Position before the move. */
  fenBefore: string;
  /** The move that was played (or the alternative being compared). */
  playedSan: string;
  /** The engine's better move in the same position. */
  bestSan: string;
  /** The engine's best reply to the played move, when known. */
  replySan?: string;
  /** Engine score of the better move, White's point of view. */
  scoreBefore?: EngineScore;
  /** Engine score after the played move, White's point of view. */
  scoreAfter?: EngineScore;
  /** "player" (default) says "your rook"; "colors" says "White's rook", for game reviews. */
  voice?: "player" | "colors";
}

const MATE_WORDS = ["mate", "checkmate", "mated", "mates", "mating"] as const;

function movesWord(count: number): string {
  return count === 1 ? "move" : "moves";
}

/**
 * Who the reason talks to: the player ("your rook", "you are") in the Live
 * Coach and Compare, or the side by colour ("White's rook", "White is") in a
 * game review, where the costliest move may be either side's.
 */
interface Voice {
  own: string;
  taker: string;
  isDown: string;
}

const PLAYER_VOICE: Voice = { own: "your", taker: "you take", isDown: "you are still down" };

function colorVoice(color: PlayerColor): Voice {
  const name = colorName(color);
  return { own: `${name}'s`, taker: `${name} takes`, isDown: `${name} is still down` };
}

/** The reason the opponent's best reply hurts, when it is concrete enough to require. */
function replyReason(
  played: MoveConsequences,
  reply: MoveConsequences,
  opponent: string,
  voice: Voice,
): KeyReason | null {
  const p = played.san;
  const r = reply.san;
  const lost = reply.captured;
  if (lost && lost.piece !== "p") {
    const taker = PIECE_POINT_VALUES[reply.piece];
    const unprotected = !reply.capturedWasDefended;
    const gained = Math.max(0, played.materialDelta);
    const net = (unprotected ? lost.value : lost.value - taker) - gained;
    if ((unprotected || taker < lost.value) && net > 0) {
      const trade = played.captured ? `: ${voice.own} ${lost.name} for a ${played.captured.name}, a net loss of ${formatPoints(net)}` : `, a loss of ${formatPoints(net)}`;
      const statement = unprotected
        ? `After ${p}, ${voice.own} ${lost.name} on ${lost.square} is unprotected, and ${opponent}'s ${reply.pieceName} on ${reply.from} takes it with ${r}${trade} of material.`
        : `After ${p}, ${opponent}'s ${reply.pieceName} on ${reply.from} takes ${voice.own} ${lost.name} on ${lost.square} with ${r}; even after ${voice.taker} back, ${voice.isDown} ${formatPoints(net)} of material.`;
      return {
        kind: "loses_piece",
        headline: `${p} loses the ${lost.name} on ${lost.square}`,
        statement,
        mustMention: [[lost.name], [lost.square]],
        subject: `${voice.own} ${lost.name} on ${lost.square} is lost to ${r}`,
        involvesMate: false,
        lossPoints: net,
        lostPieceValue: lost.value,
        lost: { name: lost.name, square: lost.square },
        decisiveMove: bareSan(r),
      };
    }
  }
  if (reply.attackedTargets.length >= 2) {
    const targets = reply.attackedTargets.slice(0, 3);
    return {
      kind: "allows_double_attack",
      headline: `${p} allows a double attack`,
      statement: `After ${p}, ${opponent} can play ${r}, attacking ${listPieces(voice.own, targets)} at the same time.`,
      mustMention: [targets.map((t) => t.square), [r]],
      subject: `${r} attacks ${listPieces(voice.own, targets)} at once`,
      involvesMate: false,
    };
  }
  if (lost && lost.piece === "p" && !reply.capturedWasDefended) {
    return {
      kind: "loses_pawn",
      headline: `${p} loses the pawn on ${lost.square}`,
      statement: `After ${p}, ${voice.own} pawn on ${lost.square} is unprotected, and ${opponent} takes it with ${r}.`,
      mustMention: [["pawn"], [lost.square]],
      subject: `${voice.own} pawn on ${lost.square} is lost to ${r}`,
      involvesMate: false,
      lost: { name: "pawn", square: lost.square },
      decisiveMove: bareSan(r),
    };
  }
  return null;
}

/** What the better move would have won, when it is concrete enough to require. */
function missedReason(played: string, best: MoveConsequences, opponent: string): KeyReason | null {
  const b = best.san;
  if (best.givesMate) {
    return {
      kind: "misses_mate",
      headline: `${played} misses checkmate with ${b}`,
      statement: `${b} was checkmate.`,
      mustMention: [MATE_WORDS, [b]],
      subject: `${b} was checkmate`,
      involvesMate: true,
    };
  }
  const won = best.captured;
  if (won && won.piece !== "p") {
    const taker = PIECE_POINT_VALUES[best.piece];
    if (!best.capturedWasDefended || taker < won.value) {
      return {
        kind: "misses_piece",
        headline: `${played} misses ${b}`,
        statement: best.capturedWasDefended
          ? `${b} would have won material: it takes ${opponent}'s ${won.name} on ${won.square} with a ${best.pieceName}.`
          : `${b} would have won ${opponent}'s unprotected ${won.name} on ${won.square}.`,
        mustMention: [[won.name], [won.square]],
        subject: `${b} wins ${opponent}'s ${won.name} on ${won.square}`,
        involvesMate: false,
      };
    }
  }
  if (best.attackedTargets.length >= 2) {
    const targets = best.attackedTargets.slice(0, 3);
    return {
      kind: "misses_double_attack",
      headline: `${played} misses a double attack`,
      statement: `${b} would have attacked ${listPieces(`${opponent}'s`, targets)} at the same time.`,
      mustMention: [targets.map((t) => t.square), [b]],
      subject: `${b} attacks two pieces at once`,
      involvesMate: false,
    };
  }
  return null;
}

/**
 * The key reason a move is weaker than the engine's choice, in this order:
 * mate that could not be stopped anyway, a mate the move allows, material the
 * reply wins, a double attack, an unprotected pawn, a piece left hanging, then
 * what the better move would have won. When none applies, the reason is the
 * engine's preference and the answer must at least name the better move.
 */
export function findKeyReason(input: KeyReasonInput): KeyReason {
  const reason = computeKeyReason(input);
  const played = safeConsequences(input.fenBefore, input.playedSan);
  const best = safeConsequences(input.fenBefore, input.bestSan);
  return {
    ...reason,
    playedMove: bareSan(played?.san ?? input.playedSan),
    betterMove: bareSan(best?.san ?? input.bestSan),
  };
}

function describeMatingReply(played: string, reply: MoveConsequences): string {
  const opponent = colorName(reply.color);
  const fact = `After ${played}, ${opponent} has ${reply.san}, which is checkmate.`;
  const board = positionFromText(reply.fenAfter);
  const king = board.findPiece({ type: "k", color: board.turn() })[0];
  const checker = board.attackers(king, reply.color);
  if (checker.length !== 1 || checker[0] !== reply.to || !["b", "r", "q"].includes(reply.piece)) return fact;
  const fileDistance = Math.abs(king.charCodeAt(0) - reply.to.charCodeAt(0));
  const rankDistance = Math.abs(Number(king[1]) - Number(reply.to[1]));
  if (Math.max(fileDistance, rankDistance) < 2) return fact;
  const line = fileDistance === 0 ? "file" : rankDistance === 0 ? "rank" : "diagonal";
  return `${fact} The ${reply.pieceName} on ${reply.to} checks the king on ${king} along the ${line}. ${colorName(board.turn())} cannot block the check, take the ${reply.pieceName} or move the king to safety.`;
}

function computeKeyReason(input: KeyReasonInput): KeyReason {
  const mover = sideToMoveOf(input.fenBefore);
  const opponent = colorName(otherColor(mover));
  const played = safeConsequences(input.fenBefore, input.playedSan);
  const best = safeConsequences(input.fenBefore, input.bestSan);
  const reply =
    played && input.replySan ? safeConsequences(played.fenAfter, input.replySan) : null;
  const p = played?.san ?? input.playedSan;
  const b = best?.san ?? input.bestSan;
  const lostBefore = matedIn(input.scoreBefore, mover);
  const lostAfter = matedIn(input.scoreAfter, mover);
  const voice = input.voice === "colors" ? colorVoice(mover) : PLAYER_VOICE;

  if (lostBefore !== null && (lostAfter !== null || reply?.givesMate) &&
      (lostBefore !== 1 || (played && hasDefenceToImmediateMate(input.fenBefore) === false))) {
    const statement = reply?.givesMate
      ? `Every move here allows mate: after ${p}, ${opponent} mates with ${reply.san}.`
      : `Every move here loses to a forced mate: after ${p}, ${opponent} can mate in ${lostAfter} ${movesWord(lostAfter ?? 0)}.`;
    return {
      kind: "mate_unstoppable",
      headline: "Mate can't be stopped",
      statement,
      mustMention: [MATE_WORDS],
      subject: "mate could not be stopped",
      involvesMate: true,
      ...(reply?.givesMate ? { decisiveMove: bareSan(reply.san) } : {}),
    };
  }
  if (reply?.givesMate) {
    return {
      kind: "allows_mate",
      headline: `${p} allows checkmate`,
      statement: describeMatingReply(p, reply),
      mustMention: [MATE_WORDS],
      subject: `${reply.san} is checkmate`,
      involvesMate: true,
      decisiveMove: bareSan(reply.san),
    };
  }
  if (lostAfter !== null) {
    const start = reply ? `, starting with ${reply.san}` : "";
    return {
      kind: "allows_forced_mate",
      headline: `${p} allows a forced mate`,
      statement: `After ${p}, ${opponent} can force checkmate in ${lostAfter} ${movesWord(lostAfter)}${start}.`,
      mustMention: [MATE_WORDS],
      subject: `${opponent} can force mate in ${lostAfter}`,
      involvesMate: true,
    };
  }
  if (played && reply) {
    const fromReply = replyReason(played, reply, opponent, voice);
    if (fromReply) return fromReply;
  }
  const hanging = played?.hangingAfter[0];
  if (played && hanging && !reply) {
    return {
      kind: "leaves_piece_hanging",
      headline: `${p} leaves the ${hanging.name} on ${hanging.square} unprotected`,
      statement: `After ${p}, ${voice.own} ${hanging.name} on ${hanging.square} is attacked and not safely protected.`,
      mustMention: [[hanging.name], [hanging.square]],
      subject: `${voice.own} ${hanging.name} on ${hanging.square} is left unprotected`,
      involvesMate: false,
      lost: { name: hanging.name, square: hanging.square },
    };
  }
  if (best) {
    const missed = missedReason(p, best, opponent);
    if (missed) return missed;
  }
  const replyNote = reply ? ` After ${p}, the engine expects ${opponent} to answer ${reply.san}.` : "";
  return {
    kind: "engine_preference",
    headline: `${b} was stronger than ${p}`,
    statement: `The engine prefers ${b}.${replyNote}`,
    mustMention: [[b]],
    subject: `the better move ${b}`,
    involvesMate: false,
  };
}

/** Moves in an answer, normalized ("…Bxh1+" → "Bxh1"). */
const SAN_IN_TEXT =
  /(?<![A-Za-z0-9_-])(O-O-O|O-O|[KQRBN][a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?|[a-h]x[a-h][1-8](?:=[QRBN])?|[a-h][1-8](?:=[QRBN])?)[+#!?]*(?![A-Za-z0-9_-])/g;

function sanTokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const match of text.matchAll(SAN_IN_TEXT)) out.add(match[1]);
  return out;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Whether `text` contains `term`: a square (also inside a move such as "Bxh1"), a move, or a word. */
export function mentionsTerm(text: string, term: string): boolean {
  if (/^[a-h][1-8]$/.test(term)) {
    return new RegExp(`(?<![a-h1-8])${term}(?![0-9])`, "i").test(text);
  }
  if (/^(?:O-O(?:-O)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?)[+#]?$/.test(term)) {
    return sanTokens(text).has(term.replace(/[+#]+$/, ""));
  }
  return new RegExp(`\\b${escapeRegExp(term)}s?\\b`, "i").test(text);
}

/** The terms of the key reason the text leaves out (empty when it states the reason). */
export function missingReasonTerms(text: string, reason: KeyReason): string[] {
  return reason.mustMention
    .filter((group) => !group.some((term) => mentionsTerm(text, term)))
    .map((group) => group.join(" / "));
}

/** A move as an answer writes it, without check, mate or annotation marks. */
function bareSan(san: string): string {
  return san.replace(/[+#!?]+$/, "");
}

const PLAYED_MOVE_PHRASE =
  /\b(?:the move|this move|your move|the move you made|your last move|playing|you played)\s+(O-O-O|O-O|[KQRBN][a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?|[a-h]x[a-h][1-8](?:=[QRBN])?|[a-h][1-8](?:=[QRBN])?)(?![A-Za-z0-9_-])/gi;

/** A sentence that talks about another move on purpose: the better move, the alternative or the reply. */
const OTHER_MOVE_SENTENCE =
  /\b(?:better|best|stronger|strongest|instead|alternative|engine|recommend\w*|should|would|could|rather|prefer\w*|reply|replies|responds?|answers?|opponent)\b/i;

const LOSS_CLAIM =
  /\b(?:loss of|loses|lose|losing|lost|down)\s+(\d+)\s+(?:points?|pawns?)\b|\b(\d+)\s+(?:points?|pawns?)\s+of\s+material\b/gi;

export interface PlayedMoveCheckInput {
  /** The move the player made, in SAN. */
  playedSan: string;
  /** Moves the answer may present as the opponent's (the reply and its line). */
  opponentSans: readonly string[];
  /** The key reason, whose stated loss the answer must not contradict. */
  reason: KeyReason | null;
}

/**
 * Problems with how an answer treats the move that was played, as plain
 * phrases for the route log: the shown text (headline and explanation) must
 * name the move, must not present another move as the one played ("The move
 * e4 ..."), and must not state a material loss that differs from the one the
 * checked key reason gives.
 */
export function findPlayedMoveProblems(shown: string, input: PlayedMoveCheckInput): string[] {
  const played = bareSan(input.playedSan);
  const out: string[] = [];
  const opponent = new Set(input.opponentSans.map(bareSan));
  let presented: string | null = null;
  for (const sentence of shown.split(/(?<=[.!?])\s+|\n+/)) {
    if (OTHER_MOVE_SENTENCE.test(sentence)) continue;
    for (const match of sentence.matchAll(PLAYED_MOVE_PHRASE)) {
      const named = match[1];
      if (named !== played && !opponent.has(named)) presented ??= named;
    }
  }
  if (presented !== null) {
    out.push(`explained ${presented}, not the move played (${played})`);
  } else if (!mentionsTerm(shown, played)) {
    out.push(`did not name the move played (${played})`);
  }
  const stated = input.reason?.lossPoints;
  const pieceValue = input.reason?.lostPieceValue;
  if (stated !== undefined) {
    for (const match of shown.matchAll(LOSS_CLAIM)) {
      const claimed = Number(match[1] ?? match[2]);
      if (claimed !== stated && claimed !== pieceValue) {
        out.push(`a loss of ${claimed} points of material (the checked loss is ${stated})`);
      }
    }
  }
  return out;
}

const PIECE_WORD: Record<string, PieceOnSquare["piece"]> = {
  king: "k",
  queen: "q",
  rook: "r",
  bishop: "b",
  knight: "n",
  pawn: "p",
};

/** Piece letter (uppercase White, lowercase Black) on each square of a FEN. */
function piecesOnBoard(fen: string): Map<string, string> {
  const board = new Map<string, string>();
  const rows = fen.split(" ")[0]?.split("/") ?? [];
  rows.forEach((row, index) => {
    const rank = 8 - index;
    let file = 0;
    for (const char of row) {
      if (/[1-8]/.test(char)) {
        file += Number(char);
        continue;
      }
      board.set(`${"abcdefgh"[file]}${rank}`, char);
      file += 1;
    }
  });
  return board;
}

/** Give the hint writer an explicit inventory, including the colour and square. */
export function puzzlePieceInventory(fen: string): string {
  const names = Object.fromEntries(Object.entries(PIECE_WORD).map(([name, letter]) => [letter, name]));
  return Array.from(piecesOnBoard(fen), ([square, letter]) =>
    `${letter === letter.toUpperCase() ? "White" : "Black"} ${names[letter.toLowerCase()]} on ${square}`,
  ).join(", ");
}

/** A drill hint can refer to pieces present before or after its checked solution, including promotions. */
export function unsupportedPuzzlePieces(text: string, fens: readonly string[], player: PlayerColor): string[] {
  const letters = new Set(fens.flatMap(fen => Array.from(piecesOnBoard(fen).values())));
  const missing = new Set<string>();
  const mentions = /\b(?:(your opponent's|the opponent's|your|their|white(?:'s)?|black(?:'s)?)\s+)?(king|queen|rook|bishop|knight|pawn)s?\b/gi;
  for (const match of text.replaceAll("’", "'").matchAll(mentions)) {
    const owner = match[1]?.toLowerCase().replace(/^(white|black)$/, "$1's");
    const name = match[2].toLowerCase();
    const exists = Array.from(letters).some(letter =>
      letter.toLowerCase() === PIECE_WORD[name] &&
      claimOwnerMatches(owner, letter === letter.toUpperCase() ? "w" : "b", player),
    );
    if (!exists) missing.add(`${match[0].toLowerCase()} outside the checked puzzle position`);
  }
  return Array.from(missing);
}

export interface ClaimCheckContext {
  /** Positions the answer may describe: before the move, after it, after the reply, after the better move. */
  fens: string[];
  /** The player's colour (the side that made the move); null when the text speaks of White and Black only. */
  player: PlayerColor | null;
  /** Whether a checkmate is anywhere in the checked facts. */
  mateInFacts: boolean;
  /** The played move, when it was weaker than the engine's choice (praise for it is then a contradiction). */
  weakMove: string | null;
}

const OWNER_WORDS: Record<string, "player" | "opponent" | PlayerColor> = {
  your: "player",
  their: "opponent",
  "the opponent's": "opponent",
  "your opponent's": "opponent",
  "white's": "w",
  "black's": "b",
};

const PIECE_CLAIM =
  /\b(your|their|the opponent's|your opponent's|white's|black's)?\s*\b(king|queen|rook|bishop|knight|pawn)s?\s+(?:on|at|from|sitting on|standing on)\s+([a-h][1-8])\b/gi;

const SQUARE_FIRST_CLAIM =
  /\b(your|their|white's|black's|the)\s+([a-h][1-8])[- ](king|queen|rook|bishop|knight|pawn)\b/gi;

const MATE_TEXT = /\b(?:check)?mat(?:e|es|ed|ing)\b/i;

/** A piece said to move or capture along a diagonal ("capturing on the diagonal", "slides down the long diagonal"). */
const DIAGONAL_MOVE =
  /\b(?:captur\w*|tak(?:e|es|ing)|mov(?:e|es|ing)|go(?:es|ing)?|travel\w*|slid(?:e|es|ing)|jump\w*|attack\w*)\s+(?:on|along|down|up|across|over)\s+(?:the\s+)?(?:long\s+|[a-h][1-8]-[a-h][1-8]\s+)?diagonal\b/i;
/** A piece said to move or capture along a file or a rank ("slides down the open file"). */
const LINE_MOVE =
  /\b(?:captur\w*|tak(?:e|es|ing)|mov(?:e|es|ing)|go(?:es|ing)?|travel\w*|slid(?:e|es|ing)|jump\w*|attack\w*)\s+(?:on|along|down|up|across)\s+(?:the\s+)?(?:open\s+|half-open\s+|[a-h]-)?(?:file|rank)\b/i;
const KNIGHT_IN_SENTENCE = /\bknights?\b|(?<![A-Za-z0-9])N[a-h]?[1-8]?x?[a-h][1-8]/;
const ROOK_IN_SENTENCE = /\brooks?\b|(?<![A-Za-z0-9])R[a-h]?[1-8]?x?[a-h][1-8]/;
const BISHOP_IN_SENTENCE = /\bbishops?\b|(?<![A-Za-z0-9])B[a-h]?[1-8]?x?[a-h][1-8]/;
const QUEEN_IN_SENTENCE = /\bqueens?\b|(?<![A-Za-z0-9])Q[a-h]?[1-8]?x?[a-h][1-8]/;
const PAWN_CAPTURE_IN_SENTENCE = /\bpawns?\b|(?<![A-Za-z0-9])[a-h]x[a-h][1-8]/;

/**
 * A move described along a line its piece cannot use: a knight or a rook on a
 * diagonal, a knight or a bishop along a file or rank. Only sentences that name
 * no other piece that could make that move are judged, so "Nf3 frees the long
 * diagonal for the bishop" is not flagged.
 */
function findImpossibleGeometry(text: string): string[] {
  const out: string[] = [];
  for (const sentence of text.split(/(?<=[.!?])\s+|\n+/)) {
    const queen = QUEEN_IN_SENTENCE.test(sentence);
    if (DIAGONAL_MOVE.test(sentence) && !queen && !BISHOP_IN_SENTENCE.test(sentence) && !PAWN_CAPTURE_IN_SENTENCE.test(sentence)) {
      if (KNIGHT_IN_SENTENCE.test(sentence)) out.push("a knight moving along a diagonal");
      else if (ROOK_IN_SENTENCE.test(sentence)) out.push("a rook moving along a diagonal");
    }
    if (LINE_MOVE.test(sentence) && !queen && !ROOK_IN_SENTENCE.test(sentence) && !PAWN_CAPTURE_IN_SENTENCE.test(sentence)) {
      if (KNIGHT_IN_SENTENCE.test(sentence)) out.push("a knight moving along a file or rank");
      else if (BISHOP_IN_SENTENCE.test(sentence)) out.push("a bishop moving along a file or rank");
    }
  }
  return out;
}

const NEGATION = /\b(?:not|n't|no|never|hardly|instead)\b|n't\b/i;

const PRAISE_AFTER_MOVE =
  /^\W*(?:\w+\W+){0,3}?(?:is|was|looks|seemed|seems|is a|was a)\s+(?:a\s+|an\s+|really\s+|very\s+|quite\s+|pretty\s+)*(?:good|great|nice|excellent|solid|clever|smart|brilliant|perfect|fine)\b/i;

const PATRONIZING = /\b(?:nice|good|great)\s+(?:try|job|effort|work)\b|\bwell (?:played|done)\b/i;

function claimOwnerMatches(
  owner: string | undefined,
  pieceColor: PlayerColor,
  player: PlayerColor | null,
): boolean {
  if (!owner) return true;
  const kind = OWNER_WORDS[owner.toLowerCase()];
  if (!kind) return true;
  if (player === null && (kind === "player" || kind === "opponent")) return true;
  if (kind === "player") return pieceColor === player;
  if (kind === "opponent") return pieceColor !== player;
  return pieceColor === kind;
}

function pieceIsThere(
  boards: Map<string, string>[],
  square: string,
  pieceWord: string,
  owner: string | undefined,
  player: PlayerColor | null,
): boolean {
  const letter = PIECE_WORD[pieceWord.toLowerCase()];
  return boards.some((board) => {
    const occupant = board.get(square.toLowerCase());
    if (!occupant || occupant.toLowerCase() !== letter) return false;
    const pieceColor: PlayerColor = occupant === occupant.toUpperCase() ? "w" : "b";
    return claimOwnerMatches(owner, pieceColor, player);
  });
}

/**
 * Statements in an answer that contradict the checked facts: a piece said to
 * stand on a square where no such piece is in any checked position, a mate the
 * engine did not find, or praise for a move the engine rates as weaker.
 */
export function findContradictions(text: string, context: ClaimCheckContext): string[] {
  const out: string[] = [];
  const boards = context.fens.map(piecesOnBoard);
  for (const match of text.matchAll(PIECE_CLAIM)) {
    const [, owner, piece, square] = match;
    if (!pieceIsThere(boards, square, piece, owner, context.player)) {
      out.push(`${owner ? `${owner.toLowerCase()} ` : ""}${piece.toLowerCase()} on ${square.toLowerCase()}`);
    }
  }
  for (const match of text.matchAll(SQUARE_FIRST_CLAIM)) {
    const [, owner, square, piece] = match;
    if (!pieceIsThere(boards, square, piece, owner, context.player)) {
      out.push(`${piece.toLowerCase()} on ${square.toLowerCase()}`);
    }
  }
  if (!context.mateInFacts && MATE_TEXT.test(text)) {
    out.push("a checkmate the engine did not find");
  }
  out.push(...findImpossibleGeometry(text));
  out.push(...findDefenderClaims(text, context.fens, boards, context.player));
  if (context.weakMove) {
    const weak = context.weakMove.replace(/[+#]+$/, "");
    const sentences = text.split(/(?<=[.!?])\s+|\n+/);
    const moveAt = new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(weak)}(?![A-Za-z0-9])`, "g");
    const praised = sentences.some((sentence) => {
      if (NEGATION.test(sentence)) return false;
      if (PATRONIZING.test(sentence)) return true;
      return Array.from(sentence.matchAll(moveAt)).some((match) =>
        PRAISE_AFTER_MOVE.test(sentence.slice((match.index ?? 0) + weak.length)),
      );
    });
    if (praised) out.push(`praise for ${context.weakMove}`);
  }
  return Array.from(new Set(out));
}

const SENTENCE_SPLIT = /(?<=[.!?])\s+|\n+/;

/** A word that makes a safety word mean its opposite ("not safe", "isn't protected", "poorly defended"). */
const NEGATED_BEFORE = /(?:\bnot|n't|\bnever|\bno|\bhardly|\bbarely|\bpoorly|\binsufficiently|\bun)\s+(?:\w+\s+){0,2}$/i;

/** The lost piece called safe, protected or defended. */
const SAFETY_WORD = /\b(?:safe|safely|protected|defended|guarded|secure|secured)\b/gi;

/** The lost piece said not to be lost, hanging or in danger. */
const DANGER_DENIAL =
  /\b(?:(?:not|n't|never)\s+(?:\w+\s+){0,2}(?:lost|in danger|at risk|under attack|attacked|hanging|en prise|threatened|capturable|captured|taken|won)|no\s+(?:danger|threat|risk)|(?:out of|free of|free from)\s+(?:danger|harm)|survives?|escapes?)\b/i;

/** A capture or mate said not to happen: "cannot capture", "won't take", "Bxh1 is not possible". */
const MOVE_DENIAL_VERB =
  /\b(?:cannot|can't|can not|couldn't|could not|won't|will not|wouldn't|would not|doesn't|does not|didn't|did not|never|unable to|not able to|no way to)\s+(?:\w+\s+)?(?:capture|captures|take|takes|taking|win|wins|play|plays|reach|reaches|attack|attacks|threaten|threatens|mate|checkmate|deliver|give)\b/i;
const MOVE_DENIAL_ADJECTIVE =
  /\b(?:is|was|would be|isn't|wasn't)\s*(?:not|n't)?\s*(?:a\s+)?(?:not\s+)?(?:possible|available|legal|a threat|an option|playable|happening)\b/i;
const NOT_MATE = /\b(?:(?:is|was|isn't|wasn't)\s*(?:not|n't)\s+(?:a\s+)?(?:check)?mate|no\s+(?:check)?mate|not\s+(?:a\s+)?(?:check)?mate)\b/i;

function mentionsMoveAfterNegation(sentence: string, move: string): boolean {
  const san = escapeRegExp(move);
  return new RegExp(
    `\\b(?:cannot|can't|can not|won't|will not|doesn't|does not|never|not|no)\\s+(?:\\w+\\s+){0,3}?${san}(?![A-Za-z0-9])|(?<![A-Za-z0-9])${san}[+#]?\\s+(?:is|does|would|will|can)\\s*(?:not|n't)\\s+(?:work|happen|win|capture|take|possible|available|legal)`,
    "i",
  ).test(sentence);
}

function safetyClaimed(sentence: string): boolean {
  for (const match of sentence.matchAll(SAFETY_WORD)) {
    const before = sentence.slice(0, match.index ?? 0);
    if (!NEGATED_BEFORE.test(before)) return true;
  }
  return DANGER_DENIAL.test(sentence);
}

/**
 * Statements that contradict the key reason itself: the lost piece or pawn
 * called safe, protected or not in danger, the opponent's capturing or mating
 * move said not to happen. A sentence that names the engine's better move is
 * left alone, since it may say what that move prevents.
 */
export function findKeyReasonContradictions(text: string, reason: KeyReason | null): string[] {
  if (!reason) return [];
  const out: string[] = [];
  for (const sentence of text.split(SENTENCE_SPLIT)) {
    if (reason.betterMove && mentionsTerm(sentence, reason.betterMove)) continue;
    const { lost, decisiveMove } = reason;
    if (lost) {
      const namesSquare = mentionsTerm(sentence, lost.square);
      const namesPieceOnly =
        mentionsTerm(sentence, lost.name) &&
        !/(?<![a-h1-8])[a-h][1-8](?![0-9])/i.test(sentence) &&
        !/\b(?:their|opponent|black's|white's)\b/i.test(sentence);
      if ((namesSquare || namesPieceOnly) && safetyClaimed(sentence)) {
        out.push(`calls the ${lost.name} on ${lost.square} safe, but it is lost`);
      }
    }
    if (decisiveMove && mentionsTerm(sentence, decisiveMove)) {
      if (
        MOVE_DENIAL_VERB.test(sentence) ||
        MOVE_DENIAL_ADJECTIVE.test(sentence) ||
        mentionsMoveAfterNegation(sentence, decisiveMove)
      ) {
        out.push(`says ${decisiveMove} cannot happen, but it can`);
      }
    }
    if (reason.involvesMate && MATE_TEXT.test(sentence)) {
      const namesMove =
        (decisiveMove !== undefined && mentionsTerm(sentence, decisiveMove)) ||
        (reason.playedMove !== undefined && mentionsTerm(sentence, reason.playedMove));
      if (namesMove && (MOVE_DENIAL_VERB.test(sentence) || NOT_MATE.test(sentence))) {
        out.push("says the checkmate cannot happen, but the engine found it");
      }
    }
  }
  return Array.from(new Set(out));
}

const DEFENDER_OWNER = "your opponent's|the opponent's|your|their|white's|black's|the";
const PIECE_NAMES_RE = "king|queen|rook|bishop|knight|pawn";

/** "<piece> on h1 is protected by <owner> <piece> on h6" */
const PROTECTED_BY = new RegExp(
  `\\b(?:protected|defended|guarded)\\s+by\\s+(?:(${DEFENDER_OWNER})\\s+)?(${PIECE_NAMES_RE})s?\\s+(?:on|at|from)\\s+([a-h][1-8])\\b`,
  "gi",
);
/** "<owner> <piece> on h6 protects <owner> <piece> on h1" */
const PROTECTS = new RegExp(
  `\\b(?:(${DEFENDER_OWNER})\\s+)?(${PIECE_NAMES_RE})s?\\s+(?:on|at)\\s+([a-h][1-8])\\s+(?:also\\s+|still\\s+|now\\s+)?(?:protects|defends|guards)\\s+(?:(?:${DEFENDER_OWNER})\\s+)?(?:(?:${PIECE_NAMES_RE})s?\\s+(?:on|at)\\s+)?([a-h][1-8])\\b`,
  "gi",
);

function colorsForOwner(owner: string | undefined, player: PlayerColor | null): PlayerColor[] {
  if (!owner) return ["w", "b"];
  const kind = OWNER_WORDS[owner.toLowerCase()];
  if (kind === "w" || kind === "b") return [kind];
  if (!kind || player === null) return ["w", "b"];
  return kind === "player" ? [player] : [otherColor(player)];
}

/** Whether a piece of this kind and colour stands on `from` and protects `target`, in some checked position. */
function defenderIsReal(
  fens: readonly string[],
  boards: ReadonlyArray<Map<string, string>>,
  from: string,
  piece: string,
  colors: readonly PlayerColor[],
  target: string,
): boolean {
  const letter = PIECE_WORD[piece.toLowerCase()];
  return boards.some((board, index) => {
    const occupant = board.get(from);
    if (!occupant || occupant.toLowerCase() !== letter) return false;
    const color: PlayerColor = occupant === occupant.toUpperCase() ? "w" : "b";
    if (!colors.includes(color)) return false;
    const protectedPiece = board.get(target);
    if (protectedPiece && (protectedPiece === protectedPiece.toUpperCase() ? "w" : "b") !== color) return false;
    return squareAttackers(fens[index], target, color).includes(from);
  });
}

/**
 * "Protected by" claims that are not true in any checked position: the named
 * piece is not on the square, or it does not protect the square it is said to.
 */
function findDefenderClaims(
  text: string,
  fens: readonly string[],
  boards: ReadonlyArray<Map<string, string>>,
  player: PlayerColor | null,
): string[] {
  const out: string[] = [];
  for (const sentence of text.split(SENTENCE_SPLIT)) {
    for (const match of sentence.matchAll(PROTECTED_BY)) {
      const [, owner, piece, from] = match;
      const squaresBefore = Array.from(
        sentence.slice(0, match.index ?? 0).matchAll(/(?<![A-Za-z0-9])([a-h][1-8])(?![0-9])/g),
        (m) => m[1],
      );
      const target = squaresBefore[squaresBefore.length - 1];
      if (!target) continue;
      if (!defenderIsReal(fens, boards, from.toLowerCase(), piece, colorsForOwner(owner, player), target)) {
        out.push(`${piece.toLowerCase()} on ${from.toLowerCase()} protecting ${target}`);
      }
    }
    for (const match of sentence.matchAll(PROTECTS)) {
      const [, owner, piece, from, target] = match;
      if (!defenderIsReal(fens, boards, from.toLowerCase(), piece, colorsForOwner(owner, player), target.toLowerCase())) {
        out.push(`${piece.toLowerCase()} on ${from.toLowerCase()} protecting ${target.toLowerCase()}`);
      }
    }
  }
  return out;
}

/** Whole sentences that talk down to the player ("Almost!", "Oops!") and carry no chess content. */
const FILLER_SENTENCE =
  /^(?:almost|oops|whoops|uh[- ]oh|oh no|not quite|so close|nice try|good try|great try|good effort|don't worry|keep going|keep it up|you've got this|let's|let us)\b/i;

/** Conversational lead-ins dropped from the start of a sentence ("Okay, that bishop move…"). */
const LEAD_IN = /^(?:okay|ok|so|well|alright|hmm|oh)\s*,\s*/i;

/** Splits prose into sentences without breaking chess notation such as "1...e5" or "…Bxh1". */
function sentencesOf(text: string): string[] {
  return text
    .split(/(?<=[a-z0-9)\]"'’][.!?])\s+(?=[A-Z0-9"“(…])/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

/** Drops a lead-in and capitalizes what follows, unless it starts with a move such as "g4" or "exd5". */
function withoutLeadIn(sentence: string): string {
  const rest = sentence.replace(LEAD_IN, "");
  if (rest === sentence || !rest || /^[a-h](?:x[a-h])?[1-8]/.test(rest)) return rest;
  return `${rest[0].toUpperCase()}${rest.slice(1)}`;
}

/**
 * Calm, adult tone for a coach answer: no exclamation marks in prose, no
 * childish filler sentences or "let's" pep talk, and at most `maxSentences`
 * sentences. Move annotations such as "Bh6!?" are left alone.
 */
export function calmCoachText(text: string, maxSentences = 3): string {
  const flat = text
    .replace(/([A-Za-z)\]"'’])!+(?=\s|$)/g, "$1.")
    .replace(/\s+/g, " ")
    .trim();
  const kept = sentencesOf(flat)
    .filter((sentence) => !FILLER_SENTENCE.test(sentence))
    .map(withoutLeadIn)
    .filter(Boolean)
    .slice(0, maxSentences);
  return kept.join(" ").replace(/([A-Za-z])\.{2}(?=\s|$)/g, "$1.").trim();
}
