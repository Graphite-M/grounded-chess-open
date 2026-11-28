import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InferenceMode, InferenceSource, type AI, type HybridParams } from "firebase/ai";
import {
  buildAiCacheRequest,
  HybridChessCoach,
  liveTeachingCacheFacts,
  LIVE_TEACHING_SYSTEM_INSTRUCTION,
  MemoryAiAnswerCache,
  setLogSink,
  TelemetryLog,
  type CloudBlock,
} from "../src/index.js";
import {
  DEEP_MODEL_POLICY,
  fetchError,
  GROUNDED_ROOK_SELECTION,
  HANGING_ROOK,
  GOOD_LIVE_TEACHING_SELECTION,
  scriptedCoach,
} from "./fixtures.js";

/**
 * A rejected Gemini Nano answer is not the end of the chain: while the cloud
 * may be asked (online, Auto or On-Device mode), the routed cloud model is
 * asked once, then a saved answer, then the offline coach. Offline,
 * Simulate offline and On-device only never reach the cloud.
 */

const NANO_REPLY = { reply: JSON.stringify({ focus: "fabricated", approach: "replay" }), source: InferenceSource.ON_DEVICE };
const CLOUD_GROUNDED = { reply: GROUNDED_ROOK_SELECTION, source: InferenceSource.IN_CLOUD };
const CLOUD_ALSO_VAGUE = { reply: JSON.stringify({ focus: "fabricated", approach: "replay" }), source: InferenceSource.IN_CLOUD };
const NANO_REJECTED_NOTE =
  "On-device answer rejected: contradicted the checked facts (selected a teaching option not available for this position).";

beforeEach(() => {
  setLogSink(() => undefined);
});

afterEach(() => {
  setLogSink(null);
});

