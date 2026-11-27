import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AIError,
  AIErrorCode,
  InferenceMode,
  InferenceSource,
  type HybridParams,
  type SingleRequestOptions,
} from "firebase/ai";
import {
  busyRetryDelayMs,
  DEFAULT_RUNTIME_POLICY,
  foldRepeatedNotes,
  HybridChessCoach,
  minimumRetrySliceMs,
  pickExtraCloudModel,
  setLogSink,
  TelemetryLog,
  type CloudBlock,
  type RuntimePolicy,
} from "../src/index.js";
import {
  DEEP_MODEL_POLICY,
  fakeAI,
  fetchError,
  GOOD_LIVE_TEACHING_SELECTION,
  GOOD_REVIEW_ANSWER,
  ratedClubTwin,
  SAMPLE_SCOUTING_ANSWER,
  REVIEW,
  scriptedCoach,
  WEAK_MOVE,
} from "./fixtures.js";

/** Production Remote Config on 25.11.2026: both keys route to gemini-3.5-flash-lite. */
const SAME_MODEL_POLICY: RuntimePolicy = { ...DEFAULT_RUNTIME_POLICY };

const busy500 = () => fetchError(500, "This model is currently experiencing high demand.");
const busy503 = () => fetchError(503, "The service is currently unavailable.");

function modelsAsked(calls: HybridParams[]): Array<string | undefined> {
  return calls.map((c) => c.inCloudParams?.model);
}

beforeEach(() => {
  setLogSink(() => undefined);
});

afterEach(() => {
  setLogSink(null);
});

describe("Backoff for a busy cloud model", () => {
  it("waits about 1.5 s, then about 4 s, each spread by up to 20 %", () => {
    expect(busyRetryDelayMs(0, 0, () => 0.5)).toBe(1500);
    expect(busyRetryDelayMs(1, 0, () => 0.5)).toBe(4000);
    expect(busyRetryDelayMs(0, 0, () => 0)).toBe(1200);
    expect(busyRetryDelayMs(0, 0, () => 1)).toBe(1800);
    expect(busyRetryDelayMs(1, 0, () => 0)).toBe(3200);
    expect(busyRetryDelayMs(1, 0, () => 1)).toBe(4800);
    // Two retries at most.
    expect(busyRetryDelayMs(2, 0, () => 0.5)).toBeNull();
  });

  it("never waits less than the server's RetryInfo delay", () => {
    expect(busyRetryDelayMs(0, 2500, () => 0.5)).toBe(2500);
    expect(busyRetryDelayMs(1, 2500, () => 0.5)).toBe(4000);
  });

  it("keeps a quarter of the step's deadline for a retried call", () => {
    expect(minimumRetrySliceMs(20_000)).toBe(5000);
    expect(minimumRetrySliceMs(45_000)).toBe(11_250);
    expect(minimumRetrySliceMs(25_000)).toBe(6_250);
  });

  it("folds a reason repeated by retries into one sentence", () => {
    expect(
      foldRepeatedNotes([
        "gemini-3.5-flash-lite is overloaded right now (500).",
        "gemini-3.5-flash-lite is overloaded right now (500).",
        "gemini-3.5-flash-lite is overloaded right now (503).",
        "gemini-3.8-flash took too long to answer.",
        "gemini-3.8-flash took too long to answer.",
      ]),
    ).toEqual([
      "gemini-3.5-flash-lite is overloaded right now (500, 2 tries).",
      "gemini-3.5-flash-lite is overloaded right now (503).",
      "gemini-3.8-flash took too long to answer (2 tries).",
    ]);
  });
});

