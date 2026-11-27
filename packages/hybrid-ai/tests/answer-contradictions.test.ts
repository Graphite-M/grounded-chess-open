import { describe, expect, it } from "vitest";
import {
  findContradictions,
  findKeyReasonContradictions,
  findKeyReason,
  verifyInGameFeedbackAnswer,
  type CoachStructuredPayload,
} from "../src/index.js";
import { describeMoveConsequences } from "@grounded-chess/chess-core";
import { GROUNDED_ROOK_ANSWER, HANGING_ROOK, WEAK_MOVE } from "./fixtures.js";

function answer(explanation: string, headline = "Bh6 loses the rook on h1"): CoachStructuredPayload {
  return { headline, explanation, tacticalPlan: "Take the move back and try Rg1." };
}

function check(explanation: string, headline?: string) {
  return verifyInGameFeedbackAnswer(answer(explanation, headline), HANGING_ROOK);
}

describe("An answer must not contradict the key reason", () => {
  it("keeps the grounded answer passing", () => {
    expect(verifyInGameFeedbackAnswer({ ...GROUNDED_ROOK_ANSWER }, HANGING_ROOK).passed).toBe(true);
  });

  it("keeps true answers that mention the rook and the capture in other words passing", () => {
    for (const text of [
      "After Bh6 your rook on h1 has no defender, so Black's bishop on g2 takes it with Bxh1. Rg1 was the better move.",
      "Bh6 is not a good move because Black takes the rook on h1 with Bxh1. Rg1 was the better move.",
      "Bh6 leaves your rook on h1 unprotected, and Black's bishop on g2 wins it with Bxh1. Rg1 moves the rook out of the attack.",
      "After Bh6 Black plays Bxh1 and wins your rook on h1. Rg1 keeps the rook safe and was the better move.",
    ]) {
      expect(check(text), text).toMatchObject({ passed: true, contradictions: [] });
    }
  });

  it("rejects an answer that calls the lost rook safe and says the capture cannot happen", () => {
    const result = check("After Bh6, your rook on h1 is safe: Black cannot capture it with Bxh1. Rg1 was the better move.");
    expect(result.passed).toBe(false);
    expect(result.contradictions).toEqual(
      expect.arrayContaining([
        "calls the rook on h1 safe, but it is lost",
        "says Bxh1 cannot happen, but it can",
      ]),
    );
  });

  it("rejects an answer that says the rook is protected by a bishop that does not protect it", () => {
    const result = check("After Bh6, your rook on h1 is protected by your bishop on h6. Rg1 was the better move.");
    expect(result.passed).toBe(false);
    expect(result.contradictions).toEqual(
      expect.arrayContaining([
        "calls the rook on h1 safe, but it is lost",
        "bishop on h6 protecting h1",
      ]),
    );
  });

  it("rejects other ways of denying the loss", () => {
    for (const text of [
      "After Bh6 your rook on h1 is not in danger. Rg1 was the better move.",
      "After Bh6 the rook on h1 is well defended, so nothing is lost. Rg1 was the better move.",
      "After Bh6 Black can't play Bxh1 because the rook is covered. Rg1 was the better move.",
      "After Bh6 your rook on h1 stays safe. Rg1 was the better move.",
      "Bxh1 is not possible after Bh6, so your rook on h1 is fine. Rg1 was the better move.",
      "The rook on h1 is not lost after Bh6. Rg1 was the better move.",
    ]) {
      const result = check(text);
      expect(result.passed, text).toBe(false);
      expect(result.contradictions?.length, text).toBeGreaterThan(0);
    }
  });

  it("rejects a defender that stands on another square or belongs to the other side", () => {
    const real = findContradictions(
      "Your rook on h1 is defended by your queen on d2.",
      { fens: [HANGING_ROOK.fenBefore], player: "w", mateInFacts: false, weakMove: null },
    );
    expect(real).toEqual(["queen on d2 protecting h1"]);
    const reversed = findContradictions(
      "Black's rook on h1 is protected by Black's bishop on g2.",
      { fens: [HANGING_ROOK.fenBefore], player: "w", mateInFacts: false, weakMove: null },
    );
    expect(reversed).toEqual(expect.arrayContaining(["black's rook on h1"]));
  });

  it("accepts a defender claim that is true in a checked position and rejects one that is not", () => {
    const fen = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3";
    const context = { fens: [fen], player: "w" as const, mateInFacts: false, weakMove: null };
    expect(findContradictions("Your pawn on h2 is protected by your knight on f3.", context)).toEqual([]);
    expect(findContradictions("Your knight on f3 protects your pawn on h2.", context)).toEqual([]);
    expect(findContradictions("Black's pawn on e5 is defended by Black's knight on c6.", context)).toEqual([]);
    expect(findContradictions("Your pawn on e4 is protected by your knight on f3.", context)).toEqual([
      "knight on f3 protecting e4",
    ]);
    // The white knight attacks the black pawn; it does not defend it.
    expect(findContradictions("Black's pawn on e5 is defended by your knight on f3.", context)).toEqual([
      "knight on f3 protecting e5",
    ]);
    expect(findContradictions("Black's pawn on e5 is defended by their bishop on c8.", context)).toEqual([
      "bishop on c8 protecting e5",
    ]);
  });

  it("rejects reversed ownership of the lost piece and its captor", () => {
    const result = check("After Bh6, Black's rook on h1 is lost to your bishop on g2 with Bxh1. Rg1 was the better move.");
    expect(result.passed).toBe(false);
    expect(result.contradictions).toEqual(expect.arrayContaining(["black's rook on h1", "your bishop on g2"]));
  });

  it("rejects a denied mate after a move that allows it", () => {
    const result = verifyInGameFeedbackAnswer(
      { headline: "g4 is safe", explanation: "After g4 Black cannot mate with Qh4#. Nc3 was better.", tacticalPlan: "Try Nc3." },
      WEAK_MOVE,
    );
    expect(result.passed).toBe(false);
    expect(result.contradictions).toEqual(expect.arrayContaining(["says the checkmate cannot happen, but the engine found it"]));
  });

  it("leaves a sentence about the better move alone", () => {
    const reason = findKeyReason({
      fenBefore: HANGING_ROOK.fenBefore,
      playedSan: "Bh6",
      bestSan: "Rg1",
      replySan: "Bxh1",
    });
    expect(findKeyReasonContradictions("With Rg1 your rook is safe and Black cannot play Bxh1.", reason)).toEqual([]);
    expect(findKeyReasonContradictions("After Rg1 the rook on h1 is gone from the attack.", reason)).toEqual([]);
  });

  it("does not misread the move facts the tests rely on", () => {
    expect(describeMoveConsequences(HANGING_ROOK.fenBefore, "Bh6").san).toBe("Bh6");
  });
});
