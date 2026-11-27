import { describe, expect, it } from "vitest";
import {
  R9_THINK_TIME_MS,
  selectR9MoveForDifficulty,
} from "./r9-difficulty";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

const candidates = ["e2e4", "d2d4", "g1f3", "c2c4"].map((uci, index) => ({
  uci,
  depth: index + 1,
  score: { type: "cp" as const, value: index * 5 },
  pv: [uci],
}));

describe("selectR9MoveForDifficulty", () => {
  it("keeps the same R9 clock for every level", () => {
    expect(R9_THINK_TIME_MS).toBe(100);
  });

  it("spreads the four settings across legal R9 candidates", () => {
    const selected = (['beginner', 'casual', 'club', 'strong'] as const).map((difficulty) =>
      selectR9MoveForDifficulty({ fen: START, candidates, bestmove: "c2c4", difficulty }),
    );
    expect(selected).toEqual(["e2e4", "d2d4", "g1f3", "c2c4"]);
  });

  it("uses only the candidates available and returns the final move for strong", () => {
    const limited = candidates.slice(-2);
    expect(
      selectR9MoveForDifficulty({ fen: START, candidates: limited, bestmove: "c2c4", difficulty: "beginner" }),
    ).toBe("g1f3");
    expect(
      selectR9MoveForDifficulty({ fen: START, candidates: limited, bestmove: "c2c4", difficulty: "strong" }),
    ).toBe("c2c4");
  });

  it("discards illegal search roots and keeps the legal final R9 move", () => {
    expect(
      selectR9MoveForDifficulty({
        fen: START,
        candidates: [{ ...candidates[0], uci: "e2e5" }],
        bestmove: "d2d4",
        difficulty: "beginner",
      }),
    ).toBe("d2d4");
  });

  it("fails closed when the engine move is illegal", () => {
    expect(() =>
      selectR9MoveForDifficulty({ fen: START, candidates, bestmove: "e2e5", difficulty: "strong" }),
    ).toThrow("R9 did not return a legal move");
  });
});