describe("A rejected Gemini Nano answer goes to the cloud", () => {
  it("asks the routed cloud model once and shows its checked answer", async () => {
    const telemetry = new TelemetryLog(10);
    const checkCloudReadiness = vi.fn(async () => ({ state: "accepted" as const }));
    const { coach, calls } = scriptedCoach([NANO_REPLY, CLOUD_GROUNDED], telemetry, {
      onDeviceReady: async () => true,
      cloudReadiness: checkCloudReadiness,
    });
    const answer = await coach.explainInGameFeedback(HANGING_ROOK);

    expect(calls.map((c) => c.mode)).toEqual([
      InferenceMode.PREFER_ON_DEVICE,
      InferenceMode.ONLY_IN_CLOUD,
    ]);
    expect(calls[1].inCloudParams?.model).toBe("gemini-3.5-flash-lite");
    expect(answer.inferenceSource).toBe("in_cloud");
    expect(answer.modelId).toBe("gemini-3.5-flash-lite");
    expect(answer.headline).toBe("Understand the key reason");
    expect(answer.groundedCheck.passed).toBe(true);
    // The shown answer is the cloud's checked one, so no "AI reply rejected" label.
    expect(answer.rejectedModelAnswer).toBeUndefined();
    expect(answer.fallbackReason).toBe(
      `${NANO_REJECTED_NOTE} gemini-3.5-flash-lite answered instead.`,
    );

    const [entry] = telemetry.list();
    expect(entry).toMatchObject({
      source: "in_cloud",
      modelSource: "in_cloud",
      rejected: false,
      groundedPassed: true,
      onDeviceRejectedFirst: true,
    });
    const summary = telemetry.getSummary();
    expect(summary.onDeviceCalls).toBe(1);
    expect(summary.inCloudCalls).toBe(1);
    expect(summary.rejectedAnswers).toBe(1);
    expect(summary.moveCheckPassRate).toBe(0.5);
    expect(summary.lastSource).toBe("in_cloud");
    expect(checkCloudReadiness).toHaveBeenCalledTimes(2);
  });

  it("asks the cloud in the On-Device mode as well", async () => {
    const { coach, calls } = scriptedCoach([NANO_REPLY, CLOUD_GROUNDED], new TelemetryLog(10), {
      modeOverride: "prefer_on_device",
    });
    const answer = await coach.explainInGameFeedback(HANGING_ROOK);
    expect(calls.map((c) => c.mode)).toEqual([
      InferenceMode.PREFER_ON_DEVICE,
      InferenceMode.ONLY_IN_CLOUD,
    ]);
    expect(answer.inferenceSource).toBe("in_cloud");
  });

  it("shows the offline coach when both models select an unavailable teaching option", async () => {
    const telemetry = new TelemetryLog(10);
    const { coach, calls } = scriptedCoach([NANO_REPLY, CLOUD_ALSO_VAGUE], telemetry);
    const answer = await coach.explainInGameFeedback(HANGING_ROOK);

    expect(calls).toHaveLength(2);
    expect(answer.inferenceSource).toBe("deterministic_fallback");
    expect(answer.explanation).toContain("your rook on h1 is unprotected");
    expect(answer.rejectedModelAnswer).toMatchObject({
      source: "in_cloud",
      contradictions: ["selected a teaching option not available for this position"],
    });
    expect(answer.fallbackReason).toBe(
      `${NANO_REJECTED_NOTE} Cloud answer rejected: contradicted the checked facts (selected a teaching option not available for this position). The offline coach answered.`,
    );
    const summary = telemetry.getSummary();
    expect(summary.onDeviceCalls).toBe(1);
    expect(summary.inCloudCalls).toBe(1);
    expect(summary.rejectedAnswers).toBe(2);
    expect(summary.moveCheckPassRate).toBe(0);
  });

  it("refuses legacy saved prose even when it is stored under the current request", async () => {
    const request = await buildAiCacheRequest({
      task: "in_game_feedback",
      systemInstruction: LIVE_TEACHING_SYSTEM_INSTRUCTION,
      facts: liveTeachingCacheFacts(HANGING_ROOK),
    });
    const savedAt = Date.UTC(2026, 10, 25, 12, 0, 0);
    const cache = new MemoryAiAnswerCache({
      user: [
        {
          ...request,
          modelId: "gemini-3.5-flash-lite",
          source: "in_cloud",
          payload: {
            headline: "Bh6 loses the rook on h1",
            explanation: "After Bh6 your rook on h1 has no defender, so Black's bishop on g2 takes it with Bxh1.",
            tacticalPlan: "Take the move back and try Rg1.",
          },
          savedAt,
          schemaVersion: 1,
        },
      ],
    });
    const { coach, calls } = scriptedCoach(
      [NANO_REPLY, { error: fetchError(403, "App Check token is invalid.") }],
      new TelemetryLog(10),
      { answerCache: cache, now: () => Date.UTC(2026, 10, 26, 12, 0, 0) },
    );
    const answer = await coach.explainInGameFeedback(HANGING_ROOK);

    expect(calls).toHaveLength(2);
    expect(answer.savedAnswer).toBeNull();
    expect(answer.inferenceSource).toBe("deterministic_fallback");
    expect(answer.headline).toBe("Understand the key reason");
    expect(answer.rejectedModelAnswer).toMatchObject({ source: "on_device" });
    expect(answer.fallbackReason).toContain("A saved answer failed the check against the checked facts for this move, so it was not shown.");
    expect(answer.fallbackReason).toContain("The offline coach answered.");
  });

  it("shows the offline coach after the cloud fails when nothing is saved", async () => {
    const { coach, calls } = scriptedCoach([
      NANO_REPLY,
      { error: fetchError(403, "App Check token is invalid.") },
    ]);
    const answer = await coach.explainInGameFeedback(HANGING_ROOK);
    expect(calls).toHaveLength(2);
    expect(answer.inferenceSource).toBe("deterministic_fallback");
    expect(answer.rejectedModelAnswer).toMatchObject({ source: "on_device" });
    expect(answer.fallbackReason).toBe(
      `${NANO_REJECTED_NOTE} App Check rejected the request to gemini-3.5-flash-lite (403). The offline coach answered.`,
    );
  });

  it("asks the cloud after a timed-out Gemini Nano call", async () => {
    const calls: HybridParams[] = [];
    const coach = new HybridChessCoach({
      firstOnDeviceDeadlineMs: 0,
      ai: {} as AI,
      policy: DEEP_MODEL_POLICY,
      isOnline: () => true,
      onDeviceApiAvailable: () => true,
      onDeviceReady: async () => true,
      callDeadlinesMs: { in_game_feedback: 30 },
      modelFactory: (ai, params) => {
        calls.push(params);
        return {
          generateContent: () =>
            params.mode === InferenceMode.ONLY_IN_CLOUD
              ? Promise.resolve({
                  response: {
                    text: () => GOOD_LIVE_TEACHING_SELECTION,
                    inferenceSource: InferenceSource.IN_CLOUD,
                  },
                })
              : new Promise<never>(() => undefined),
        };
      },
    });
    const answer = await coach.explainInGameFeedback(HANGING_ROOK);
    expect(calls.map((c) => c.mode)).toEqual([
      InferenceMode.PREFER_ON_DEVICE,
      InferenceMode.ONLY_IN_CLOUD,
    ]);
    expect(answer.inferenceSource).toBe("in_cloud");
    expect(answer.fallbackReason).toBe(
      "Gemini Nano did not answer within 0.03 s. gemini-3.5-flash-lite answered instead.",
    );
  });
});

