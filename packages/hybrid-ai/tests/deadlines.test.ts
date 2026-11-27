import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  InferenceMode,
  InferenceSource,
  type HybridParams,
  type SingleRequestOptions,
} from "firebase/ai";
import {
  DEFAULT_CALL_DEADLINES_MS,
  describeModelFailure,
  failedAttemptPlace,
  HybridChessCoach,
  ModelDeadlineError,
  setLogSink,
  TelemetryLog,
  type CloudBlock,
  type StreamChunkEvent,
} from "../src/index.js";
import {
  DEEP_MODEL_POLICY,
  fakeAI,
  GOOD_LIVE_TEACHING_SELECTION,
  ratedClubTwin,
  SAMPLE_SCOUTING_ANSWER,
  SAMPLE_MOVE_INPUT,
  WEAK_MOVE,
} from "./fixtures.js";

const GOOD_MOVE_ANSWER = JSON.stringify({
  headline: "Nf3 develops with tempo",
  explanation: "Nf3 develops the knight and attacks e5. After Nc6 White plays Bb5.",
  tacticalPlan: "Keep developing.",
});

type TimedStep =
  /** Never answers. */
  | { hang: true }
  | { reply: string; source?: InferenceSource }
  /** Streams `first` at once, then `late` only after `lateAfterMs`. */
  | { stream: { first: string; late: string; lateAfterMs: number }; source?: InferenceSource };

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function response(text: string, source: InferenceSource) {
  return { text: () => text, inferenceSource: source, candidates: [{ finishReason: "STOP" }] };
}

/** A coach whose model calls follow `steps` and record the signal each call received. */
function timedCoach(
  steps: TimedStep[],
  options: { deviceReady?: boolean; cloudBlock?: () => CloudBlock | null } = {},
) {
  const calls: HybridParams[] = [];
  const signals: Array<AbortSignal | undefined> = [];
  const telemetry = new TelemetryLog(20);
  const coach = new HybridChessCoach({
    firstOnDeviceDeadlineMs: 0,
    ai: fakeAI,
    policy: DEEP_MODEL_POLICY,
    telemetry,
    isOnline: () => true,
    cloudBlock: options.cloudBlock,
    onDeviceApiAvailable: () => true,
    onDeviceReady: async () => options.deviceReady ?? false,
    wait: async () => undefined,
    modelFactory: (ai, params) => {
      calls.push(params);
      const step = steps[calls.length - 1];
      const source = "source" in step && step.source ? step.source : InferenceSource.IN_CLOUD;
      return {
        async generateContent(request: string, opts?: SingleRequestOptions) {
          signals.push(opts?.signal);
          if ("hang" in step) return new Promise<never>(() => undefined);
          if ("reply" in step) return { response: response(step.reply, source) };
          throw new Error("This step only streams.");
        },
        async generateContentStream(request: string, opts?: SingleRequestOptions) {
          signals.push(opts?.signal);
          if ("hang" in step) return new Promise<never>(() => undefined);
          const parts =
            "stream" in step
              ? step.stream
              : { first: "reply" in step ? step.reply : "", late: "", lateAfterMs: 0 };
          const full = parts.first + parts.late;
          async function* chunks() {
            yield { text: () => parts.first, inferenceSource: source };
            if (parts.late) {
              await delay(parts.lateAfterMs);
              yield { text: () => parts.late, inferenceSource: source };
            }
          }
          return {
            stream: chunks(),
            response: (async () => {
              if (parts.late) await delay(parts.lateAfterMs);
              return response(full, source);
            })(),
          };
        },
      };
    },
  });
  return { coach, calls, signals, telemetry };
}

beforeEach(() => {
  setLogSink(() => undefined);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  delete (globalThis as Record<string, unknown>).LanguageModel;
  setLogSink(null);
});

