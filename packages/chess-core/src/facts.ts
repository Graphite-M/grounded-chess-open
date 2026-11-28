import { Chess, type PieceSymbol, type Square } from "chess.js";
import { describePV, parseUciMove, uciOf, validateBoard } from "./position.js";
import type {
  AnalysisResult,
  CandidateLine,
  CounterfactualReport,
  EngineScore,
  GroundedFact,
  ForcingMoveCount,
  HallucinationCheckResult,
  MoveConsequences,
  PieceOnSquare,
} from "./types.js";
import type { AnalyzeOptions } from "./uci-engine.js";

export const PIECE_NAMES: Record<PieceSymbol, string> = {
  p: "Pawn",
  n: "Knight",
  b: "Bishop",
  r: "Rook",
  q: "Queen",
  k: "King",
};

const PIECE_VALUES: Record<PieceSymbol, number> = {
  p: 1,
  n: 3,
  b: 3,
  r: 5,
  q: 9,
  k: 0,
};

const CENTER_SQUARES: readonly Square[] = ["d4", "e4", "d5", "e5"];

export function formatScore(score: EngineScore): string {
  if (score.type === "mate") {
    if (score.value === 0) return "M0";
    return score.value > 0
      ? `M${score.value}`
      : `-M${Math.abs(score.value)}`;
  }
  const pawns = score.value / 100;
  if (Math.abs(pawns) < 0.005) return "0.00";
  return `${pawns > 0 ? "+" : ""}${pawns.toFixed(2)}`;
}

/** "0.4 pawns", "1 pawn", from centipawns. */
function pawnsText(centipawns: number): string {
  const pawns = Math.round(Math.abs(centipawns) / 10) / 10;
  return pawns === 1 ? "1 pawn" : `${pawns.toFixed(1)} pawns`;
}

function sideName(color: "w" | "b"): "White" | "Black" {
  return color === "w" ? "White" : "Black";
}

function opponentOf(color: "w" | "b"): "w" | "b" {
  return color === "w" ? "b" : "w";
}

function materialBalance(board: Chess): {
  white: number;
  black: number;
  nonPawnWhite: number;
  nonPawnBlack: number;
  pieceCount: number;
} {
  let white = 0;
  let black = 0;
  let nonPawnWhite = 0;
  let nonPawnBlack = 0;
  let pieceCount = 0;

  for (const row of board.board()) {
    for (const cell of row) {
      if (!cell) continue;
      pieceCount++;
      const val = PIECE_VALUES[cell.type];
      if (cell.color === "w") {
        white += val;
        if (cell.type !== "p" && cell.type !== "k") nonPawnWhite += val;
      } else {
        black += val;
        if (cell.type !== "p" && cell.type !== "k") nonPawnBlack += val;
      }
    }
  }
  return { white, black, nonPawnWhite, nonPawnBlack, pieceCount };
}

function centerControlCount(board: Chess, color: "w" | "b"): number {
  let count = 0;
  for (const sq of CENTER_SQUARES) {
    const piece = board.get(sq);
    if (piece?.color === color) count += 2;
    if (board.isAttacked(sq, color)) count += 1;
  }
  return count;
}

function countAttackersOnKing(board: Chess, attackedColor: "w" | "b"): number {
  let kingSquare: Square | null = null;
  for (const rank of "12345678") {
    for (const file of "abcdefgh") {
      const sq = `${file}${rank}` as Square;
      const p = board.get(sq);
      if (p?.type === "k" && p.color === attackedColor) {
        kingSquare = sq;
        break;
      }
    }
    if (kingSquare) break;
  }
  if (!kingSquare) return 0;
  return board.attackers(kingSquare, opponentOf(attackedColor)).length;
}

