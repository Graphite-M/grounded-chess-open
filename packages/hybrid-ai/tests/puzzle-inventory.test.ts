import { describe, expect, it } from "vitest";
import { STARTER_EXERCISES } from "@grounded-chess/chess-core";
import { buildPuzzleHintPrompt, verifyPuzzleHintAnswer } from "../src/grounding.js";
import type { ExplainPuzzleHintInput } from "../src/types.js";

describe("puzzle hints on the actual board", () => {
  const input: ExplainPuzzleHintInput = {
    exercise: STARTER_EXERCISES.find(ex => ex.id === "starter-queen-mate-black")!,
    hintStage: 1,
    deterministicHint: "Look for a Queen move.",
  };
  const check = (explanation: string) => verifyPuzzleHintAnswer({ headline: "Find a check", explanation, tacticalPlan: "" }, input);

  it("rejects the absent rook mentioned in the recorded on-device hint", () => {
    expect(check("How might we utilize the black queen to directly attack the white king, given its current position and the presence of the rook?").passed).toBe(false);
    expect(check("See how the white queen protects the king.").passed).toBe(false);
    expect(check("Which squares can your queen control around the white king?").passed).toBe(true);
    expect(buildPuzzleHintPrompt(input)).toContain("Black queen on e2");
  });

  it("accepts a piece created by the checked promotion", () => {
    const promotion = { ...input, hintStage: 3 as const,
      exercise: { ...input.exercise, fen: "7k/P7/8/8/8/8/8/K7 w - - 0 1", sideToMove: "w" as const,
        solutionUci: "a7a8r", solutionSan: "a8=R+" } };
    expect(verifyPuzzleHintAnswer({headline: "Promote", explanation: "Your new rook controls the rank.", tacticalPlan: ""}, promotion).passed).toBe(true);
  });
});
