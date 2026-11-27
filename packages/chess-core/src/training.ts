import { Chess, type PieceSymbol } from "chess.js";
import { hashPosition, parseUciMove, uciOf, validateBoard } from "./position.js";
import type {
  GameReviewReport,
  ProgressiveHint,
  TrainingExercise,
} from "./types.js";

export const SPACED_REPETITION_DAYS = [1, 3, 7, 14, 30] as const;
export const RETRY_DELAY_MS = 10 * 60 * 1000;
const DAY_MS = 86_400_000;

const PIECE_LABELS: Record<PieceSymbol, string> = {
  p: "Pawn",
  n: "Knight",
  b: "Bishop",
  r: "Rook",
  q: "Queen",
  k: "King",
};

/**
 * Exhaustively finds all legal immediate checkmate moves (in UCI) for a FEN.
 */
export function findMateInOneMoves(fen: string): string[] {
  const board = validateBoard(new Chess(fen));
  const mates: string[] = [];
  for (const move of board.moves({ verbose: true })) {
    board.move(move);
    if (board.isCheckmate()) {
      mates.push(uciOf(move));
    }
    board.undo();
  }
  return mates.sort();
}

interface StarterSeed {
  id: string;
  fen: string;
  solutionUci: string;
  theme: string;
  mateInOne?: boolean;
  evalGainCp: number;
}

const STARTER_SEEDS: StarterSeed[] = [
  {
    id: "starter-back-rank-mate",
    fen: "6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1",
    solutionUci: "e1e8",
    theme: "Back-Rank Mate",
    mateInOne: true,
    evalGainCp: 1000,
  },
  {
    id: "starter-queen-mate-black",
    fen: "8/8/8/8/8/6k1/4q3/7K b - - 0 1",
    solutionUci: "e2g2",
    theme: "Queen & King Checkmate",
    mateInOne: true,
    evalGainCp: 1000,
  },
  {
    id: "starter-smothered-mate",
    fen: "6rk/6pp/8/6N1/8/8/5PPP/6K1 w - - 0 1",
    solutionUci: "g5f7",
    theme: "Smothered Mate",
    mateInOne: true,
    evalGainCp: 1000,
  },
  {
    id: "starter-arabian-mate",
    fen: "7k/2R5/5N2/8/8/8/6PP/6K1 w - - 0 1",
    solutionUci: "c7h7",
    theme: "Arabian Mate",
    mateInOne: true,
    evalGainCp: 1000,
  },
  {
    id: "starter-knight-fork",
    fen: "r3k2r/ppp2ppp/2n5/1N1q4/8/8/PPP2PPP/R2Q1RK1 w kq - 0 1",
    solutionUci: "b5c7",
    theme: "Royal Knight Fork",
    mateInOne: false,
    evalGainCp: 750,
  },
  {
    id: "starter-back-rank-black",
    fen: "3r2k1/5ppp/8/8/8/8/5PPP/6K1 b - - 0 1",
    solutionUci: "d8d1",
    theme: "Back-Rank Strike",
    mateInOne: true,
    evalGainCp: 1000,
  },
];

function buildVerifiedStarter(seed: StarterSeed): TrainingExercise {
  const board = validateBoard(new Chess(seed.fen));
  const canonicalFen = board.fen();
  const sideToMove = board.turn();

  const applied = board.move(parseUciMove(seed.solutionUci));
  if (seed.mateInOne && !board.isCheckmate()) {
    throw new Error(
      `Starter exercise "${seed.id}" solution ${seed.solutionUci} is not checkmate.`,
    );
  }

  let altSolutionsUci: string[] = [];
  if (seed.mateInOne) {
    altSolutionsUci = findMateInOneMoves(canonicalFen).filter(
      (uci) => uci !== seed.solutionUci,
    );
  }

  return {
    id: seed.id,
    fen: canonicalFen,
    sideToMove,
    solutionUci: seed.solutionUci,
    solutionSan: applied.san,
    altSolutionsUci,
    theme: seed.theme,
    source: "starter",
    evalGainCp: seed.evalGainCp,
    dueAt: 0,
    intervalIndex: 0,
    attempts: 0,
    solved: 0,
  };
}

/**
 * Six seeded tactical and mate-in-1 exercises verified by chess.js at load time.
 */
export const STARTER_EXERCISES: TrainingExercise[] = STARTER_SEEDS.map(
  buildVerifiedStarter,
);