describe("A busy routed model is asked again before the offline coach answers", () => {
  it("shows the answer when the same model answers on its third try (500, 500, 200)", async () => {
    const { coach, calls, waits, telemetry } = scriptedCoach(
      [{ error: busy500() }, { error: busy500() }, { reply: GOOD_LIVE_TEACHING_SELECTION }],
      new TelemetryLog(20),
      { policy: SAME_MODEL_POLICY },
    );
    const answer = await coach.explainInGameFeedback(WEAK_MOVE);

    expect(calls.map((c) => [c.mode, c.inCloudParams?.model])).toEqual([
      [InferenceMode.PREFER_ON_DEVICE, "gemini-3.5-flash-lite"],
      [InferenceMode.ONLY_IN_CLOUD, "gemini-3.5-flash-lite"],
      [InferenceMode.ONLY_IN_CLOUD, "gemini-3.5-flash-lite"],
    ]);
    expect(waits).toEqual([1500, 4000]);
    expect(answer.inferenceSource).toBe("in_cloud");
    expect(answer.modelId).toBe("gemini-3.5-flash-lite");
    expect(answer.headline).toBe("Compare the engine's choice");
    expect(answer.fallbackReason).toBe(
      "gemini-3.5-flash-lite is overloaded right now (500, 2 tries). gemini-3.5-flash-lite answered on try 3.",
    );
    expect(telemetry.list()).toHaveLength(1);
    expect(telemetry.list()[0]).toMatchObject({
      source: "in_cloud",
      modelId: "gemini-3.5-flash-lite",
      fallbackReason: answer.fallbackReason,
    });
  });

  it("asks one other model when the routed model is also the fallback model and stays busy", async () => {
    const { coach, calls, waits } = scriptedCoach(
      [{ error: busy500() }, { error: busy500() }, { error: busy503() }, { reply: SAMPLE_SCOUTING_ANSWER }],
      new TelemetryLog(20),
      { policy: SAME_MODEL_POLICY },
    );
    const report = await coach.generateScoutingReport(ratedClubTwin);

    expect(calls.map((c) => [c.mode, c.inCloudParams?.model])).toEqual([
      [InferenceMode.PREFER_IN_CLOUD, "gemini-3.5-flash-lite"],
      [InferenceMode.ONLY_IN_CLOUD, "gemini-3.5-flash-lite"],
      [InferenceMode.ONLY_IN_CLOUD, "gemini-3.5-flash-lite"],
      [InferenceMode.ONLY_IN_CLOUD, "gemini-3.8-flash"],
    ]);
    // The other model is asked at once: it is not the busy one.
    expect(waits).toEqual([1500, 4000]);
    expect(report.inferenceSource).toBe("in_cloud");
    expect(report.modelId).toBe("gemini-3.8-flash");
    expect(report.modelLabel).toBe("gemini-3.8-flash (cloud scouting)");
    expect(report.fallbackReason).toBe(
      "gemini-3.5-flash-lite is overloaded right now (500, 2 tries). " +
        "gemini-3.5-flash-lite is overloaded right now (503). gemini-3.8-flash answered instead.",
    );
  });

  it("gives the extra model one call and then serves the offline coach", async () => {
    const { coach, calls, waits } = scriptedCoach(
      [{ error: busy500() }, { error: busy500() }, { error: busy500() }, { error: busy500() }],
      new TelemetryLog(20),
      { policy: SAME_MODEL_POLICY },
    );
    const answer = await coach.explainInGameFeedback(WEAK_MOVE);

    expect(modelsAsked(calls)).toEqual([
      "gemini-3.5-flash-lite",
      "gemini-3.5-flash-lite",
      "gemini-3.5-flash-lite",
      "gemini-3.8-flash",
    ]);
    expect(waits).toEqual([1500, 4000]);
    expect(answer.inferenceSource).toBe("deterministic_fallback");
    expect(answer.modelLabel).toBe("Offline coach (no AI)");
    expect(answer.fallbackReason).toBe(
      "gemini-3.5-flash-lite is overloaded right now (500, 3 tries). " +
        "gemini-3.8-flash is overloaded right now (500). The offline coach answered.",
    );
  });

  it("asks gemini-4-hydrogen only when no other allowed model is left", async () => {
    expect(pickExtraCloudModel(new Set(["gemini-3.5-flash-lite"]))).toBe("gemini-3.8-flash");
    expect(pickExtraCloudModel(new Set(["gemini-3.8-flash"]))).toBe("gemini-3.5-flash-lite");
    expect(pickExtraCloudModel(new Set(["gemini-4-hydrogen"]))).toBe("gemini-3.5-flash-lite");
    expect(pickExtraCloudModel(new Set(["gemini-3.5-flash-lite", "gemini-3.8-flash"]))).toBe(
      "gemini-4-hydrogen",
    );
    expect(
      pickExtraCloudModel(new Set(["gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-4-hydrogen"])),
    ).toBeNull();

    const { coach, calls } = scriptedCoach(
      [{ error: busy500() }, { error: busy500() }, { error: busy500() }, { reply: GOOD_LIVE_TEACHING_SELECTION }],
      new TelemetryLog(20),
      {
        policy: {
          ...SAME_MODEL_POLICY,
          cloudFallbackModel: "gemini-3.8-flash",
          cloudDeepReviewModel: "gemini-3.8-flash",
        },
      },
    );
    const answer = await coach.explainInGameFeedback(WEAK_MOVE);
    expect(modelsAsked(calls)).toEqual([
      "gemini-3.8-flash",
      "gemini-3.8-flash",
      "gemini-3.8-flash",
      "gemini-3.5-flash-lite",
    ]);
    expect(answer.modelId).toBe("gemini-3.5-flash-lite");
  });

  it("moves from a busy deep model to the fast model at once, then retries the fast model", async () => {
    const { coach, calls, waits } = scriptedCoach([
      { error: busy500() },
      { error: busy503() },
      { reply: GOOD_REVIEW_ANSWER },
    ]);
    const review = await coach.generateDeepGameReview(REVIEW);

    expect(modelsAsked(calls)).toEqual([
      "gemini-4-hydrogen",
      "gemini-3.5-flash-lite",
      "gemini-3.5-flash-lite",
    ]);
    expect(waits).toEqual([1500]);
    expect(review.inferenceSource).toBe("in_cloud");
    expect(review.modelId).toBe("gemini-3.5-flash-lite");
    expect(review.fallbackReason).toBe(
      "gemini-4-hydrogen is overloaded right now (500). " +
        "gemini-3.5-flash-lite is overloaded right now (503). gemini-3.5-flash-lite answered on try 2.",
    );
  });

  it("adds no extra model when the routed and fallback models differ", async () => {
    const { coach, calls } = scriptedCoach([
      { error: busy500() },
      { error: busy500() },
      { error: busy500() },
      { error: busy500() },
      { reply: SAMPLE_SCOUTING_ANSWER },
    ]);
    const report = await coach.generateScoutingReport(ratedClubTwin);

    expect(modelsAsked(calls)).toEqual([
      "gemini-4-hydrogen",
      "gemini-3.5-flash-lite",
      "gemini-3.5-flash-lite",
      "gemini-3.5-flash-lite",
    ]);
    expect(report.inferenceSource).toBe("deterministic_fallback");
    expect(report.fallbackReason).toBe(
      "gemini-4-hydrogen is overloaded right now (500). " +
        "gemini-3.5-flash-lite is overloaded right now (500, 3 tries). The offline coach answered.",
    );
  });

  it("honours a short RetryInfo delay on a 429", async () => {
    const { coach, waits, calls } = scriptedCoach(
      [
        { error: fetchError(429, "You exceeded your current quota.", "2.5s") },
        { reply: GOOD_LIVE_TEACHING_SELECTION },
      ],
      new TelemetryLog(20),
      { policy: SAME_MODEL_POLICY },
    );
    const answer = await coach.explainInGameFeedback(WEAK_MOVE);
    expect(calls).toHaveLength(2);
    expect(waits).toEqual([2500]);
    expect(answer.modelId).toBe("gemini-3.5-flash-lite");
  });
});