function detectForkTargets(
  afterBoard: Chess,
  movedSquare: Square,
  moverColor: "w" | "b",
): { piece: PieceSymbol; square: Square }[] {
  const movedPiece = afterBoard.get(movedSquare);
  if (!movedPiece || movedPiece.color !== moverColor) return [];
  const enemy = opponentOf(moverColor);

  // Build a copy with mover's turn to inspect squares attacked by movedSquare
  const fields = afterBoard.fen().split(" ");
  fields[1] = moverColor;
  fields[3] = "-";
  let probe: Chess;
  try {
    probe = new Chess(fields.join(" "));
  } catch {
    return [];
  }

  const targets: { piece: PieceSymbol; square: Square }[] = [];
  const seen = new Set<string>();
  for (const move of probe.moves({ square: movedSquare, verbose: true })) {
    if (!move.captured) continue;
    if (seen.has(move.to)) continue;
    seen.add(move.to);
    const targetPiece = afterBoard.get(move.to as Square);
    if (!targetPiece || targetPiece.color !== enemy) continue;
    const isHighValue =
      targetPiece.type === "k" ||
      PIECE_VALUES[targetPiece.type] > PIECE_VALUES[movedPiece.type];
    const isUndefended = !afterBoard.isAttacked(move.to as Square, enemy);
    if (isHighValue || isUndefended) {
      targets.push({ piece: targetPiece.type, square: move.to as Square });
    }
  }
  return targets;
}

function scoreCpFromMover(score: EngineScore, mover: "w" | "b"): number {
  const sign = mover === "w" ? 1 : -1;
  if (score.type === "cp") return score.value * sign;
  const mateSign = score.value >= 0 ? 1 : -1;
  return mateSign * sign * (10000 - Math.min(99, Math.abs(score.value)) * 10);
}

function isAnalysisResult(
  input: AnalysisResult | CandidateLine,
): input is AnalysisResult {
  return "bestMove" in input && "candidates" in input;
}

const ALL_SQUARES: readonly Square[] = (() => {
  const out: Square[] = [];
  for (const file of "abcdefgh") {
    for (const rank of "12345678") {
      out.push(`${file}${rank}` as Square);
    }
  }
  return out;
})();

function pieceOnSquare(piece: PieceSymbol, square: string): PieceOnSquare {
  return {
    piece,
    name: PIECE_NAMES[piece].toLowerCase(),
    square,
    value: PIECE_VALUES[piece],
  };
}

function lowestAttackerValue(board: Chess, square: Square, by: "w" | "b"): number {
  let lowest = Number.POSITIVE_INFINITY;
  for (const from of board.attackers(square, by)) {
    const attacker = board.get(from as Square);
    if (!attacker) continue;
    // The king can only take an undefended piece; count it as the most expensive attacker.
    const value = attacker.type === "k" ? 100 : PIECE_VALUES[attacker.type];
    lowest = Math.min(lowest, value);
  }
  return lowest;
}

/**
 * Pieces of `color` (not the king) that the other side attacks and that are either
 * undefended or attacked by a cheaper piece. Sorted by value, highest first.
 */
export function findHangingPieces(board: Chess, color: "w" | "b"): PieceOnSquare[] {
  const enemy = opponentOf(color);
  const hanging: PieceOnSquare[] = [];
  for (const square of ALL_SQUARES) {
    const occupant = board.get(square);
    if (!occupant || occupant.color !== color || occupant.type === "k") continue;
    const attackers = board.attackers(square, enemy);
    if (attackers.length === 0) continue;
    const defended = board.attackers(square, color).length > 0;
    const cheapest = lowestAttackerValue(board, square, enemy);
    if (!defended || cheapest < PIECE_VALUES[occupant.type]) {
      hanging.push(pieceOnSquare(occupant.type, square));
    }
  }
  return hanging.sort((a, b) => b.value - a.value);
}

/**
 * Describes what a move does on the real board (SAN or UCI accepted): piece,
 * squares, capture, check, mate, castling, promotion, material change, pieces it
 * now attacks, and own pieces it leaves hanging. Throws if the move is illegal.
 */