describe("Every model call has a deadline", () => {
  it("gives Live Coach calls 20 s, the study plan 45 s and the scouting report 25 s", () => {
    expect(DEFAULT_CALL_DEADLINES_MS).toEqual({
      explain_move: 20_000,
      explain_move_stream: 20_000,
      counterfactual: 20_000,
      puzzle_hint: 20_000,
      in_game_feedback: 20_000,
      deep_review: 45_000,
      scouting_report: 25_000,
    });
  });

  it("asks the fast model when the deep model is stuck past 25 s, and cancels the stuck call", async () => {
    const { coach, calls, signals, telemetry } = timedCoach([
      { hang: true },
      { reply: SAMPLE_SCOUTING_ANSWER },
    ]);
    const pending = coach.generateScoutingReport(ratedClubTwin);
    await vi.advanceTimersByTimeAsync(24_999);
    expect(calls).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    const report = await pending;
    expect(signals[0]?.aborted).toBe(true);
    expect(calls.map((c) => [c.mode, c.inCloudParams?.model])).toEqual([
      [InferenceMode.PREFER_IN_CLOUD, "gemini-4-hydrogen"],
      [InferenceMode.ONLY_IN_CLOUD, "gemini-3.5-flash-lite"],
    ]);
    expect(report.inferenceSource).toBe("in_cloud");
    expect(report.modelId).toBe("gemini-3.5-flash-lite");
    expect(report.fallbackReason).toBe(
      "gemini-4-hydrogen did not answer within 25 s. gemini-3.5-flash-lite answered instead.",
    );
    expect(telemetry.list()[0].fallbackReason).toBe(report.fallbackReason);
  });

  it("asks the cloud when Gemini Nano is stuck past 20 s", async () => {
    const { coach, calls } = timedCoach(
      [{ hang: true }, { reply: GOOD_LIVE_TEACHING_SELECTION }],
      { deviceReady: true },
    );
    const pending = coach.explainInGameFeedback(WEAK_MOVE);
    await vi.advanceTimersByTimeAsync(20_000);
    const answer = await pending;
    expect(calls.map((c) => c.mode)).toEqual([
      InferenceMode.PREFER_ON_DEVICE,
      InferenceMode.ONLY_IN_CLOUD,
    ]);
    expect(answer.inferenceSource).toBe("in_cloud");
    expect(answer.fallbackReason).toBe(
      "Gemini Nano did not answer within 20 s. gemini-3.5-flash-lite answered instead.",
    );
  });

  it("serves the offline coach after 20 s when the only cloud model is stuck, without asking it again", async () => {
    const { coach, calls } = timedCoach([{ hang: true }, { reply: GOOD_LIVE_TEACHING_SELECTION }]);
    const pending = coach.explainInGameFeedback(WEAK_MOVE);
    await vi.advanceTimersByTimeAsync(20_000);
    const answer = await pending;
    expect(calls).toHaveLength(1);
    expect(answer.inferenceSource).toBe("deterministic_fallback");
    expect(answer.modelLabel).toBe("Offline coach (no AI)");
    expect(answer.fallbackReason).toBe(
      "gemini-3.5-flash-lite did not answer within 20 s. The offline coach answered.",
    );
  });

  it("stops a stream that stalls and never shows its late text", async () => {
    const previews: StreamChunkEvent[] = [];
    const { coach, calls } = timedCoach(
      [
        {
          stream: { first: '{"headline": "Nf3 develops', late: ' toward the centre", ', lateAfterMs: 25_000 },
          source: InferenceSource.ON_DEVICE,
        },
        { reply: GOOD_MOVE_ANSWER },
      ],
      { deviceReady: true },
    );
    const pending = coach.explainMoveStream(SAMPLE_MOVE_INPUT, (chunk) => previews.push(chunk));
    await vi.advanceTimersByTimeAsync(20_000);
    const answer = await pending;
    await vi.advanceTimersByTimeAsync(10_000);

    expect(calls).toHaveLength(2);
    expect(answer.inferenceSource).toBe("in_cloud");
    expect(answer.headline).toBe("Nf3 develops with tempo");
    expect(answer.fallbackReason).toBe(
      "Gemini Nano did not answer within 20 s. gemini-3.5-flash-lite answered instead.",
    );
    // The stalled attempt's first chunk was shown while it was live; its late text never is.
    expect(previews.map((p) => p.verifiedPreview)).toContain("Nf3");
    expect(previews.some((p) => p.verifiedPreview.includes("toward"))).toBe(false);
  });

  it("bounds Chrome's Prompt API too, offline and without Firebase", async () => {
    let promptSignal: AbortSignal | undefined;
    (globalThis as Record<string, unknown>).LanguageModel = {
      availability: async () => "available",
      create: async () => ({
        prompt: (input: string, opts?: { signal?: AbortSignal }) => {
          promptSignal = opts?.signal;
          return new Promise<string>(() => undefined);
        },
        destroy: () => undefined,
      }),
    };
    const coach = new HybridChessCoach({ firstOnDeviceDeadlineMs: 0, ai: null, cloudBlock: () => "simulated_offline" });
    const pending = coach.explainInGameFeedback(WEAK_MOVE);
    await vi.advanceTimersByTimeAsync(20_000);
    const answer = await pending;
    expect(promptSignal?.aborted).toBe(true);
    expect(answer.inferenceSource).toBe("deterministic_fallback");
    expect(answer.fallbackReason).toBe(
      "Simulated offline, so no cloud model was asked. Gemini Nano did not answer within 20 s. The offline coach answered.",
    );
  });

  it("still stops at once when the caller cancels a stuck call", async () => {
    const { coach } = timedCoach([{ hang: true }]);
    const controller = new AbortController();
    const pending = coach.explainInGameFeedback({ ...WEAK_MOVE, signal: controller.signal });
    const outcome = expect(pending).rejects.toThrow(/cancelled/);
    await vi.advanceTimersByTimeAsync(5);
    controller.abort();
    await outcome;
  });

  it("names a deadline in plain English and keeps where the call ran", () => {
    const stuckDevice = new ModelDeadlineError(20_000, "on_device");
    expect(failedAttemptPlace(stuckDevice, "prefer_on_device")).toBe("on_device");
    expect(describeModelFailure(stuckDevice, "on_device", "gemini-3.5-flash-lite")).toMatchObject({
      reason: "Gemini Nano did not answer within 20 s.",
      tryAnotherModel: true,
      retrySameAfterMs: null,
    });
    expect(describeModelFailure(new ModelDeadlineError(250, "in_cloud"), "in_cloud", "m").reason).toBe(
      "m did not answer within 0.25 s.",
    );
  });
});
