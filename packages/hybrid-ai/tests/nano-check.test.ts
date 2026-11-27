import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InferenceMode, InferenceSource, type HybridParams } from "firebase/ai";
import {
  buildDeterministicInGameFeedbackFallback,
  calmCoachAnswer,
  classifyNanoAnswer,
  createNanoCheckSession,
  defaultLiveTeachingSelection,
  findKeyReason,
  inGameKeyReason,
  NANO_CHECK_CASES,
  runNanoCheck,
  safeConsequences,
  setLogSink,
  verifyInGameFeedbackAnswer,
  type CoachResponse,
  type NanoCheckCase,
} from "../src/index.js";
import { DEEP_MODEL_POLICY, fakeAI } from "./fixtures.js";

beforeEach(() => {
  setLogSink(() => undefined);
});

afterEach(() => {
  setLogSink(null);
});

describe("The Gemini Nano check positions", () => {
  it("are 24 legal Live Coach positions with distinct ids", () => {
    expect(NANO_CHECK_CASES).toHaveLength(24);
    expect(new Set(NANO_CHECK_CASES.map((c) => c.id)).size).toBe(24);
    for (const { id, input } of NANO_CHECK_CASES) {
      expect(safeConsequences(input.fenBefore, input.playedSan), `${id} played`).not.toBeNull();
      expect(safeConsequences(input.fenBefore, input.bestSan), `${id} better`).not.toBeNull();
      const played = safeConsequences(input.fenBefore, input.playedSan);
      if (input.replySan && played) {
        expect(safeConsequences(played.fenAfter, input.replySan), `${id} reply`).not.toBeNull();
      }
    }
  });

  it("cover every kind of key reason and the moves that need none", () => {
    const kinds = new Set(
      NANO_CHECK_CASES.map(({ input }) => findKeyReason({ ...input, scoreBefore: input.scoreBefore, scoreAfter: input.scoreAfter }).kind),
    );
    for (const kind of [
      "loses_piece",
      "loses_pawn",
      "allows_double_attack",
      "allows_mate",
      "misses_mate",
      "misses_piece",
      "engine_preference",
    ]) {
      expect(kinds, kind).toContain(kind);
    }
    const categories = new Set(NANO_CHECK_CASES.map((c) => c.category));
    expect(categories).toEqual(
      new Set([
        "hanging piece",
        "hanging pawn",
        "double attack",
        "mate allowed",
        "mate missed",
        "piece missed",
        "engine preference",
        "best move",
        "good move",
        "mate unstoppable",
      ]),
    );
    const noReason = NANO_CHECK_CASES.filter(({ input }) => inGameKeyReason(input) === null);
    expect(noReason.map((c) => c.category).every((c) => c === "best move" || c === "good move")).toBe(true);
    expect(noReason.length).toBeGreaterThanOrEqual(4);
  });

  it("each have an offline answer that passes their own check", () => {
    for (const { id, input } of NANO_CHECK_CASES) {
      const offline = calmCoachAnswer(buildDeterministicInGameFeedbackFallback(input));
      expect(verifyInGameFeedbackAnswer(offline, input).passed, id).toBe(true);
    }
  });
});

type Step = "good" | "vague" | "hang" | "cloud-good";

/** A stub model that answers the n-th request as scripted; `good` is the offline coach's own text. */
function scriptedSession(
  mode: "only_on_device" | "auto",
  cases: readonly NanoCheckCase[],
  steps: Step[],
  seen: HybridParams[] = [],
) {
  let call = 0;
  return createNanoCheckSession({
    ai: fakeAI,
    policy: DEEP_MODEL_POLICY,
    mode,
    isOnline: () => true,
    onDeviceApiAvailable: () => true,
    onDeviceReady: async () => true,
    wait: async () => undefined,
    callDeadlinesMs: { in_game_feedback: 60 },
    firstOnDeviceDeadlineMs: 60,
    modelFactory: (ai, params) => {
      seen.push(params);
      const step = steps[call] ?? "good";
      const testCase = cases[Math.min(call, cases.length - 1)];
      call++;
      return {
        async generateContent() {
          if (step === "hang") return new Promise<never>(() => undefined);
          const text =
            step === "vague"
              ? JSON.stringify({ focus: "made-up", approach: "replay" })
              : JSON.stringify(defaultLiveTeachingSelection(testCase.input));
          const source =
            step === "cloud-good" ? InferenceSource.IN_CLOUD : InferenceSource.ON_DEVICE;
          return {
            response: { text: () => text, inferenceSource: source, candidates: [{ finishReason: "STOP" }] },
          };
        },
      };
    },
  });
}