export function describeMoveConsequences(
  fen: string,
  move: string,
): MoveConsequences {
  const before = validateBoard(new Chess(fen));
  const mover = before.turn();
  const after = new Chess(before.fen());
  const trimmed = move.trim();
  const played = /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(trimmed)
    ? after.move(parseUciMove(trimmed))
    : after.move(trimmed);

  const matBefore = materialBalance(before);
  const matAfter = materialBalance(after);
  const moverBefore =
    mover === "w" ? matBefore.white - matBefore.black : matBefore.black - matBefore.white;
  const moverAfter =
    mover === "w" ? matAfter.white - matAfter.black : matAfter.black - matAfter.white;

  const capturedSquare = played.flags.includes("e")
    ? `${played.to[0]}${played.from[1]}`
    : played.to;
  const capturedWasDefended = played.captured
    ? after.attackers(played.to, after.turn()).some((from) =>
        after.moves({ square: from, verbose: true }).some((move) => move.to === played.to),
      )
    : false;
  const hangingBefore = findHangingPieces(before, mover);
  const hangingAfter = findHangingPieces(after, mover);
  const stillHanging = new Set(hangingAfter.map((p) => p.square));
  const protectedPieces = hangingBefore.filter(
    (p) => p.square !== played.from && p.square !== played.to && !stillHanging.has(p.square),
  );
  const escapedAttack =
    hangingBefore.some((p) => p.square === played.from) && !stillHanging.has(played.to);

  return {
    san: played.san,
    uci: uciOf(played),
    color: mover,
    piece: played.piece,
    pieceName: PIECE_NAMES[played.piece].toLowerCase(),
    from: played.from,
    to: played.to,
    captured: played.captured ? pieceOnSquare(played.captured, capturedSquare) : null,
    capturedWasDefended,
    promotion: played.promotion
      ? PIECE_NAMES[played.promotion as PieceSymbol].toLowerCase()
      : null,
    castle: played.flags.includes("k")
      ? "kingside"
      : played.flags.includes("q")
        ? "queenside"
        : null,
    enPassant: played.flags.includes("e"),
    givesCheck: after.isCheck(),
    givesMate: after.isCheckmate(),
    givesStalemate: after.isStalemate(),
    materialDelta: moverAfter - moverBefore,
    attackedTargets: detectForkTargets(after, played.to as Square, mover).map((t) =>
      pieceOnSquare(t.piece, t.square),
    ),
    hangingAfter,
    protectedPieces,
    escapedAttack,
    fenAfter: after.fen(),
  };
}

/** Number of checking moves and capturing moves available to the side to move. */
export function countForcingMoves(fen: string): ForcingMoveCount {
  const board = validateBoard(new Chess(fen));
  let checks = 0;
  let captures = 0;
  for (const move of board.moves({ verbose: true })) {
    if (move.san.includes("+") || move.san.includes("#")) checks++;
    if (move.captured) captures++;
  }
  return { checks, captures };
}

/**
 * Plain-English verdict for an engine score (always White's perspective), e.g.
 * "the position is about equal", "White is clearly better", "Black can force mate in 3".
 */
export function describeAdvantage(score: EngineScore): string {
  if (score.type === "mate") {
    if (score.value === 0) return "the game is over";
    const side = score.value > 0 ? "White" : "Black";
    const moves = Math.abs(score.value);
    return `${side} can force mate in ${moves} ${moves === 1 ? "move" : "moves"}`;
  }
  const magnitude = Math.abs(score.value);
  const side = score.value > 0 ? "White" : "Black";
  if (magnitude < 35) return "the position is about equal";
  if (magnitude < 100) return `${side} is slightly better`;
  if (magnitude < 300) return `${side} is clearly better`;
  return `${side} is winning`;
}