describe("Errors that are never retried", () => {
  const cases: Array<[string, unknown, string]> = [
    [
      "App Check rejection",
      fetchError(403, "Firebase App Check token is invalid."),
      "App Check rejected the request to gemini-3.5-flash-lite (403).",
    ],
    [
      "permission denied",
      fetchError(403, "Permission denied on resource project."),
      "gemini-3.5-flash-lite refused access (403: Permission denied on resource project).",
    ],
    [
      "missing credentials",
      fetchError(401, "Request is missing required authentication credential."),
      "gemini-3.5-flash-lite refused access (401: Request is missing required authentication credential).",
    ],
    [
      "network error",
      new AIError(AIErrorCode.ERROR, "Error fetching from https://x: Failed to fetch"),
      "Could not reach the cloud (network error).",
    ],
    [
      "AI Logic not enabled",
      new AIError(AIErrorCode.API_NOT_ENABLED, "The Firebase AI SDK requires the Firebase AI API."),
      "Firebase AI Logic is not enabled for this project.",
    ],
  ];

  for (const [name, error, reason] of cases) {
    it(`makes exactly one call after ${name}`, async () => {
      const { coach, calls, waits } = scriptedCoach(
        [{ error }, { reply: GOOD_LIVE_TEACHING_SELECTION }, { reply: GOOD_LIVE_TEACHING_SELECTION }],
        new TelemetryLog(20),
        { policy: SAME_MODEL_POLICY },
      );
      const answer = await coach.explainInGameFeedback(WEAK_MOVE);
      expect(calls).toHaveLength(1);
      expect(waits).toEqual([]);
      expect(answer.inferenceSource).toBe("deterministic_fallback");
      expect(answer.fallbackReason).toBe(`${reason} The offline coach answered.`);
    });
  }
});

