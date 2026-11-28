import { describe, expect, it, vi } from "vitest";
import {
  InferenceMode,
  InferenceSource,
  type AI,
  type HybridParams,
} from "firebase/ai";
import {
  DEFAULT_RUNTIME_POLICY,
  HybridChessCoach,
  TelemetryLog,
} from "../src/index.js";
import { SAMPLE_MOVE_INPUT } from "./fixtures.js";

const GOOD_MOVE_ANSWER = JSON.stringify({
  headline: "Nf3 develops with pressure on e5",
  explanation: "Nf3 brings the knight out and targets the e5 pawn.",
  tacticalPlan: "If Black replies Nc6, continue with Bb5.",
});

const fakeAI = {} as AI;

function modelFactory(calls: HybridParams[]) {
  return (_ai: AI, params: HybridParams) => {
    calls.push(params);
    return {
      async generateContent() {
        return {
          response: {
            text: () => GOOD_MOVE_ANSWER,
            inferenceSource:
              params.mode === InferenceMode.ONLY_ON_DEVICE
                ? InferenceSource.ON_DEVICE
                : InferenceSource.IN_CLOUD,
          },
        };
      },
    };
  };
}

describe("App Check gates cloud coach attempts", () => {
  it("does not contact Gemini after rejection and a later accepted check can succeed", async () => {
    const calls: HybridParams[] = [];
    const telemetry = new TelemetryLog(10);
    const checkCloudReadiness = vi
      .fn<() => Promise<{ state: "accepted" } | { state: "rejected"; reason: string }>>()
      .mockResolvedValueOnce({
        state: "rejected",
        reason: "Firebase declined the App Check check (403). The local engine is still available; retry later.",
      })
      .mockResolvedValueOnce({ state: "accepted" });
    const coach = new HybridChessCoach({
      ai: fakeAI,
      policy: DEFAULT_RUNTIME_POLICY,
      modeOverride: "only_in_cloud",
      telemetry,
      isOnline: () => true,
      onDeviceApiAvailable: () => false,
      cloudReadiness: checkCloudReadiness,
      modelFactory: modelFactory(calls),
    });

    const blocked = await coach.explainMove(SAMPLE_MOVE_INPUT);
    expect(calls).toHaveLength(0);
    expect(blocked.inferenceSource).toBe("deterministic_fallback");
    expect(blocked.modelId).toBeNull();
    expect(blocked.fallbackReason).toContain("Firebase declined the App Check check (403)");
    expect(telemetry.list()[0]).toMatchObject({
      source: "deterministic_fallback",
      modelId: null,
    });
    expect(telemetry.getSummary().inCloudCalls).toBe(0);

    const accepted = await coach.explainMove(SAMPLE_MOVE_INPUT);
    expect(checkCloudReadiness).toHaveBeenCalledTimes(2);
    expect(calls).toHaveLength(1);
    expect(accepted.inferenceSource).toBe("in_cloud");
    expect(accepted.modelId).toBe(DEFAULT_RUNTIME_POLICY.cloudFallbackModel);
    expect(telemetry.list()[telemetry.list().length - 1].source).toBe("in_cloud");
    expect(telemetry.getSummary().inCloudCalls).toBe(1);
  });

  it("does not check App Check on a local-only Nano route", async () => {
    const readiness = vi.fn(async () => ({ state: "accepted" as const }));

    const localCalls: HybridParams[] = [];
    const localCoach = new HybridChessCoach({
      ai: fakeAI,
      policy: DEFAULT_RUNTIME_POLICY,
      modeOverride: "only_on_device",
      isOnline: () => true,
      onDeviceApiAvailable: () => true,
      onDeviceReady: async () => true,
      cloudReadiness: readiness,
      modelFactory: modelFactory(localCalls),
    });
    const local = await localCoach.explainMove(SAMPLE_MOVE_INPUT);
    expect(local.inferenceSource).toBe("on_device");
    expect(localCalls[0].mode).toBe(InferenceMode.ONLY_ON_DEVICE);
    expect(readiness).not.toHaveBeenCalled();

    const offlineCalls: HybridParams[] = [];
    const offlineCoach = new HybridChessCoach({
      ai: fakeAI,
      policy: DEFAULT_RUNTIME_POLICY,
      modeOverride: "auto",
      isOnline: () => false,
      cloudBlock: () => "offline",
      onDeviceApiAvailable: () => true,
      onDeviceReady: async () => true,
      cloudReadiness: readiness,
      modelFactory: modelFactory(offlineCalls),
    });
    const offline = await offlineCoach.explainMove(SAMPLE_MOVE_INPUT);
    expect(offline.inferenceSource).toBe("on_device");
    expect(offlineCalls[0].mode).toBe(InferenceMode.ONLY_ON_DEVICE);
    expect(readiness).not.toHaveBeenCalled();
  });

  it("shares an in-flight attestation check and sends cloud requests only after acceptance", async () => {
    const calls: HybridParams[] = [];
    let finishCheck!: (result: { state: "accepted" }) => void;
    let tokenExchangeRequests = 0;
    const inFlightCheck = new Promise<{ state: "accepted" }>((resolve) => {
      tokenExchangeRequests++;
      finishCheck = resolve;
    });
    const readiness = vi.fn(() => inFlightCheck);
    const coach = new HybridChessCoach({
      ai: fakeAI,
      policy: DEFAULT_RUNTIME_POLICY,
      modeOverride: "only_in_cloud",
      isOnline: () => true,
      onDeviceApiAvailable: () => false,
      cloudReadiness: readiness,
      modelFactory: modelFactory(calls),
    });

    const first = coach.explainMove(SAMPLE_MOVE_INPUT);
    const second = coach.explainMove(SAMPLE_MOVE_INPUT);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(readiness).toHaveBeenCalledTimes(2);
    expect(tokenExchangeRequests).toBe(1);
    expect(calls).toHaveLength(0);

    finishCheck({ state: "accepted" });
    const answers = await Promise.all([first, second]);
    expect(calls).toHaveLength(2);
    expect(answers.every((answer) => answer.inferenceSource === "in_cloud")).toBe(true);
  });

  it("does not contact Gemini when the App Check readiness check times out", async () => {
    const calls: HybridParams[] = [];
    const coach = new HybridChessCoach({
      ai: fakeAI,
      policy: DEFAULT_RUNTIME_POLICY,
      modeOverride: "only_in_cloud",
      isOnline: () => true,
      onDeviceApiAvailable: () => false,
      callDeadlinesMs: { explain_move: 5 },
      cloudReadiness: () => new Promise(() => undefined),
      modelFactory: modelFactory(calls),
    });

    const answer = await coach.explainMove(SAMPLE_MOVE_INPUT);
    expect(calls).toHaveLength(0);
    expect(answer.inferenceSource).toBe("deterministic_fallback");
    expect(answer.fallbackReason).toContain("App Check did not become ready");
  });

  it("uses a ready local model when App Check blocks a cloud-preferred route", async () => {
    const calls: HybridParams[] = [];
    const coach = new HybridChessCoach({
      ai: fakeAI,
      policy: { ...DEFAULT_RUNTIME_POLICY, hybridInferenceMode: "prefer_in_cloud" },
      modeOverride: "auto",
      isOnline: () => true,
      onDeviceApiAvailable: () => true,
      onDeviceReady: async () => true,
      cloudReadiness: async () => ({
        state: "rejected",
        reason: "Firebase declined the App Check check (403). The local engine is still available; retry later.",
      }),
      modelFactory: modelFactory(calls),
    });

    const answer = await coach.explainMove(SAMPLE_MOVE_INPUT);
    expect(calls).toHaveLength(1);
    expect(calls[0].mode).toBe(InferenceMode.ONLY_ON_DEVICE);
    expect(answer.inferenceSource).toBe("on_device");
    expect(answer.fallbackReason).toContain("Firebase declined the App Check check (403)");
  });

  it("rechecks offline state after the App Check wait and does not start Gemini", async () => {
    const calls: HybridParams[] = [];
    let cloudBlock: "simulated_offline" | null = null;
    const coach = new HybridChessCoach({
      ai: fakeAI,
      policy: { ...DEFAULT_RUNTIME_POLICY, hybridInferenceMode: "prefer_in_cloud" },
      modeOverride: "only_in_cloud",
      isOnline: () => true,
      cloudBlock: () => cloudBlock,
      onDeviceApiAvailable: () => false,
      cloudReadiness: async () => {
        cloudBlock = "simulated_offline";
        return { state: "accepted" };
      },
      modelFactory: modelFactory(calls),
    });

    const answer = await coach.explainMove(SAMPLE_MOVE_INPUT);
    expect(calls).toHaveLength(0);
    expect(answer.inferenceSource).toBe("deterministic_fallback");
    expect(answer.fallbackReason).toContain("Simulated offline, so no cloud model was asked.");
  });
});
