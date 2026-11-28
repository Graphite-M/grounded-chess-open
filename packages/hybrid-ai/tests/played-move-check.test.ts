import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InferenceMode, InferenceSource } from "firebase/ai";
import {
  buildDeterministicInGameFeedbackFallback,
  buildInGameFeedbackPrompt,
  calmCoachAnswer,
  describeRejection,
  findKeyReason,
  IN_GAME_FEEDBACK_SYSTEM_INSTRUCTION,
  setLogSink,
  TelemetryLog,
  verifyInGameFeedbackAnswer,
  type CoachStructuredPayload,
  type ExplainInGameFeedbackInput,
} from "../src/index.js";
import { scriptedCoach } from "./fixtures.js";

/** Synthetic examples for ensuring a lesson explains the move that was played. */

/** 1.Nf3, graded Good; the engine's best was e4. */
const NF3_GOOD: ExplainInGameFeedbackInput = {
  fenBefore: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
  playedSan: "Nf3",
  bestSan: "e4",
  replySan: "d5",
  pawnLoss: 0.1,
  classification: "good",
  twinName: "Club",
  twinStyleLabel: "Solid Positional",
  facts: [],
};

/** 1.Nf3 f5 2.Ne5 b5 3.Nxd7?? Bxd7, graded Big mistake, better e4. */
const NXD7_BLUNDER: ExplainInGameFeedbackInput = {
  fenBefore: "rnbqkbnr/p1ppp1pp/8/1p2Np2/8/8/PPPPPPPP/RNBQKB1R w KQkq - 0 3",
  playedSan: "Nxd7",
  bestSan: "e4",
  replySan: "Bxd7",
  pawnLoss: 5.9,
  classification: "blunder",
  twinName: "Club",
  twinStyleLabel: "Solid Positional",
  facts: [],
  scoreBefore: { type: "cp", value: 40 },
  scoreAfter: { type: "cp", value: -550 },
};

/** Synthetic answer that explains only the engine's better move. */
const NANO_NF3_EXPLAINED_E4: CoachStructuredPayload = {
  headline: "Central Control",
  explanation:
    "The move e4 reinforces White's control of the center by occupying a key square. This aims to establish a strong position and influence the flow of the game, creating possibilities for further development.",
  tacticalPlan: "Develop the remaining pieces.",
};

/** Synthetic answer that correctly explains the played move. */
const NANO_NXD7_CORRECT: CoachStructuredPayload = {
  headline: "Knight on d7 is unprotected, losing material",
  explanation:
    "After Nxd7, your knight on d7 becomes unprotected, allowing Black to capture it with Bxd7. This results in a loss of 3 points of material, which significantly weakens your position.",
  tacticalPlan: "Take the move back and try e4.",
};

const NF3_NAMED: CoachStructuredPayload = {
  headline: "Nf3 develops the knight",
  explanation:
    "Nf3 brings the knight into play and eyes the center. The engine preferred e4, but Nf3 is a sound developing move.",
  tacticalPlan: "Develop the other pieces.",
};

beforeEach(() => {
  setLogSink(() => undefined);
});

afterEach(() => {
  setLogSink(null);
});