describe("Without the cloud, a rejected Gemini Nano answer goes straight to the offline coach", () => {
  const blocks: Array<{ label: string; overrides: { cloudBlock: () => CloudBlock; isOnline: () => boolean }; note: string }> = [
    {
      label: "Simulate offline",
      overrides: { cloudBlock: () => "simulated_offline", isOnline: () => true },
      note: "Simulated offline, so no cloud model was asked.",
    },
    {
      label: "a real loss of network",
      overrides: { cloudBlock: () => "offline", isOnline: () => false },
      note: "Offline, so no cloud model was asked.",
    },
  ];

  for (const { label, overrides, note } of blocks) {
    it(`never asks the cloud under ${label}`, async () => {
      const { coach, calls } = scriptedCoach([NANO_REPLY, CLOUD_GROUNDED], new TelemetryLog(10), {
        ...overrides,
        onDeviceReady: async () => true,
      });
      const answer = await coach.explainInGameFeedback(HANGING_ROOK);
      expect(calls.map((c) => c.mode)).toEqual([InferenceMode.ONLY_ON_DEVICE]);
      expect(answer.inferenceSource).toBe("deterministic_fallback");
      expect(answer.fallbackReason).toBe(
        `${note} ${NANO_REJECTED_NOTE} The offline coach answered.`,
      );
    });
  }

  it("never asks the cloud in the On-device only mode", async () => {
    const { coach, calls } = scriptedCoach([NANO_REPLY, CLOUD_GROUNDED], new TelemetryLog(10), {
      modeOverride: "only_on_device",
    });
    const answer = await coach.explainInGameFeedback(HANGING_ROOK);
    expect(calls.map((c) => c.mode)).toEqual([InferenceMode.ONLY_ON_DEVICE]);
    expect(answer.inferenceSource).toBe("deterministic_fallback");
    expect(answer.rejectedModelAnswer).toMatchObject({ source: "on_device" });
  });

  it("does not ask the cloud again when a cloud-first route already fell back to Gemini Nano", async () => {
    const { coach, calls } = scriptedCoach([NANO_REPLY, CLOUD_GROUNDED], new TelemetryLog(10), {
      modeOverride: "prefer_in_cloud",
    });
    const answer = await coach.explainInGameFeedback(HANGING_ROOK);
    expect(calls.map((c) => c.mode)).toEqual([InferenceMode.PREFER_IN_CLOUD]);
    expect(answer.inferenceSource).toBe("deterministic_fallback");
  });
});