describe("The Gemini Nano check runner", () => {
  const cases = NANO_CHECK_CASES.slice(0, 4);

  it("records accepted, rejected and timed-out answers one after another with their latency and text", async () => {
    const only = scriptedSession("only_on_device", cases, ["good", "vague", "hang", "good"]);
    let clock = 0;
    const seen: string[] = [];
    const report = await runNanoCheck({
      sessions: { only_on_device: only.session, auto: null },
      cases,
      now: () => (clock += 7),
      userAgent: "SyntheticBrowser/1.0",
      onRecord: (record) => seen.push(`${record.caseId}:${record.outcome}`),
    });

    expect(seen).toEqual([
      `${cases[0].id}:accepted`,
      `${cases[1].id}:rejected`,
      `${cases[2].id}:timeout`,
      `${cases[3].id}:accepted`,
    ]);
    const [accepted, rejected, timeout] = report.records;
    expect(accepted.reason).toBeNull();
    expect(accepted.modelText).toContain("focus");
    expect(accepted.teachingDecision).toMatchObject({
      focusChanged: false,
      approachChanged: false,
      deterministicDefault: { focus: "key_reason", approach: "replay" },
    });
    expect(accepted.engineKeyReason).toContain("rook on e1");
    expect(rejected.reason).toContain("On-device answer rejected");
    expect(rejected.modelText).toContain("made-up");
    expect(rejected.shownAnswer.source).toBe("deterministic_fallback");
    expect(timeout.reason).toContain("did not answer within");
    expect(timeout.modelText).toBeNull();
    expect(report.records.every((r) => r.latencyMs > 0)).toBe(true);
    expect(report.summary).toMatchObject({ total: 4, accepted: 2, rejected: 1, timeout: 1, unavailable: 0, error: 0 });
    expect(report.summary.medianLatencyMs).not.toBeNull();
    expect(report.summary.maxLatencyMs).toBeGreaterThanOrEqual(report.summary.medianLatencyMs ?? 0);
    expect(report.userAgent).toBe("SyntheticBrowser/1.0");
    expect(JSON.parse(JSON.stringify(report)) as object).toBeTruthy();
  });

  it("asks only on the device, never the cloud, in the on-device-only run", async () => {
    const seen: HybridParams[] = [];
    const only = scriptedSession("only_on_device", cases, ["vague", "vague", "vague", "vague"], seen);
    await runNanoCheck({ sessions: { only_on_device: only.session, auto: null }, cases });
    expect(seen).toHaveLength(4);
    expect(seen.map((params) => params.mode)).toEqual([
      InferenceMode.ONLY_ON_DEVICE,
      InferenceMode.ONLY_ON_DEVICE,
      InferenceMode.ONLY_ON_DEVICE,
      InferenceMode.ONLY_ON_DEVICE,
    ]);
  });

  it("runs the first rejected position again in auto mode and records a natural fall-through to the cloud", async () => {
    const only = scriptedSession("only_on_device", cases, ["good", "vague", "good", "good"]);
    // Auto: Gemini Nano answers vaguely again, the cloud then answers with a checked answer.
    const auto = scriptedSession("auto", [cases[1]], ["vague", "cloud-good"]);
    const report = await runNanoCheck({
      sessions: { only_on_device: only.session, auto: auto.session },
      cases,
    });
    expect(report.auto.caseId).toBe(cases[1].id);
    expect(report.auto.fellThroughToCloud).toBe(true);
    expect(report.auto.attempts).toHaveLength(1);
    expect(report.auto.attempts[0]).toMatchObject({ mode: "auto", outcome: "cloud_after_rejection" });
    expect(report.auto.attempts[0].shownAnswer.source).toBe("in_cloud");
    expect(report.auto.note).toContain("cloud answered after it");
  });

  it("does not invent a rejection: when Gemini Nano answers correctly, the auto run says nothing fell through", async () => {
    const only = scriptedSession("only_on_device", cases, ["good", "good", "good", "good"]);
    const auto = scriptedSession("auto", cases, []);
    const report = await runNanoCheck({ sessions: { only_on_device: only.session, auto: auto.session }, cases });
    expect(report.auto).toMatchObject({ caseId: null, attempts: [], fellThroughToCloud: false });
    expect(report.auto.note).toContain("nothing to fall through");
  });

  it("tries the rejected position again a few times and reports when Gemini Nano did not fail again", async () => {
    const only = scriptedSession("only_on_device", cases, ["good", "vague", "good", "good"]);
    const auto = scriptedSession("auto", [cases[1]], ["good", "good", "good"]);
    const report = await runNanoCheck({
      sessions: { only_on_device: only.session, auto: auto.session },
      cases,
      autoAttempts: 3,
    });
    expect(report.auto.attempts.map((a) => a.outcome)).toEqual(["accepted", "accepted", "accepted"]);
    expect(report.auto.fellThroughToCloud).toBe(false);
    expect(report.auto.note).toContain("no fall-through happened");
  });

  it("is never counted in the app: it keeps no saved answers and its coach has its own telemetry", async () => {
    const only = scriptedSession("only_on_device", cases, ["good"]);
    await runNanoCheck({ sessions: { only_on_device: only.session, auto: null }, cases: cases.slice(0, 1) });
    expect(only.coach.getTelemetrySummary().totalCalls).toBe(1);
    await only.coach.flushSavedAnswers();
  });

  it("stops when asked", async () => {
    const only = scriptedSession("only_on_device", cases, []);
    const controller = new AbortController();
    const report = await runNanoCheck({
      sessions: { only_on_device: only.session, auto: null },
      cases,
      signal: controller.signal,
      onRecord: () => controller.abort(),
    });
    expect(report.records).toHaveLength(1);
  });
});

