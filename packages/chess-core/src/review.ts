import { Chess } from "chess.js";
import { extractGroundedFacts } from "./facts.js";
import { hashPosition, uciOf, validateBoard } from "./position.js";
import type {
  AnalysisResult,
  EngineScore,
  GameReviewReport,
  MoveClassification,
  ReviewedPly,
  SampleGame,
} from "./types.js";
import type { AnalyzeOptions } from "./uci-engine.js";

export interface MoveClassificationResult {
  cpLoss: number;
  classification: MoveClassification;
  mateChange: {
    lostMate: boolean;
    allowedMate: boolean;
  } | null;
  /**
   * The mover was already being mated before the move (the engine's best
   * move also loses to a forced mate) and still is after it: no move could
   * stop the mate, so the grade says that instead of "Good" or "Best".
   */
  mateUnstoppable: boolean;
}

/** Whether the side `color` is being mated in this White-perspective score. */
function matedSide(score: EngineScore, color: "w" | "b"): boolean {
  if (score.type !== "mate" || score.value === 0) return false;
  return color === "w" ? score.value < 0 : score.value > 0;
}

/** A pre-move mate-in-one against the mover can be checked exactly in two plies. */
export function hasDefenceToImmediateMate(fen: string): boolean | undefined {
  let board: Chess;
  try {
    board = new Chess(fen);
  } catch {
    return undefined;
  }
  const moves = board.moves();
  if (!moves.length) return undefined;
  return moves.some(move => {
    board.move(move);
    const canAvoidMate = !board.moves().some(reply => reply.endsWith("#"));
    board.undo();
    return canAvoidMate;
  });
}

/**
 * True when every legal move loses to a forced mate: the engine's best move
 * before the move is a mate against the mover, and so is the score after it.
 */
export function isMateUnstoppable(
  before: EngineScore,
  after: EngineScore,
  color: "w" | "b",
  fenBefore?: string,
): boolean {
  return matedSide(before, color) && matedSide(after, color) &&
    (!fenBefore || Math.abs(before.value) !== 1 || hasDefenceToImmediateMate(fenBefore) === false);
}

export interface ReviewGameOptions {
  id?: string;
  title?: string;
  budgetMs?: number;
  onProgress?: (progress: {
    current: number;
    total: number;
    ply?: ReviewedPly;
  }) => void;
  signal?: AbortSignal;
}

export const SAMPLE_GAMES: SampleGame[] = [
  {
    id: "sample-opera-game-1858",
    title: "The Opera Game (Morphy vs. Allies, 1858)",
    description:
      "Classic rapid development, central pins, and a famous queen sacrifice mate.",
    pgn: `[Event "Paris Opera"]
[Site "Paris FRA"]
[Date "1858.??.??"]
[White "Paul Morphy"]
[Black "Duke Karl / Count Isouard"]
[Result "1-0"]

1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7 8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7 Rxd7 14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ Nxb8 17. Rd8# 1-0`,
  },
  {
    id: "sample-fried-liver-attack",
    title: "Fried Liver Tactical Blunder (Italian Game)",
    description:
      "Black falls into 5...Nxd5?? allowing the classic 6.Nxf7 king hunt.",
    pgn: `[Event "Tactical Study"]
[White "White"]
[Black "Black"]
[Result "*"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 4. Ng5 d5 5. exd5 Nxd5 6. Nxf7 Kxf7 7. Qf3+ Ke6 8. Nc3 Nb4 9. Qe4 c6 10. a3 Na6 11. d4 *`,
  },
  {
    id: "sample-qgd-elephant-trap",
    title: "Queen's Gambit Elephant Trap",
    description:
      "A classic opening mistake (6.Nxd5??) punished by 6...Nxd5 and 7...Bb4+.",
    pgn: `[Event "Positional & Tactical Study"]
[White "White"]
[Black "Black"]
[Result "*"]

1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Bg5 Nbd7 5. cxd5 exd5 6. Nxd5 Nxd5 7. Bxd8 Bb4+ 8. Qd2 Bxd2+ 9. Kxd2 Kxd8 *`,
  },
];

/**
 * Classifies a played move using White-perspective before/after evaluations:
 * - Same as best move: "best"
 * - Lost forced mate or allowed forced mate: "blunder"
 * - 50-99 cp loss: "inaccuracy"
 * - 100-199 cp loss: "mistake"
 * - >= 200 cp loss: "blunder"
 * - < 50 cp loss: "good"
 */
export function classifyMove(
  before: EngineScore,
  after: EngineScore,
  color: "w" | "b",
  sameMove = false,
  fenBefore?: string,
): MoveClassificationResult {
  if (fenBefore && matedSide(before, color) && Math.abs(before.value) === 1 &&
      matedSide(after, color) && Math.abs(after.value) === 1 && hasDefenceToImmediateMate(fenBefore)) {
    return { cpLoss: 1000, classification: "blunder", mateChange: { lostMate: false, allowedMate: true }, mateUnstoppable: false };
  }
  if (sameMove) {
    return {
      cpLoss: 0,
      classification: "best",
      mateChange: null,
      mateUnstoppable: isMateUnstoppable(before, before, color, fenBefore),
    };
  }

  const side = color === "w" ? 1 : -1;
  if (before.type === "mate" || after.type === "mate") {
    const beforeMateSide =
      before.type === "mate" ? Math.sign(before.value) * side : 0;
    const afterMateSide =
      after.type === "mate" ? Math.sign(after.value) * side : 0;
    const lostMate = beforeMateSide === 1 && afterMateSide !== 1;
    const allowedMate = afterMateSide === -1 && beforeMateSide !== -1;

    if (lostMate || allowedMate) {
      return {
        cpLoss: 1000,
        classification: "blunder",
        mateChange: { lostMate, allowedMate },
        mateUnstoppable: false,
      };
    }

    // Both positions are still mate in mover's favor or already lost mate
    return {
      cpLoss: 0,
      classification: "good",
      mateChange: { lostMate: false, allowedMate: false },
      mateUnstoppable: isMateUnstoppable(before, after, color, fenBefore),
    };
  }

  const cpLoss = Math.max(0, Math.round((before.value - after.value) * side));
  let classification: MoveClassification;
  if (cpLoss >= 200) {
    classification = "blunder";
  } else if (cpLoss >= 100) {
    classification = "mistake";
  } else if (cpLoss >= 50) {
    classification = "inaccuracy";
  } else {
    classification = "good";
  }

  return { cpLoss, classification, mateChange: null, mateUnstoppable: false };
}

