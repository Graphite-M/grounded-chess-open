import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InferenceMode, InferenceSource, type HybridParams } from "firebase/ai";
import {
  DEVICE_IN_GAME_FEEDBACK_SYSTEM_INSTRUCTION,
  FIRST_ON_DEVICE_DEADLINE_MS,
  HybridChessCoach,
  setLogSink,
  TelemetryLog,
  WARM_UP_GENERATION_PROMPT,
  type AiAnswerCache,
  type HybridChessCoachOptions,
} from "../src/index.js";
import { DEEP_MODEL_POLICY, fakeAI, GOOD_LIVE_TEACHING_SELECTION, WEAK_MOVE } from "./fixtures.js";

type Step =
  | { hang: true }
  | { reply: string; source?: InferenceSource }
  | { error: Error };

function modelResponse(text: string, source: InferenceSource) {
  return { text: () => text, inferenceSource: source, candidates: [{ finishReason: "STOP" }] };
}

function saveSpyCache(): { cache: AiAnswerCache; saves: unknown[] } {
  const saves: unknown[] = [];
  const cache: AiAnswerCache = {
    find: async () => [],
    save: async (entry) => {
      saves.push(entry);
    },
  };
  return { cache, saves };
}

/** A coach whose Gemini Nano is downloaded and whose model calls follow `steps`. */
function nanoCoach(steps: Step[], overrides: Partial<HybridChessCoachOptions> = {}) {
  const calls: Array<{ params: HybridParams; prompt: string }> = [];
  const telemetry = new TelemetryLog(20);
  const { cache, saves } = saveSpyCache();
  const coach = new HybridChessCoach({
    ai: fakeAI,
    policy: DEEP_MODEL_POLICY,
    telemetry,
    isOnline: () => true,
    onDeviceApiAvailable: () => true,
    onDeviceReady: async () => true,
    wait: async () => undefined,
    answerCache: cache,
    modelFactory: (ai, params) => ({
      async generateContent(prompt: string) {
        calls.push({ params, prompt });
        const step = steps[calls.length - 1];
        if (!step) throw new Error("No scripted step left");
        if ("hang" in step) return new Promise<never>(() => undefined);
        if ("error" in step) throw step.error;
        return { response: modelResponse(step.reply, step.source ?? InferenceSource.ON_DEVICE) };
      },
    }),
    ...overrides,
  });
  return { coach, calls, telemetry, saves };
}

const SHORT_ANSWER = JSON.stringify({
  focus: "engine_choice",
  approach: "replay",
});