describe("Classifying an answer", () => {
  const base: CoachResponse = {
    headline: "h",
    explanation: "e",
    tacticalPlan: "",
    inferenceSource: "deterministic_fallback",
    modelId: null,
    modelLabel: "Offline coach (no AI)",
    savedAnswer: null,
    requestedMode: "only_on_device",
    latencyMs: 5,
    offlineCapable: true,
    remoteConfigPolicy: "defaults",
    groundedCheck: { passed: true, flaggedMoves: [] },
  };

  it("tells an unavailable model from a timeout and from another failure", () => {
    expect(classifyNanoAnswer({ ...base, fallbackReason: "Gemini Nano is not ready on this device." }, "only_on_device", false)).toBe("unavailable");
    expect(
      classifyNanoAnswer(
        { ...base, fallbackReason: "Gemini Nano could not answer (AI: Local LanguageModel API not available in this environment)." },
        "only_on_device",
        false,
      ),
    ).toBe("unavailable");
    expect(classifyNanoAnswer({ ...base, fallbackReason: "Gemini Nano did not answer within 20 s." }, "only_on_device", false)).toBe("timeout");
    expect(classifyNanoAnswer({ ...base, fallbackReason: "Gemini Nano could not answer (boom)." }, "only_on_device", false)).toBe("error");
    expect(classifyNanoAnswer({ ...base, inferenceSource: "in_cloud" }, "auto", false)).toBe("cloud_answered");
    expect(classifyNanoAnswer({ ...base, inferenceSource: "in_cloud" }, "auto", true)).toBe("cloud_after_rejection");
  });
});