describe("Going offline during a backoff", () => {
  it("stops the chain when Simulate offline is switched on while waiting", async () => {
    let block: CloudBlock | null = null;
    const waits: number[] = [];
    const { coach, calls } = scriptedCoach(
      [{ error: busy500() }, { reply: GOOD_LIVE_TEACHING_SELECTION }],
      new TelemetryLog(20),
      {
        policy: SAME_MODEL_POLICY,
        cloudBlock: () => block,
        wait: async (ms) => {
          waits.push(ms);
          block = "simulated_offline";
        },
      },
    );
    const answer = await coach.explainInGameFeedback(WEAK_MOVE);
    expect(waits).toEqual([1500]);
    expect(calls).toHaveLength(1);
    expect(answer.inferenceSource).toBe("deterministic_fallback");
    expect(answer.fallbackReason).toBe(
      "gemini-3.5-flash-lite is overloaded right now (500). " +
        "Simulated offline, so no cloud model was asked. The offline coach answered.",
    );
  });

  it("stops at once when the caller cancels during a backoff", async () => {
    const controller = new AbortController();
    const { coach, calls } = scriptedCoach(
      [{ error: busy500() }, { reply: GOOD_LIVE_TEACHING_SELECTION }],
      new TelemetryLog(20),
      {
        policy: SAME_MODEL_POLICY,
        wait: async () => {
          controller.abort();
          throw new DOMException("The request was cancelled.", "AbortError");
        },
      },
    );
    await expect(
      coach.explainInGameFeedback({ ...WEAK_MOVE, signal: controller.signal }),
    ).rejects.toThrow(/cancelled/);
    expect(calls).toHaveLength(1);
  });
});

type TimedStep =
  | { failAfterMs: number; status: number }
  | { hang: true }
  | { reply: string };

/** A coach on real timers (faked by Vitest) whose model calls follow `steps`. */
function timedCoach(steps: TimedStep[], policy: RuntimePolicy = SAME_MODEL_POLICY) {
  const calls: HybridParams[] = [];
  const startedAt: number[] = [];
  const signals: Array<AbortSignal | undefined> = [];
  const coach = new HybridChessCoach({
    ai: fakeAI,
    policy,
    telemetry: new TelemetryLog(20),
    isOnline: () => true,
    onDeviceApiAvailable: () => true,
    onDeviceReady: async () => false,
    random: () => 0.5,
    modelFactory: (ai, params) => {
      calls.push(params);
      const step = steps[calls.length - 1];
      return {
        generateContent(request: string, opts?: SingleRequestOptions) {
          startedAt.push(Date.now());
          signals.push(opts?.signal);
          if (!step) return Promise.reject(new Error("No scripted step left"));
          if ("hang" in step) return new Promise<never>(() => undefined);
          if ("failAfterMs" in step) {
            return new Promise<never>((resolve, reject) => {
              setTimeout(
                () => reject(fetchError(step.status, "This model is currently experiencing high demand.")),
                step.failAfterMs,
              );
            });
          }
          return Promise.resolve({
            response: {
              text: () => step.reply,
              inferenceSource: InferenceSource.IN_CLOUD,
              candidates: [{ finishReason: "STOP" }],
            },
          });
        },
      };
    },
  });
  return { coach, calls, startedAt, signals };
}