export function extractExercisesFromReview(
  review: GameReviewReport,
  options: { nowMs?: number; maxExercises?: number; minCpLoss?: number } = {},
): TrainingExercise[] {
  const nowMs = options.nowMs ?? Date.now();
  const maxExercises = options.maxExercises ?? 6;
  const minCpLoss = options.minCpLoss ?? 100;

  const candidates = review.plies
    .filter(
      (ply) =>
        (ply.classification === "blunder" ||
          ply.classification === "mistake") &&
        ply.cpLoss >= minCpLoss,
    )
    .sort((a, b) => b.cpLoss - a.cpLoss || a.ply - b.ply);

  const exercises: TrainingExercise[] = [];
  for (const ply of candidates) {
    if (exercises.length >= maxExercises) break;
    try {
      const board = validateBoard(new Chess(ply.fenBefore));
      const applied = board.move(parseUciMove(ply.bestUci));
      const mateMoves = board.isCheckmate()
        ? findMateInOneMoves(ply.fenBefore).filter((u) => u !== ply.bestUci)
        : [];

      // Plain names a player recognises (they show as the drill's title and in hint 1).
      const theme = board.isCheckmate()
        ? "Missed Checkmate"
        : ply.classification === "blunder"
          ? "Fix Your Big Mistake"
          : "Fix Your Mistake";

      exercises.push({
        id: `drill-${hashPosition(`${review.id}|${ply.ply}|${ply.fenBefore}`)}`,
        fen: ply.fenBefore,
        sideToMove: ply.color,
        solutionUci: ply.bestUci,
        solutionSan: applied.san,
        altSolutionsUci: mateMoves,
        theme,
        source: "game_mistake",
        gameTitle: review.title,
        evalGainCp: ply.cpLoss,
        dueAt: nowMs,
        intervalIndex: 0,
        attempts: 0,
        solved: 0,
      });
    } catch {
      // Skip any ply whose position cannot be cleanly replayed
    }
  }

  return exercises;
}

export function getProgressiveHint(
  exercise: TrainingExercise,
  stage: 1 | 2 | 3,
): ProgressiveHint {
  const board = validateBoard(new Chess(exercise.fen));
  const move = board.move(parseUciMove(exercise.solutionUci));
  const pieceName = PIECE_LABELS[move.piece];

  if (stage === 1) {
    return {
      stage: 1,
      piece: pieceName,
      text: `Look for a ${pieceName} move. Drill: ${exercise.theme}.`,
    };
  }
  if (stage === 2) {
    return {
      stage: 2,
      piece: pieceName,
      fromSquare: move.from,
      text: `Move your ${pieceName} starting from ${move.from}.`,
    };
  }
  return {
    stage: 3,
    piece: pieceName,
    fromSquare: move.from,
    moveSan: move.san,
    moveUci: exercise.solutionUci,
    text: `Play ${move.san} (${move.from} to ${move.to}).`,
  };
}

export interface GradeAttemptResult {
  correct: boolean;
  exercise: TrainingExercise;
  feedback: string;
}

export function gradeExerciseAttempt(
  exercise: TrainingExercise,
  moveUci: string,
  nowMs: number = Date.now(),
): GradeAttemptResult {
  const normalized = moveUci.trim().toLowerCase();
  const accepted = new Set<string>([
    exercise.solutionUci.toLowerCase(),
    ...exercise.altSolutionsUci.map((u) => u.toLowerCase()),
  ]);

  let correct = accepted.has(normalized);

  // Also accept any legal immediate checkmate if the solution itself is checkmate.
  if (!correct && /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(normalized)) {
    try {
      const checkBoard = new Chess(exercise.fen);
      checkBoard.move(parseUciMove(exercise.solutionUci));
      if (checkBoard.isCheckmate()) {
        const attemptBoard = new Chess(exercise.fen);
        attemptBoard.move(parseUciMove(normalized));
        if (attemptBoard.isCheckmate()) {
          correct = true;
        }
      }
    } catch {
      // Illegal attempt stays incorrect
    }
  }

  if (correct) {
    const previousCorrect = exercise.lastResult !== undefined
      ? exercise.lastResult === "correct"
      : exercise.intervalIndex > 0 || (exercise.attempts > 0 && exercise.attempts === exercise.solved);
    const nextIntervalIdx =
      previousCorrect
        ? Math.min(
            exercise.intervalIndex + 1,
            SPACED_REPETITION_DAYS.length - 1,
          )
        : 0;
    const days = SPACED_REPETITION_DAYS[nextIntervalIdx];
    const updated: TrainingExercise = {
      ...exercise,
      attempts: exercise.attempts + 1,
      solved: exercise.solved + 1,
      intervalIndex: nextIntervalIdx,
      dueAt: nowMs + days * DAY_MS,
      lastResult: "correct",
    };
    return {
      correct: true,
      exercise: updated,
      feedback: `Correct! Next review scheduled in ${days} ${days === 1 ? "day" : "days"}.`,
    };
  }

  const updated: TrainingExercise = {
    ...exercise,
    attempts: exercise.attempts + 1,
    intervalIndex: 0,
    dueAt: nowMs + RETRY_DELAY_MS,
    lastResult: "wrong",
  };
  return {
    correct: false,
    exercise: updated,
    feedback: "Not the best move. Retry scheduled in 10 minutes.",
  };
}
