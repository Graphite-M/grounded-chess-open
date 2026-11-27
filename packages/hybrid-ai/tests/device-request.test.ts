import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InferenceSource, type HybridParams } from "firebase/ai";
import {
  buildDeviceInGameFeedbackPrompt,
  buildDeviceInGameFeedbackRequest,
  buildLiveTeachingPrompt,
  buildInGameFeedbackPrompt,
  DEVICE_IN_GAME_FEEDBACK_JSON_SCHEMA,
  DEVICE_IN_GAME_FEEDBACK_MAX_OUTPUT_TOKENS,
  DEVICE_IN_GAME_FEEDBACK_SYSTEM_INSTRUCTION,
  LIVE_TEACHING_DEVICE_INSTRUCTION,
  LIVE_TEACHING_DEVICE_JSON_SCHEMA,
  LIVE_TEACHING_SYSTEM_INSTRUCTION,
  HybridChessCoach,
  IN_GAME_FEEDBACK_SYSTEM_INSTRUCTION,
  MOVE_COACH_JSON_SCHEMA,
  parseCompactCoachOutput,
  setLogSink,
  TelemetryLog,
  verifyInGameFeedbackAnswer,
  type ExplainInGameFeedbackInput,
  type GroundedFact,
} from "../src/index.js";
import { DEEP_MODEL_POLICY, fakeAI, HANGING_ROOK, WEAK_MOVE } from "./fixtures.js";

/**
 * The owner's real game on 26 Nov (Chrome 158, Gemini Nano): 1.Nf3 c5 2.d4 f6
 * 3.g4 d6 4.Bh3 h5. Bh3 was graded a mistake (1.1 pawns), the better move was
 * Nc3 and the engine's best reply to Bh3 was cxd4. The checked facts are the
 * five the engine extraction gives for Nc3 with a hand-set line (the real
 * engine line was not recorded).
 */
function nc3Facts(reply: string, answer: string): GroundedFact[] {
  return [
    { id: "f1", category: "move", statement: "White moves the Knight from b1 to c3 (Nc3).", verifiedBy: "chess.js" },
    { id: "f2", category: "eval", statement: "After Nc3, the position is about equal.", verifiedBy: "stockfish-19" },
    { id: "f3", category: "eval", statement: "Nc3 and e3 are close: less than half a pawn apart.", verifiedBy: "stockfish-19" },
    {
      id: "f4",
      category: "plan",
      statement: "Nc3 adds to White's control of the center (d4, e4, d5 and e5).",
      verifiedBy: "chess.js",
    },
    {
      id: "f5",
      category: "plan",
      statement: `Plan: Nc3; if Black answers ${reply}, then ${answer} (the engine's line, not forced).`,
      verifiedBy: "stockfish-19",
    },
  ];
}

const OWNER_G4: ExplainInGameFeedbackInput = {
  fenBefore: "rnbqkbnr/pp1pp1pp/5p2/2p5/3P4/5N2/PPP1PPPP/RNBQKB1R w KQkq - 0 3",
  playedSan: "g4",
  bestSan: "Nc3",
  replySan: "h5",
  pawnLoss: 1.5,
  classification: "mistake",
  twinName: "Club",
  twinStyleLabel: "Solid Positional",
  facts: nc3Facts("cxd4", "Nxd4"),
  scoreBefore: { type: "cp", value: 30 },
  scoreAfter: { type: "cp", value: -120 },
  bestLineSan: ["Nc3", "cxd4", "Nxd4"],
  replyLineSan: ["h5"],
};

const OWNER_BH3: ExplainInGameFeedbackInput = {
  ...OWNER_G4,
  fenBefore: "rnbqkbnr/pp2p1pp/3p1p2/2p5/3P2P1/5N2/PPP1PP1P/RNBQKB1R w KQkq - 0 4",
  playedSan: "Bh3",
  replySan: "cxd4",
  pawnLoss: 1.1,
  scoreAfter: { type: "cp", value: -80 },
  facts: nc3Facts("e5", "dxe5"),
  bestLineSan: ["Nc3", "e5", "dxe5"],
  replyLineSan: ["cxd4"],
};

const GOOD_MOVE: ExplainInGameFeedbackInput = {
  fenBefore: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
  playedSan: "e4",
  bestSan: "e4",
  replySan: "c5",
  pawnLoss: 0,
  classification: "best",
  twinName: "Club",
  twinStyleLabel: "Solid Positional",
  facts: [
    { id: "g1", category: "move", statement: "White moves the pawn from e2 to e4 (e4).", verifiedBy: "chess.js" },
    { id: "g2", category: "eval", statement: "After e4, the position is about equal.", verifiedBy: "stockfish-19" },
    { id: "g3", category: "eval", statement: "e4 and d4 are close: less than half a pawn apart.", verifiedBy: "stockfish-19" },
  ],
};