/**
 * Computes a deterministic 0-100 accuracy score from per-ply centipawn losses.
 */
export function calculateAccuracy(cpLosses: number[]): number {
  if (cpLosses.length === 0) return 100;
  const total = cpLosses.reduce(
    (sum, loss) => sum + Math.min(1000, Math.max(0, loss)),
    0,
  );
  const avgLoss = total / cpLosses.length;
  const raw = 100 * Math.exp(-0.0042 * avgLoss);
  return Math.max(0, Math.min(100, Math.round(raw * 10) / 10));
}

export async function reviewGame(
  engine: { analyze(options: AnalyzeOptions): Promise<AnalysisResult> },
  pgn: string,
  options: ReviewGameOptions = {},
): Promise<GameReviewReport> {
  const loaded = new Chess();
  loaded.loadPgn(pgn);
  validateBoard(loaded);

  const history = loaded.history({ verbose: true });
  const rootFen = history[0]?.before ?? loaded.fen();
  const headers = loaded.getHeaders();
  const defaultTitle =
    headers.White && headers.Black
      ? `${headers.White} vs. ${headers.Black}`
      : "Reviewed Game";
  const title = options.title?.trim() || defaultTitle;
  const budgetMs = Math.max(80, options.budgetMs ?? 350);

  const replay = new Chess(rootFen);
  const plies: ReviewedPly[] = [];
  const counts: Record<MoveClassification, number> = {
    best: 0,
    good: 0,
    inaccuracy: 0,
    mistake: 0,
    blunder: 0,
  };
  const whiteLosses: number[] = [];
  const blackLosses: number[] = [];

  for (let i = 0; i < history.length; i++) {
    if (options.signal?.aborted) {
      const err = new Error("Game review cancelled");
      err.name = "AbortError";
      throw err;
    }

    const moveRecord = history[i];
    const fenBefore = replay.fen();
    const color = replay.turn();
    const playedUci = uciOf(moveRecord);

    const bestAnalysis = await engine.analyze({
      fen: fenBefore,
      movetimeMs: budgetMs,
      multiPv: 1,
      signal: options.signal,
    });

    const applied = replay.move(moveRecord.san);
    const fenAfter = replay.fen();
    const sameMove = bestAnalysis.bestMove.uci === playedUci;

    let evalAfter: EngineScore;
    // The engine's best answer to the move played (second move of its line).
    let replySan: string | undefined;
    if (sameMove) {
      evalAfter = bestAnalysis.bestMove.score;
      replySan = bestAnalysis.bestMove.pvSan[1];
    } else if (replay.isCheckmate()) {
      evalAfter = { type: "mate", value: color === "w" ? 1 : -1 };
    } else if (replay.isDraw()) {
      evalAfter = { type: "cp", value: 0 };
    } else {
      const playedAnalysis = await engine.analyze({
        fen: fenBefore,
        movetimeMs: budgetMs,
        multiPv: 1,
        searchMoves: [playedUci],
        signal: options.signal,
      });
      evalAfter = playedAnalysis.bestMove.score;
      replySan = playedAnalysis.bestMove.pvSan[1];
    }

    const graded = classifyMove(
      bestAnalysis.bestMove.score,
      evalAfter,
      color,
      sameMove,
      fenBefore,
    );
    counts[graded.classification]++;
    if (color === "w") whiteLosses.push(graded.cpLoss);
    else blackLosses.push(graded.cpLoss);

    const facts = extractGroundedFacts(fenBefore, bestAnalysis);
    const ply: ReviewedPly = {
      ply: i + 1,
      moveNumber: Math.floor(i / 2) + 1,
      color,
      san: applied.san,
      uci: playedUci,
      fenBefore,
      fenAfter,
      bestSan: bestAnalysis.bestMove.san,
      bestUci: bestAnalysis.bestMove.uci,
      evalBefore: bestAnalysis.bestMove.score,
      evalAfter,
      cpLoss: graded.cpLoss,
      classification: graded.classification,
      pvSan: [...bestAnalysis.bestMove.pvSan],
      facts,
      ...(replySan ? { replySan } : {}),
    };

    plies.push(ply);
    options.onProgress?.({ current: i + 1, total: history.length, ply });
  }

  const criticalMoments = plies
    .filter(
      (p) => p.classification === "blunder" || p.classification === "mistake",
    )
    .sort((a, b) => b.cpLoss - a.cpLoss || a.ply - b.ply)
    .slice(0, 8);

  const id =
    options.id ??
    `review-${hashPosition(`${title}|${rootFen}|${history.map(uciOf).join(",")}`)}`;

  return {
    id,
    title,
    pgn: pgn.trim(),
    totalPlies: plies.length,
    accuracyWhite: calculateAccuracy(whiteLosses),
    accuracyBlack: calculateAccuracy(blackLosses),
    counts,
    plies,
    criticalMoments,
  };
}