/**
 * Verifier-first deterministic fact extraction using chess.js + Stockfish 19.
 * Every statement emitted here is directly backed by rule computation or engine output.
 */
export function extractGroundedFacts(
  fen: string,
  analysis: AnalysisResult | CandidateLine,
  extraCandidates?: CandidateLine[],
): GroundedFact[] {
  const board = validateBoard(new Chess(fen));
  const best = isAnalysisResult(analysis) ? analysis.bestMove : analysis;
  const candidates =
    extraCandidates ??
    (isAnalysisResult(analysis) ? analysis.candidates : [best]);

  const facts: GroundedFact[] = [];
  let seq = 0;
  const push = (
    category: GroundedFact["category"],
    statement: string,
    verifiedBy: GroundedFact["verifiedBy"],
  ) => {
    facts.push({
      id: `fact-${category}-${++seq}`,
      category,
      statement,
      verifiedBy,
    });
  };

  const mover = board.turn();
  const moverLabel = sideName(mover);
  const oppLabel = sideName(opponentOf(mover));
  const matBefore = materialBalance(board);
  const centerBefore = centerControlCount(board, mover);

  const after = new Chess(board.fen());
  const played = after.move(parseUciMove(best.uci));
  const matAfter = materialBalance(after);
  const centerAfter = centerControlCount(after, mover);

  // 1. Move mechanics (verified by chess.js)
  const pieceName = PIECE_NAMES[played.piece];
  if (played.flags.includes("k")) {
    push(
      "move",
      `${moverLabel} castles kingside (${played.san}), tucking the king onto ${played.to} and activating the rook.`,
      "chess.js",
    );
  } else if (played.flags.includes("q")) {
    push(
      "move",
      `${moverLabel} castles queenside (${played.san}), moving the king to ${played.to} and centralizing the rook.`,
      "chess.js",
    );
  } else if (played.flags.includes("e")) {
    push(
      "move",
      `${moverLabel} plays ${played.san}, capturing ${oppLabel}'s pawn en passant on ${played.to}.`,
      "chess.js",
    );
  } else {
    const details: string[] = [
      `${moverLabel} moves the ${pieceName} from ${played.from} to ${played.to} (${played.san})`,
    ];
    if (played.captured) {
      details.push(
        `capturing ${oppLabel}'s ${PIECE_NAMES[played.captured].toLowerCase()}`,
      );
    }
    if (played.promotion) {
      details.push(
        `promoting to a ${PIECE_NAMES[played.promotion as PieceSymbol]}`,
      );
    }
    push("move", `${details.join(", ")}.`, "chess.js");
  }

  // 2. Check / double check / checkmate (verified by chess.js)
  if (after.isCheckmate()) {
    push(
      "tactic",
      `${played.san} delivers immediate checkmate against ${oppLabel}.`,
      "chess.js",
    );
  } else if (after.isCheck()) {
    const checkerCount = countAttackersOnKing(after, opponentOf(mover));
    if (checkerCount >= 2) {
      push(
        "tactic",
        `${played.san} delivers a double check, forcing the ${oppLabel} king to move.`,
        "chess.js",
      );
    } else {
      push(
        "tactic",
        `${played.san} gives check to the ${oppLabel} king.`,
        "chess.js",
      );
    }
  }

  // 3. Engine evaluation & MultiPV gap (verified by stockfish-19), in plain words
  if (best.score.type === "mate") {
    const mateWinner = best.score.value > 0 ? "White" : "Black";
    const moves = Math.abs(best.score.value);
    push(
      "eval",
      best.score.value === 0
        ? `${played.san} delivers checkmate.`
        : `${played.san} forces mate in ${moves} ${moves === 1 ? "move" : "moves"} for ${mateWinner}.`,
      "stockfish-19",
    );
  } else {
    push(
      "eval",
      Math.abs(best.score.value) < 35
        ? `After ${played.san}, the position is about equal.`
        : `After ${played.san}, ${describeAdvantage(best.score)}, by about ${pawnsText(best.score.value)}.`,
      "stockfish-19",
    );
  }

  if (candidates.length >= 2) {
    const second = candidates[1];
    if (best.score.type === "cp" && second.score.type === "cp") {
      const gapCp = Math.abs(
        scoreCpFromMover(best.score, mover) -
          scoreCpFromMover(second.score, mover),
      );
      if (gapCp >= 50) {
        push(
          "eval",
          `${best.san} is about ${pawnsText(gapCp)} better than the next choice, ${second.san}.`,
          "stockfish-19",
        );
      } else {
        push(
          "eval",
          `${best.san} and ${second.san} are close: less than half a pawn apart.`,
          "stockfish-19",
        );
      }
    } else if (best.score.type === "mate" && second.score.type !== "mate") {
      push(
        "eval",
        `${best.san} forces mate in ${Math.abs(best.score.value)}; ${second.san} does not.`,
        "stockfish-19",
      );
    }
  }

  // 4. Material balance delta & tactical fork detection (verified by chess.js)
  const moverMatBefore =
    mover === "w"
      ? matBefore.white - matBefore.black
      : matBefore.black - matBefore.white;
  const moverMatAfter =
    mover === "w"
      ? matAfter.white - matAfter.black
      : matAfter.black - matAfter.white;
  const matDelta = moverMatAfter - moverMatBefore;
  if (matDelta > 0) {
    push(
      "tactic",
      `${played.san} wins ${matDelta} ${matDelta === 1 ? "point" : "points"} of material at once.`,
      "chess.js",
    );
  }

  const forkTargets = detectForkTargets(after, played.to as Square, mover);
  if (forkTargets.length >= 2) {
    const targetList = forkTargets
      .slice(0, 3)
      .map((t) => `${PIECE_NAMES[t.piece].toLowerCase()} on ${t.square}`)
      .join(" and ");
    push(
      "tactic",
      `${played.san} attacks ${oppLabel}'s ${targetList} at the same time (a fork).`,
      "chess.js",
    );
  }

  // 5. Center control, king safety, and 3-ply conditional plan
  if (centerAfter > centerBefore) {
    push(
      "plan",
      `${played.san} adds to ${moverLabel}'s control of the center (d4, e4, d5 and e5).`,
      "chess.js",
    );
  }

  const pvDescribed = describePV(board.fen(), best.pvUci.slice(0, 3));
  if (pvDescribed.length >= 3) {
    push(
      "plan",
      `Plan: ${pvDescribed[0].san}; if ${oppLabel} answers ${pvDescribed[1].san}, then ${pvDescribed[2].san} (the engine's line, not forced).`,
      "stockfish-19",
    );
  } else if (pvDescribed.length === 2) {
    push(
      "plan",
      `After ${pvDescribed[0].san}, the engine expects ${oppLabel} to answer ${pvDescribed[1].san} (not forced).`,
      "stockfish-19",
    );
  }

  // 6. Endgame indicators
  const totalNonPawn = matAfter.nonPawnWhite + matAfter.nonPawnBlack;
  if (totalNonPawn <= 24 || matAfter.pieceCount <= 10) {
    push(
      "endgame",
      `Endgame: ${matAfter.pieceCount} pieces are left, so an active king and passed pawns matter most.`,
      "chess.js",
    );
  }

  return facts;
}