/** What the model receives, in characters: system instruction, prompt and schema. */
function deviceSize(input: ExplainInGameFeedbackInput) {
  const request = buildDeviceInGameFeedbackRequest(input);
  const system = request.systemInstruction.length;
  const prompt = request.prompt.length;
  const schema = JSON.stringify(request.responseConstraint).length;
  return { system, prompt, schema, total: system + prompt + schema };
}

function cloudSize(input: ExplainInGameFeedbackInput) {
  const system = IN_GAME_FEEDBACK_SYSTEM_INSTRUCTION.length;
  const prompt = buildInGameFeedbackPrompt(input).length;
  const schema = JSON.stringify(MOVE_COACH_JSON_SCHEMA).length;
  return { system, prompt, schema, total: system + prompt + schema };
}

beforeEach(() => {
  setLogSink(() => undefined);
});

afterEach(() => {
  setLogSink(null);
});

describe("The Gemini Nano Live Coach request is small", () => {
  it("keeps the system instruction, the prompt and the schema under fixed limits on the owner's positions", () => {
    for (const input of [OWNER_G4, OWNER_BH3]) {
      const size = deviceSize(input);
      expect(size.system).toBeLessThanOrEqual(200);
      expect(size.prompt).toBeLessThanOrEqual(500);
      expect(size.schema).toBeLessThanOrEqual(170);
      expect(size.total).toBeLessThanOrEqual(800);
    }
  });

  it("is less than half the size of the request the cloud receives", () => {
    for (const input of [OWNER_G4, OWNER_BH3, HANGING_ROOK, WEAK_MOVE, GOOD_MOVE]) {
      expect(deviceSize(input).total).toBeLessThan(cloudSize(input).total / 2);
    }
  });

  it("stays under the limit for the other checked Live Coach positions too", () => {
    for (const input of [HANGING_ROOK, WEAK_MOVE, GOOD_MOVE]) {
      expect(deviceSize(input).total).toBeLessThanOrEqual(900);
    }
  });

  it("carries only the played move and grade, the key reason, the better move and the opponent's reply", () => {
    const prompt = buildDeviceInGameFeedbackPrompt(OWNER_BH3);
    expect(prompt).toContain("Move played: Bh3 (mistake; about 1.1 pawns worse than Nc3).");
    expect(prompt).toContain("Better move: Nc3.");
    expect(prompt).toContain("Opponent's best reply: cxd4.");
    expect(prompt).toContain("Key reason: The engine prefers Nc3.");
    // The better move must be named, the check that rejected Gemini Nano's answer on 26 Nov.
    expect(prompt).toContain("name the better move Nc3");
    // No position, no engine facts, no opponent profile.
    expect(prompt).not.toContain("rnbqkbnr");
    expect(prompt).not.toContain("[move/chess.js]");
    expect(prompt).not.toContain("stockfish");
    expect(prompt).not.toContain("Solid Positional");
  });

  it("gives a good move the engine's own first two facts only when it is the engine's move", () => {
    const own = buildDeviceInGameFeedbackPrompt(GOOD_MOVE);
    expect(own).toContain("White moves the pawn from e2 to e4 (e4).");
    expect(own).toContain("After e4, the position is about equal.");
    expect(own).not.toContain("close: less than half a pawn");
    const other = buildDeviceInGameFeedbackPrompt({ ...GOOD_MOVE, playedSan: "d4", classification: "good" });
    expect(other).not.toContain("White moves the pawn");
  });
});

describe("The Gemini Nano answer is short", () => {
  it("asks for a headline of at most 8 words and at most 2 short sentences", () => {
    expect(DEVICE_IN_GAME_FEEDBACK_SYSTEM_INSTRUCTION).toContain("headline (at most 8 words)");
    expect(DEVICE_IN_GAME_FEEDBACK_SYSTEM_INSTRUCTION).toContain("explanation (at most 2 short sentences)");
  });

  it("requests a small output budget and a schema with only the two fields the Live Coach shows", () => {
    const request = buildDeviceInGameFeedbackRequest(OWNER_BH3);
    expect(request.maxOutputTokens).toBe(DEVICE_IN_GAME_FEEDBACK_MAX_OUTPUT_TOKENS);
    expect(request.maxOutputTokens).toBeLessThanOrEqual(100);
    expect(Object.keys(DEVICE_IN_GAME_FEEDBACK_JSON_SCHEMA.properties)).toEqual(["headline", "explanation"]);
    expect(DEVICE_IN_GAME_FEEDBACK_JSON_SCHEMA.required).toEqual(["headline", "explanation"]);
  });

  it("reads an answer without a follow-up plan as complete and leaves the plan empty", () => {
    const parsed = parseCompactCoachOutput(
      JSON.stringify({ headline: "Bh3 drops the bishop's tempo", explanation: "The engine prefers Nc3." }),
      { headline: "offline", explanation: "offline", tacticalPlan: "offline plan" },
    );
    expect(parsed.missingFields).toEqual([]);
    expect(parsed.payload.tacticalPlan).toBe("");
  });

  it("still reports a missing headline or explanation as an incomplete answer", () => {
    const parsed = parseCompactCoachOutput(JSON.stringify({ headline: "Bh3" }), {
      headline: "offline",
      explanation: "offline",
      tacticalPlan: "offline plan",
    });
    expect(parsed.missingFields).toEqual(["explanation"]);
  });
});