describe("The answer must be about the move that was played", () => {
  it("rejects a synthetic answer that explains e4 instead of Nf3", () => {
    const check = verifyInGameFeedbackAnswer(calmCoachAnswer(NANO_NF3_EXPLAINED_E4), NF3_GOOD);
    expect(check.passed).toBe(false);
    expect(check.contradictions).toEqual(["explained e4, not the move played (Nf3)"]);
    expect(describeRejection("on_device", "in_game_feedback", check.flaggedMoves, check)).toBe(
      "On-device answer rejected: explained e4, not the move played (Nf3).",
    );
  });

  it("passes a synthetic answer that explains the played Nxd7 move", () => {
    const check = verifyInGameFeedbackAnswer(calmCoachAnswer(NANO_NXD7_CORRECT), NXD7_BLUNDER);
    expect(check).toMatchObject({ passed: true, flaggedMoves: [], contradictions: [] });
  });

  it("accepts the better move named as the better move, alongside the played move", () => {
    expect(verifyInGameFeedbackAnswer(NF3_NAMED, NF3_GOOD).passed).toBe(true);
    const strongerE4: CoachStructuredPayload = {
      headline: "Nf3 is fine",
      explanation: "Nf3 develops a piece. The move e4 would have been stronger.",
      tacticalPlan: "Play e4 next time.",
    };
    expect(verifyInGameFeedbackAnswer(strongerE4, NF3_GOOD).passed).toBe(true);
  });

  it("rejects an answer that never names the played move", () => {
    const check = verifyInGameFeedbackAnswer(
      { headline: "A solid start", explanation: "This develops a piece toward the center.", tacticalPlan: "Go on." },
      NF3_GOOD,
    );
    expect(check.contradictions).toEqual(["did not name the move played (Nf3)"]);
    expect(describeRejection("in_cloud", "in_game_feedback", [], check)).toBe(
      "Cloud answer rejected: did not name the move played (Nf3).",
    );
  });

  it.each(["this move e4", "your move e4", "playing e4", "The move e4"])(
    "rejects an answer that presents %s as the move played",
    (phrase) => {
      const check = verifyInGameFeedbackAnswer(
        {
          headline: "Nf3 and the center",
          explanation: `Nf3 is the move, but ${phrase} takes the center.`,
          tacticalPlan: "Develop.",
        },
        NF3_GOOD,
      );
      expect(check.passed).toBe(false);
      expect(check.contradictions).toEqual(["explained e4, not the move played (Nf3)"]);
    },
  );

  it("lets the answer name the opponent's reply as a played move", () => {
    const check = verifyInGameFeedbackAnswer(
      {
        headline: "Nxd7 loses the knight",
        explanation:
          "After Nxd7, your knight on d7 is unprotected, and Black takes it by playing Bxd7, a loss of 3 points of material.",
        tacticalPlan: "Take the move back and try e4.",
      },
      NXD7_BLUNDER,
    );
    expect(check.passed).toBe(true);
  });

  it("rejects a loss of material that differs from the checked key reason", () => {
    const reason = findKeyReason(NXD7_BLUNDER);
    expect(reason.lossPoints).toBe(2);
    expect(reason.lostPieceValue).toBe(3);
    expect(reason.statement).toContain("your knight for a pawn, a net loss of 2 points of material");
    const check = verifyInGameFeedbackAnswer(
      {
        ...NANO_NXD7_CORRECT,
        explanation: NANO_NXD7_CORRECT.explanation.replace("3 points", "5 points"),
      },
      NXD7_BLUNDER,
    );
    expect(check.passed).toBe(false);
    expect(check.contradictions).toEqual([
      "a loss of 5 points of material (the checked loss is 2)",
    ]);
  });

  it("holds the offline coach's own answer to the same check", () => {
    for (const input of [NF3_GOOD, NXD7_BLUNDER]) {
      const offline = buildDeterministicInGameFeedbackFallback(input);
      expect(verifyInGameFeedbackAnswer(offline, input).passed).toBe(true);
    }
  });

  it("tells the model which move was played, and to name it first", () => {
    const prompt = buildInGameFeedbackPrompt(NF3_GOOD);
    expect(prompt).toContain("The move just played is Nf3. Name Nf3 first");
    expect(prompt).toContain("Explain Nf3, the move played, not the better move.");
    expect(IN_GAME_FEEDBACK_SYSTEM_INSTRUCTION).toContain("name that move first");
  });
});

describe("Live Coach rejects a selection that is unavailable for the position", () => {
  it("is followed by the cloud once, whose grounded choice is shown", async () => {
    const telemetry = new TelemetryLog(10);
    const { coach, calls } = scriptedCoach(
      [
        { reply: JSON.stringify({ focus: "made-up", approach: "replay" }), source: InferenceSource.ON_DEVICE },
        { reply: JSON.stringify({ focus: "engine_choice", approach: "replay" }), source: InferenceSource.IN_CLOUD },
      ],
      telemetry,
    );
    const answer = await coach.explainInGameFeedback(NF3_GOOD);

    expect(calls.map((c) => c.mode)).toEqual([
      InferenceMode.PREFER_ON_DEVICE,
      InferenceMode.ONLY_IN_CLOUD,
    ]);
    expect(answer.inferenceSource).toBe("in_cloud");
    expect(answer.headline).toBe("Compare the engine's choice");
    expect(answer.fallbackReason).toContain(
      "On-device answer rejected: contradicted the checked facts (selected a teaching option not available for this position).",
    );
  });

  it("falls to the offline coach when the cloud selects an unavailable option too", async () => {
    const wrong = JSON.stringify({ focus: "made-up", approach: "replay" });
    const { coach } = scriptedCoach(
      [
        { reply: wrong, source: InferenceSource.ON_DEVICE },
        { reply: wrong, source: InferenceSource.IN_CLOUD },
      ],
      new TelemetryLog(10),
    );
    const answer = await coach.explainInGameFeedback(NF3_GOOD);
    expect(answer.inferenceSource).toBe("deterministic_fallback");
    expect(answer.headline).toBe("Understand the key reason");
    expect(answer.explanation).toContain("Nf3");
    expect(answer.fallbackReason).toContain("Cloud answer rejected: contradicted the checked facts (selected a teaching option not available for this position).");
  });
});