/**
 * Runs bounded Stockfish counterfactual searches comparing a user-proposed
 * alternative move against the engine's reference recommendation, including
 * the opponent's top 2 replies after the alternative.
 */
export async function buildCounterfactualReport(
  engine: { analyze(options: AnalyzeOptions): Promise<AnalysisResult> },
  fen: string,
  referenceMove: CandidateLine,
  alternativeUci: string,
  budgetMs = 900,
  signal?: AbortSignal,
): Promise<CounterfactualReport> {
  const board = validateBoard(new Chess(fen));
  const mover = board.turn();
  const parsedAlt = parseUciMove(alternativeUci);

  const afterAlt = new Chess(board.fen());
  const altMoveObj = afterAlt.move(parsedAlt);
  const canonicalAltUci =
    altMoveObj.from + altMoveObj.to + (altMoveObj.promotion ?? "");

  const altBudget = Math.max(150, Math.round(budgetMs * 0.55));
  const replyBudget = Math.max(150, Math.round(budgetMs * 0.45));

  const altResult = await engine.analyze({
    fen: board.fen(),
    movetimeMs: altBudget,
    multiPv: 1,
    searchMoves: [canonicalAltUci],
    signal,
  });

  const alternativeMove = altResult.bestMove;
  let opponentReplies: CandidateLine[] = [];

  if (afterAlt.moves().length > 0) {
    const replyResult = await engine.analyze({
      fen: afterAlt.fen(),
      movetimeMs: replyBudget,
      multiPv: Math.min(2, afterAlt.moves().length),
      signal,
    });
    opponentReplies = replyResult.candidates.slice(0, 2);
  }

  const refMoverCp = scoreCpFromMover(referenceMove.score, mover);
  const altMoverCp = scoreCpFromMover(alternativeMove.score, mover);
  const cpLoss = Math.max(0, Math.round(refMoverCp - altMoverCp));

  const mateMismatch =
    referenceMove.score.type === "mate" ||
    alternativeMove.score.type === "mate" ||
    cpLoss >= 5000;

  const facts: GroundedFact[] = [
    {
      id: "fact-counterfactual-1",
      category: "counterfactual",
      statement:
        cpLoss === 0
          ? `${alternativeMove.san} is as good as ${referenceMove.san}.`
          : mateMismatch
            ? `With ${referenceMove.san}, ${describeAdvantage(referenceMove.score)}; with ${alternativeMove.san}, ${describeAdvantage(alternativeMove.score)}.`
            : `${alternativeMove.san} gives away about ${pawnsText(cpLoss)} compared with ${referenceMove.san}.`,
      verifiedBy: "stockfish-19",
    },
  ];

  if (opponentReplies.length > 0) {
    const oppName = sideName(opponentOf(mover));
    const replySummary = opponentReplies.map((r) => r.san).join(" or ");
    facts.push({
      id: "fact-counterfactual-2",
      category: "counterfactual",
      statement: `After ${alternativeMove.san}, ${oppName}'s strongest ${opponentReplies.length === 1 ? "reply is" : "replies are"} ${replySummary}.`,
      verifiedBy: "stockfish-19",
    });
  } else if (afterAlt.isCheckmate()) {
    facts.push({
      id: "fact-counterfactual-2",
      category: "counterfactual",
      statement: `${alternativeMove.san} delivers immediate checkmate.`,
      verifiedBy: "chess.js",
    });
  }

  return {
    fen: board.fen(),
    referenceMove,
    alternativeMove,
    cpLoss,
    opponentReplies,
    facts,
  };
}