describe("The answer check is as strict for the short request as for the long one", () => {
  it("rejects the answer that left out the better move Nc3, as on 26 Nov", () => {
    const check = verifyInGameFeedbackAnswer(
      {
        headline: "Bh3 is a weaker developing move",
        explanation: "The bishop on h3 does little here and Black gets time with cxd4.",
        tacticalPlan: "",
      },
      OWNER_BH3,
    );
    expect(check.passed).toBe(false);
    expect(check.missingFacts).toBeDefined();
  });

  it("accepts an answer that names the move played, the key reason and the better move", () => {
    const check = verifyInGameFeedbackAnswer(
      {
        headline: "Bh3 is weaker than Nc3",
        explanation: "The engine prefers Nc3, which develops a piece. After Bh3, Black answers cxd4.",
        tacticalPlan: "",
      },
      OWNER_BH3,
    );
    expect(check.passed).toBe(true);
  });
});

describe("The short request reaches Gemini Nano and only Gemini Nano", () => {
  const SHORT_ANSWER = JSON.stringify({ focus: "engine_choice", approach: "replay" });

  function recordingCoach(source: InferenceSource, reply: string) {
    const seen: Array<{ params: HybridParams; prompt: string }> = [];
    const coach = new HybridChessCoach({
      ai: fakeAI,
      policy: DEEP_MODEL_POLICY,
      telemetry: new TelemetryLog(20),
      isOnline: () => true,
      onDeviceApiAvailable: () => true,
      onDeviceReady: async () => true,
      firstOnDeviceDeadlineMs: 0,
      modelFactory: (ai, params) => ({
        async generateContent(prompt: string) {
          seen.push({ params, prompt });
          return {
            response: {
              text: () => reply,
              inferenceSource: source,
              candidates: [{ finishReason: "STOP" }],
            },
          };
        },
      }),
    });
    return { coach, seen };
  }

  it("sends the short system instruction, prompt and schema to the on-device model", async () => {
    const { coach, seen } = recordingCoach(InferenceSource.ON_DEVICE, SHORT_ANSWER);
    const answer = await coach.explainInGameFeedback(OWNER_BH3);
    expect(answer.inferenceSource).toBe("on_device");
    expect(answer.groundedCheck.passed).toBe(true);
    expect(answer.headline).toBe("Compare the engine's choice");
    expect(answer.explanation).toContain("The engine prefers Nc3 to Bh3.");
    expect(seen).toHaveLength(1);
    expect(seen[0].prompt).toBe(buildLiveTeachingPrompt(OWNER_BH3));
    const device = seen[0].params.onDeviceParams;
    expect(device?.createOptions?.initialPrompts?.[0].content[0].value).toBe(
      LIVE_TEACHING_DEVICE_INSTRUCTION,
    );
    expect(device?.promptOptions?.responseConstraint).toBe(LIVE_TEACHING_DEVICE_JSON_SCHEMA);
    // The cloud half of the hybrid model keeps its own long instruction and schema.
    expect(seen[0].params.inCloudParams?.systemInstruction).toBe(LIVE_TEACHING_SYSTEM_INSTRUCTION);
  });

  it("sends the cloud the long prompt after Gemini Nano's answer is rejected", async () => {
    const prompts: string[] = [];
    const replies = [
      { source: InferenceSource.ON_DEVICE, text: JSON.stringify({ focus: "made_up", approach: "replay" }) },
      {
        source: InferenceSource.IN_CLOUD,
        text: SHORT_ANSWER,
      },
    ];
    const coach = new HybridChessCoach({
      ai: fakeAI,
      policy: DEEP_MODEL_POLICY,
      telemetry: new TelemetryLog(20),
      isOnline: () => true,
      onDeviceApiAvailable: () => true,
      onDeviceReady: async () => true,
      firstOnDeviceDeadlineMs: 0,
      modelFactory: () => ({
        async generateContent(prompt: string) {
          prompts.push(prompt);
          const step = replies[prompts.length - 1];
          return {
            response: {
              text: () => step.text,
              inferenceSource: step.source,
              candidates: [{ finishReason: "STOP" }],
            },
          };
        },
      }),
    });
    const answer = await coach.explainInGameFeedback(OWNER_BH3);
    expect(answer.inferenceSource).toBe("in_cloud");
    expect(answer.fallbackReason).toContain("On-device answer rejected");
    expect(prompts).toEqual([
      buildLiveTeachingPrompt(OWNER_BH3),
      buildLiveTeachingPrompt(OWNER_BH3),
    ]);
  });
});