describe("A backoff never makes a step longer than its deadline", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("skips a retry that would not fit in the Live Coach's 20 s and asks the other model at once", async () => {
    const t0 = Date.now();
    const { coach, calls, startedAt } = timedCoach([
      { failAfterMs: 15_000, status: 500 },
      { reply: GOOD_LIVE_TEACHING_SELECTION },
    ]);
    const pending = coach.explainInGameFeedback(WEAK_MOVE);
    await vi.advanceTimersByTimeAsync(15_000);
    const answer = await pending;

    expect(modelsAsked(calls)).toEqual(["gemini-3.5-flash-lite", "gemini-3.8-flash"]);
    // 15 s + a 1.5 s wait + the 5 s a retry needs would pass 20 s, so there was no wait.
    expect(startedAt[1] - t0).toBe(15_000);
    expect(answer.modelId).toBe("gemini-3.8-flash");
    expect(answer.fallbackReason).toBe(
      "gemini-3.5-flash-lite is overloaded right now (500). gemini-3.8-flash answered instead.",
    );
  });

  it("cuts a retried call at the end of its step's 20 s, then asks the other model", async () => {
    const t0 = Date.now();
    const { coach, calls, startedAt, signals } = timedCoach([
      { failAfterMs: 2_000, status: 500 },
      { hang: true },
      { reply: GOOD_LIVE_TEACHING_SELECTION },
    ]);
    const pending = coach.explainInGameFeedback(WEAK_MOVE);
    await vi.advanceTimersByTimeAsync(3_500);
    expect(calls).toHaveLength(2);
    expect(startedAt[1] - t0).toBe(3_500);

    // The retry has only what is left of the step's 20 s, not 20 s of its own.
    await vi.advanceTimersByTimeAsync(16_499);
    expect(calls).toHaveLength(2);
    expect(signals[1]?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const answer = await pending;

    expect(signals[1]?.aborted).toBe(true);
    expect(startedAt[2] - t0).toBe(20_000);
    expect(modelsAsked(calls)).toEqual([
      "gemini-3.5-flash-lite",
      "gemini-3.5-flash-lite",
      "gemini-3.8-flash",
    ]);
    expect(answer.modelId).toBe("gemini-3.8-flash");
    expect(answer.fallbackReason).toBe(
      "gemini-3.5-flash-lite is overloaded right now (500). " +
        "gemini-3.5-flash-lite did not answer within 20 s. gemini-3.8-flash answered instead.",
    );
  });

  it("fits both backoffs inside a scouting report's 25 s and keeps the wall-clock order", async () => {
    const t0 = Date.now();
    const { coach, startedAt } = timedCoach([
      { failAfterMs: 1_000, status: 500 },
      { failAfterMs: 1_000, status: 503 },
      { reply: SAMPLE_SCOUTING_ANSWER },
    ]);
    const pending = coach.generateScoutingReport(ratedClubTwin);
    await vi.advanceTimersByTimeAsync(10_000);
    const report = await pending;

    // 0 s ask, 1 s busy, 1.5 s wait; 2.5 s ask, 3.5 s busy, 4 s wait; 7.5 s ask.
    expect(startedAt.map((t) => t - t0)).toEqual([0, 2_500, 7_500]);
    expect(report.modelId).toBe("gemini-3.5-flash-lite");
    expect(report.latencyMs).toBe(7_500);
  });
});