function normalizeSan(san: string): string {
  return san.replace(/[+#!?]+$/g, "").replace(/0/g, "O").trim();
}

const SQUARE_PREPOSITIONS =
  /\b(?:from|to|on|at|square|squares|via|of|into|onto|toward|towards|over|near|controls?|controlling|defends?|defending|attacks?|attacking|occupies?|occupying|protects?|protecting|covers?|covering|targets?|targeting|lands?\s+on|stands?\s+on|reaches?|reaching|blocks?|blocking|vacates?|vacating|pawn\s+on|knight\s+on|bishop\s+on|rook\s+on|queen\s+on|king\s+on)\s*$/i;

const MOVE_CONTEXT_PREFIX =
  /(?:\b(?:play|plays|playing|played|move|moves|moved|reply|replies|replied|response|respond|responds|continue|continues|continuing|push|pushes|pushed|advance|advances|advanced|try|tries|tried|choose|chooses|chose|with|after|versus|vs\.?|over|instead\s+of|beats?|outperforms?|recommends?|recommended|suggests?|suggested|best|better|alternative|line|variation)\s+|\d+\.\s*(?:\.\.\s*)?|\(\s*)$/i;

/**
 * Deterministic runtime hallucination verifier: extracts SAN chess moves mentioned
 * in AI-generated text and verifies every one is either legal in `fen` or present
 * in `allowedSans` (verified PV / counterfactual moves).
 */
export function validateAiOutputAgainstFacts(
  aiText: string,
  fen: string,
  allowedSans: string[] = [],
): HallucinationCheckResult {
  const board = validateBoard(new Chess(fen));
  const legalExact = new Set<string>(board.moves());
  const legalBase = new Set<string>([...legalExact].map(normalizeSan));
  const allowedBase = new Set<string>(allowedSans.map(normalizeSan));

  const isAllowed = (token: string): boolean => {
    const norm = normalizeSan(token);
    return legalExact.has(token) || legalBase.has(norm) || allowedBase.has(norm);
  };

  const hallucinated: string[] = [];
  const seen = new Set<string>();
  const flag = (move: string) => {
    const key = normalizeSan(move);
    if (!seen.has(key)) {
      seen.add(key);
      hallucinated.push(move);
    }
  };

  // 1. Castling notation: O-O-O or O-O (with optional check/mate)
  const castlingRegex = /(?<![A-Za-z0-9-])(O-O-O|O-O|0-0-0|0-0)([+#])?(?![A-Za-z0-9-])/g;
  for (const match of aiText.matchAll(castlingRegex)) {
    const token = match[0];
    if (!isAllowed(token)) flag(token);
  }

  // 2. Unambiguous piece SAN moves, pawn captures, and pawn promotions
  // Examples: Nf3, Bxc6+, Rxd8#, Nbd2, R1e2, Qh4+, exd5, dxe6+, e8=Q, axb8=N+
  const strongSanRegex =
    /(?<![A-Za-z0-9])((?:[KQRBN][a-h]?[1-8]?x?[a-h][1-8])|(?:[a-h]x[a-h][1-8](?:=[QRBN])?)|(?:[a-h][18]=[QRBN]))([+#])?(?![A-Za-z0-9])/g;
  for (const match of aiText.matchAll(strongSanRegex)) {
    const token = match[0];
    if (!isAllowed(token)) flag(token);
  }

  // 3. Bare pawn advances (e.g. "play e4", "1. d4", "f7+"), carefully ignoring
  // bare square references like "from g1 to f3" or "controls d5".
  const pawnAdvanceRegex = /(?<![A-Za-z0-9])([a-h][2-7])([+#])?(?![A-Za-z0-9])/g;
  for (const match of aiText.matchAll(pawnAdvanceRegex)) {
    const token = match[0];
    const hasCheckSuffix = Boolean(match[2]);
    const startIdx = match.index ?? 0;
    const prefix = aiText.slice(Math.max(0, startIdx - 40), startIdx);

    if (!hasCheckSuffix && SQUARE_PREPOSITIONS.test(prefix)) {
      continue;
    }
    if (hasCheckSuffix || MOVE_CONTEXT_PREFIX.test(prefix)) {
      if (!isAllowed(token)) flag(token);
    }
  }

  return {
    grounded: hallucinated.length === 0,
    hallucinatedMoves: hallucinated,
  };
}

/**
 * Squares of the pieces of `color` that attack (or, on a square holding their
 * own piece, protect) `square` in `fen`. Empty for a square or position that
 * is not valid.
 */
export function squareAttackers(fen: string, square: string, color: "w" | "b"): string[] {
  try {
    return new Chess(fen).attackers(square as Square, color);
  } catch {
    return [];
  }
}