beforeEach(() => {
  setLogSink(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  setLogSink(null);
});

describe("The warm-up generation loads Gemini Nano and is never an answer", () => {
  it("asks the same hybrid model in on-device-only mode for one tiny reply and reports its time", async () => {
    let clock = 1_000;
    const { coach, calls } = nanoCoach([{ reply: "OK" }], {
      now: () => {
        clock += 1_200;
        return clock;
      },
    });
    const outcome = await coach.warmUpDeviceGeneration();
    expect(outcome).toEqual({ kind: "done", generationMs: 1_200 });
    expect(calls).toHaveLength(1);
    expect(calls[0].prompt).toBe(WARM_UP_GENERATION_PROMPT);
    expect(calls[0].prompt.length).toBeLessThanOrEqual(20);
    expect(calls[0].params.mode).toBe(InferenceMode.ONLY_ON_DEVICE);
    expect(calls[0].params.onDeviceParams?.createOptions?.initialPrompts?.[0].content[0].value).toBe(
      DEVICE_IN_GAME_FEEDBACK_SYSTEM_INSTRUCTION,
    );
  });

  it("is not in the telemetry, makes no saved answer and adds no route log entry", async () => {
    const { coach, telemetry, saves } = nanoCoach([{ reply: "OK" }]);
    await coach.warmUpDeviceGeneration();
    await coach.flushSavedAnswers();
    expect(telemetry.list()).toHaveLength(0);
    expect(telemetry.getSummary().totalCalls).toBe(0);
    expect(telemetry.getSummary().onDeviceCalls).toBe(0);
    expect(saves).toHaveLength(0);
  });

  it("does not count a failed warm-up either, and reports the reason", async () => {
    const { coach, telemetry } = nanoCoach([{ error: new Error("The model process crashed") }]);
    const outcome = await coach.warmUpDeviceGeneration();
    expect(outcome.kind).toBe("failed");
    expect(telemetry.list()).toHaveLength(0);
  });

  it("is skipped, with no model call, while Gemini Nano is not downloaded", async () => {
    const { coach, calls } = nanoCoach([], { onDeviceReady: async () => false });
    const outcome = await coach.warmUpDeviceGeneration();
    expect(outcome.kind).toBe("skipped");
    expect(calls).toHaveLength(0);
  });

  it("is shared by calls made while it runs", async () => {
    const { coach, calls } = nanoCoach([{ reply: "OK" }, { reply: "OK" }]);
    const first = coach.warmUpDeviceGeneration();
    const second = coach.warmUpDeviceGeneration();
    await Promise.all([first, second]);
    expect(calls).toHaveLength(1);
  });

  it("leaves the first real answer counted as the first coach answer", async () => {
    const { coach, telemetry, saves } = nanoCoach([{ reply: "OK" }, { reply: SHORT_ANSWER }]);
    await coach.warmUpDeviceGeneration();
    const answer = await coach.explainInGameFeedback(WEAK_MOVE);
    await coach.flushSavedAnswers();
    expect(answer.inferenceSource).toBe("on_device");
    expect(telemetry.list()).toHaveLength(1);
    expect(telemetry.list()[0].task).toBe("in_game_feedback");
    expect(saves).toHaveLength(1);
  });
});

describe("The first Gemini Nano request of a visit", () => {
  it("has the usual 20 s after a warm-up generation has loaded the model", async () => {
    vi.useFakeTimers();
    const { coach, calls } = nanoCoach([{ reply: "OK" }, { hang: true }, { reply: GOOD_LIVE_TEACHING_SELECTION, source: InferenceSource.IN_CLOUD }]);
    await coach.warmUpDeviceGeneration();
    const pending = coach.explainInGameFeedback(WEAK_MOVE);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    const answer = await pending;
    expect(answer.fallbackReason).toBe(
      "Gemini Nano did not answer within 20 s. gemini-3.5-flash-lite answered instead.",
    );
  });

  it("has a longer deadline when nothing has loaded the model yet, and the route log says so", async () => {
    vi.useFakeTimers();
    expect(FIRST_ON_DEVICE_DEADLINE_MS).toBeGreaterThan(20_000);
    const { coach, calls } = nanoCoach(
      [{ hang: true }, { reply: GOOD_LIVE_TEACHING_SELECTION, source: InferenceSource.IN_CLOUD }],
      {},
    );
    const pending = coach.explainInGameFeedback(WEAK_MOVE);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(FIRST_ON_DEVICE_DEADLINE_MS - 20_000);
    const answer = await pending;
    expect(calls).toHaveLength(2);
    expect(answer.fallbackReason).toBe(
      "First Gemini Nano request of this visit: it had 45 s to load the model. Gemini Nano did not answer within 45 s. gemini-3.5-flash-lite answered instead.",
    );
  });

  it("tells the longer deadline in the route log of an answer that arrived in time, and only then", async () => {
    const { coach } = nanoCoach([{ reply: SHORT_ANSWER }, { reply: SHORT_ANSWER }]);
    const first = await coach.explainInGameFeedback(WEAK_MOVE);
    expect(first.fallbackReason).toBe("First Gemini Nano request of this visit: it had 45 s to load the model.");
    const second = await coach.explainInGameFeedback(WEAK_MOVE);
    expect(second.fallbackReason).toBeUndefined();
  });

  it("is spent by the first request even when it fails: the second has the usual 20 s", async () => {
    vi.useFakeTimers();
    const { coach, calls } = nanoCoach([
      { error: new Error("The model process crashed") },
      { reply: GOOD_LIVE_TEACHING_SELECTION, source: InferenceSource.IN_CLOUD },
      { hang: true },
      { reply: GOOD_LIVE_TEACHING_SELECTION, source: InferenceSource.IN_CLOUD },
    ]);
    await coach.explainInGameFeedback(WEAK_MOVE);
    const pending = coach.explainInGameFeedback(WEAK_MOVE);
    await vi.advanceTimersByTimeAsync(20_000);
    const answer = await pending;
    expect(calls).toHaveLength(4);
    expect(answer.fallbackReason).toBe(
      "Gemini Nano did not answer within 20 s. gemini-3.5-flash-lite answered instead.",
    );
  });

  it("is not given to a request that goes to the cloud", async () => {
    const { coach } = nanoCoach([{ reply: GOOD_LIVE_TEACHING_SELECTION, source: InferenceSource.IN_CLOUD }], {
      onDeviceReady: async () => false,
    });
    const answer = await coach.explainInGameFeedback(WEAK_MOVE);
    expect(answer.fallbackReason).toBeUndefined();
  });
});
