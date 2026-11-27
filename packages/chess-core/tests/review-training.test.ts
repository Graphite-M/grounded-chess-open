import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import {
  SAMPLE_GAMES,
  calculateAccuracy,
  classifyMove,
  isMateUnstoppable,
  hasDefenceToImmediateMate,
  reviewGame,
} from "../src/review.js";
import {
  RETRY_DELAY_MS,
  SPACED_REPETITION_DAYS,
  STARTER_EXERCISES,
  extractExercisesFromReview,
  getProgressiveHint,
  gradeExerciseAttempt,
} from "../src/training.js";
import type { AnalysisResult } from "../src/types.js";
import type { AnalyzeOptions } from "../src/uci-engine.js";

describe("game review and training", () => {
  it("checks a reported mate in one against legal defences before grading", () => {
    const previous = "3r2k1/5ppp/8/8/3q4/8/P2N1PPP/2B1KB2 w - - 0 13";
    const trapped = "8/8/8/8/8/6k1/P3q3/7K w - - 0 1";
    const score = { type: "mate" as const, value: -1 };
    expect(hasDefenceToImmediateMate(previous)).toBe(true);
    expect(isMateUnstoppable(score, score, "w", previous)).toBe(false);
    expect(classifyMove(score, score, "w", true, previous).classification).toBe("blunder");
    expect(hasDefenceToImmediateMate(trapped)).toBe(false);
    expect(isMateUnstoppable(score, score, "w", trapped)).toBe(true);
    expect(hasDefenceToImmediateMate("invalid")).toBeUndefined();
    expect(isMateUnstoppable(score, score, "w", "invalid")).toBe(false);
  });
  it("classifies moves accurately by centipawn loss and mate swings", () => {
    expect(
      classifyMove(
        { type: "cp", value: 100 },
        { type: "cp", value: 100 },
        "w",
        true,
      ),
    ).toMatchObject({ classification: "best", cpLoss: 0 });

    expect(
      classifyMove({ type: "cp", value: 100 }, { type: "cp", value: 70 }, "w"),
    ).toMatchObject({ classification: "good", cpLoss: 30 });

    expect(
      classifyMove({ type: "cp", value: 100 }, { type: "cp", value: 40 }, "w"),
    ).toMatchObject({ classification: "inaccuracy", cpLoss: 60 });

    expect(
      classifyMove({ type: "cp", value: 100 }, { type: "cp", value: -30 }, "w"),
    ).toMatchObject({ classification: "mistake", cpLoss: 130 });

    expect(
      classifyMove({ type: "cp", value: 100 }, { type: "cp", value: -150 }, "w"),
    ).toMatchObject({ classification: "blunder", cpLoss: 250 });

    // Black perspective: White score jumping from -100 to +150 is a 250cp blunder by Black
    expect(
      classifyMove({ type: "cp", value: -100 }, { type: "cp", value: 150 }, "b"),
    ).toMatchObject({ classification: "blunder", cpLoss: 250 });

    // Losing forced mate is a blunder
    expect(
      classifyMove({ type: "mate", value: 2 }, { type: "cp", value: 150 }, "w"),
    ).toMatchObject({
      classification: "blunder",
      mateChange: { lostMate: true, allowedMate: false },
    });

    // Allowing forced mate is a blunder
    expect(
      classifyMove({ type: "cp", value: 0 }, { type: "mate", value: -3 }, "w"),
    ).toMatchObject({
      classification: "blunder",
      mateChange: { lostMate: false, allowedMate: true },
    });

    expect(calculateAccuracy([0, 0, 0])).toBe(100);
    expect(calculateAccuracy([250, 300])).toBeLessThan(calculateAccuracy([20, 30]));
  });

  it("says the mate could not be stopped instead of grading the move Good or Best", () => {
    // White was already being mated (best defence: mate in 2) and still is after the move.
    expect(
      classifyMove({ type: "mate", value: -2 }, { type: "mate", value: -1 }, "w"),
    ).toMatchObject({ classification: "good", cpLoss: 0, mateUnstoppable: true });
    // The engine's own move in a lost position: still nothing stops the mate.
    expect(
      classifyMove({ type: "mate", value: -2 }, { type: "mate", value: -2 }, "w", true),
    ).toMatchObject({ classification: "best", mateUnstoppable: true });
    // Black's view: White mates in 3 before and in 1 after Black's move.
    expect(
      classifyMove({ type: "mate", value: 3 }, { type: "mate", value: 1 }, "b"),
    ).toMatchObject({ mateUnstoppable: true });
    // Allowing a mate that could have been avoided stays a big mistake.
    expect(
      classifyMove({ type: "cp", value: -200 }, { type: "mate", value: -1 }, "w"),
    ).toMatchObject({ classification: "blunder", mateUnstoppable: false });
    // Still mating the opponent is not "mate can't be stopped".
    expect(
      classifyMove({ type: "mate", value: 2 }, { type: "mate", value: 3 }, "w"),
    ).toMatchObject({ classification: "good", mateUnstoppable: false });
    expect(isMateUnstoppable({ type: "mate", value: -4 }, { type: "mate", value: -1 }, "w")).toBe(true);
    expect(isMateUnstoppable({ type: "cp", value: -900 }, { type: "mate", value: -1 }, "w")).toBe(false);
  });

  it("verifies all SAMPLE_GAMES parse cleanly with chess.js", () => {
    expect(SAMPLE_GAMES).toHaveLength(3);
    for (const sample of SAMPLE_GAMES) {
      const board = new Chess();
      expect(() => board.loadPgn(sample.pgn)).not.toThrow();
      expect(board.history().length).toBeGreaterThanOrEqual(10);
    }
  });

  it("reviews a PGN with a deterministic mock engine and extracts mistake drills", async () => {
    const pgn = "1. e4 e5 2. Nf3 Nc6 3. Bc4 h6 4. d4";
    // Make ply 6 (3...h6) look like a 220cp blunder by Black compared to Nf6 (g8f6)
    const mockEngine = {
      async analyze(options: AnalyzeOptions): Promise<AnalysisResult> {
        const board = new Chess(options.fen);
        const legal = board.moves({ verbose: true });
        const forcedUci = options.searchMoves?.[0];
        const chosen = forcedUci
          ? legal.find((m) => m.from + m.to + (m.promotion ?? "") === forcedUci)!
          : legal.find((m) => m.from + m.to === "g8f6") ?? legal[0];

        const uci = chosen.from + chosen.to + (chosen.promotion ?? "");
        const score =
          forcedUci === "h7h6"
            ? { type: "cp" as const, value: 240 }
            : { type: "cp" as const, value: 20 };

        const candidate = {
          multipv: 1,
          uci,
          san: chosen.san,
          from: chosen.from,
          to: chosen.to,
          pvUci: [uci],
          pvSan: [chosen.san],
          score,
          depth: 12,
        };
        return {
          fen: board.fen(),
          positionHash: "abc1234567890def",
          bestMove: candidate,
          candidates: [candidate],
          depth: 12,
          elapsedMs: 10,
          stable: true,
          passes: 1,
        };
      },
    };

    const progressUpdates: number[] = [];
    const report = await reviewGame(mockEngine, pgn, {
      title: "Test Italian Game",
      onProgress: (p) => progressUpdates.push(p.current),
    });

    expect(report.title).toBe("Test Italian Game");
    expect(report.totalPlies).toBe(7);
    expect(progressUpdates).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(report.counts.blunder).toBe(1);
    expect(report.criticalMoments).toHaveLength(1);
    expect(report.criticalMoments[0].san).toBe("h6");
    expect(report.criticalMoments[0].bestSan).toBe("Nf6");
    expect(report.criticalMoments[0].cpLoss).toBe(220);

    const drills = extractExercisesFromReview(report, { nowMs: 1_000_000 });
    expect(drills).toHaveLength(1);
    expect(drills[0]).toMatchObject({
      source: "game_mistake",
      gameTitle: "Test Italian Game",
      solutionUci: "g8f6",
      solutionSan: "Nf6",
      evalGainCp: 220,
    });
  });

  it("verifies all 6 STARTER_EXERCISES, progressive hints, and spaced repetition", () => {
    expect(STARTER_EXERCISES).toHaveLength(6);
    for (const ex of STARTER_EXERCISES) {
      const board = new Chess(ex.fen);
      expect(board.turn()).toBe(ex.sideToMove);
      const applied = board.move({
        from: ex.solutionUci.slice(0, 2),
        to: ex.solutionUci.slice(2, 4),
      });
      expect(applied.san).toBe(ex.solutionSan);
    }

    const backRank = STARTER_EXERCISES[0];
    const hint1 = getProgressiveHint(backRank, 1);
    const hint2 = getProgressiveHint(backRank, 2);
    const hint3 = getProgressiveHint(backRank, 3);
    expect(hint1.piece).toBe("Rook");
    expect(hint1.text).toContain("Back-Rank Mate");
    expect(hint2.fromSquare).toBe("e1");
    expect(hint3.moveSan).toBe("Re8#");

    const now = 1_700_000_000_000;
    // Wrong attempt -> 10 minute retry
    const miss = gradeExerciseAttempt(backRank, "e1e2", now);
    expect(miss.correct).toBe(false);
    expect(miss.exercise.dueAt).toBe(now + RETRY_DELAY_MS);
    expect(miss.exercise.intervalIndex).toBe(0);
    expect(miss.exercise.attempts).toBe(1);

    // First correct solve -> 1 day interval
    const firstSolve = gradeExerciseAttempt(miss.exercise, "e1e8", now);
    expect(firstSolve.correct).toBe(true);
    expect(firstSolve.exercise.intervalIndex).toBe(0);
    expect(firstSolve.exercise.dueAt).toBe(
      now + SPACED_REPETITION_DAYS[0] * 86_400_000,
    );

    // Consecutive correct solve -> advances to 3 days
    const secondSolve = gradeExerciseAttempt(firstSolve.exercise, "e1e8", now);
    expect(secondSolve.correct).toBe(true);
    expect(secondSolve.exercise.intervalIndex).toBe(1);
    expect(secondSolve.exercise.dueAt).toBe(
      now + SPACED_REPETITION_DAYS[1] * 86_400_000,
    );
  });
});
