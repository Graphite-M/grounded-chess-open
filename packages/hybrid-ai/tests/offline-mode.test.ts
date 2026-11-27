import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { deleteApp, initializeApp, type FirebaseApp } from "firebase/app";
import { getAI, GoogleAIBackend, InferenceMode, InferenceSource, type AI } from "firebase/ai";
import {
  HybridChessCoach,
  resolveRoutingDecision,
  DEFAULT_RUNTIME_POLICY,
  setLogSink,
  TelemetryLog,
  type CloudBlock,
  type CoachModeOverride,
  type TelemetryTask,
} from "../src/index.js";
import {
  clubTwin,
  GOOD_COACH_ANSWER,
  GOOD_LIVE_TEACHING_SELECTION,
  REVIEW,
  SAMPLE_COUNTERFACTUAL,
  SAMPLE_EXERCISE,
  SAMPLE_MOVE_INPUT,
  scriptedCoach,
  WEAK_MOVE,
} from "./fixtures.js";

const ALL_OVERRIDES: CoachModeOverride[] = [
  "auto",
  "prefer_on_device",
  "only_on_device",
  "prefer_in_cloud",
  "only_in_cloud",
];

/** Asks every coach feature once and returns what was shown. */
async function askEveryFeature(coach: HybridChessCoach) {
  return [
    await coach.explainMove(SAMPLE_MOVE_INPUT),
    await coach.explainMoveStream(SAMPLE_MOVE_INPUT, () => undefined),
    await coach.explainCounterfactual({ report: SAMPLE_COUNTERFACTUAL }),
    await coach.explainPuzzleHint({
      exercise: SAMPLE_EXERCISE,
      hintStage: 1,
      deterministicHint: "Look at the back rank.",
    }),
    await coach.explainInGameFeedback(WEAK_MOVE),
    await coach.generateScoutingReport(clubTwin),
    await coach.generateDeepGameReview(REVIEW),
  ];
}

/** Chrome's Prompt API stand-in with a fixed availability. */
function installLanguageModel(availability: string, reply = GOOD_COACH_ANSWER) {
  const create = vi.fn(async () => ({
    prompt: async () => reply,
    destroy: () => undefined,
  }));
  (globalThis as Record<string, unknown>).LanguageModel = {
    availability: async () => availability,
    create,
  };
  return { create };
}

/** A successful generateContent reply from the Gemini Developer API. */
function cloudReply(text: string): Response {
  return new Response(
    JSON.stringify({
      candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason: "STOP", index: 0 }],
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

beforeEach(() => {
  setLogSink(() => undefined);
});

afterEach(() => {
  delete (globalThis as Record<string, unknown>).LanguageModel;
  vi.restoreAllMocks();
  setLogSink(null);
});

describe("Simulate offline makes no network AI call through the real Firebase AI Logic SDK", () => {
  let app: FirebaseApp;
  let ai: AI;

  beforeAll(() => {
    app = initializeApp(
      { apiKey: "test-api-key", projectId: "offline-test", appId: "1:000000000000:web:0000000000" },
      "offline-mode-test",
    );
    ai = getAI(app, { backend: new GoogleAIBackend() });
  });

  afterAll(async () => {
    await deleteApp(app);
  });

  it("calls the network once when online, so the spy sees SDK requests", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(cloudReply(GOOD_LIVE_TEACHING_SELECTION));
    const coach = new HybridChessCoach({
      firstOnDeviceDeadlineMs: 0,
      ai,
      isOnline: () => true,
      modeOverride: "only_in_cloud",
    });
    const answer = await coach.explainInGameFeedback(WEAK_MOVE);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0][0])).toContain("gemini-3.5-flash-lite:generateContent");
    expect(answer.inferenceSource).toBe("in_cloud");
  });

  it.each(ALL_OVERRIDES)(
    "never calls fetch for any feature with mode %s while Gemini Nano is missing",
    async (override) => {
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network used"));
      const coach = new HybridChessCoach({
        firstOnDeviceDeadlineMs: 0,
        ai,
        isOnline: () => false,
        cloudBlock: () => "simulated_offline",
        modeOverride: override,
      });
      const answers = await askEveryFeature(coach);
      expect(fetchSpy).not.toHaveBeenCalled();
      for (const answer of answers) {
        expect(answer.inferenceSource).toBe("deterministic_fallback");
        expect(answer.modelLabel).toBe("Offline coach (no AI)");
        expect(answer.requestedMode).toBe("only_on_device");
        expect(answer.fallbackReason).toBe(
          "Simulated offline, so no cloud model was asked. Gemini Nano is not ready on this device. The offline coach answered.",
        );
      }
    },
  );

  it("never starts a Gemini Nano download while offline", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network used"));
    for (const availability of ["downloadable", "downloading", "unavailable"]) {
      const { create } = installLanguageModel(availability);
      const coach = new HybridChessCoach({ firstOnDeviceDeadlineMs: 0, ai, cloudBlock: () => "simulated_offline" });
      const answers = await askEveryFeature(coach);
      expect(create).not.toHaveBeenCalled();
      expect(answers.every((a) => a.inferenceSource === "deterministic_fallback")).toBe(true);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("Offline answers come from Gemini Nano on this device or the offline coach", () => {
  function offlineCoach(block: CloudBlock, steps: Parameters<typeof scriptedCoach>[0], ready = true) {
    return scriptedCoach(steps, new TelemetryLog(20), {
      isOnline: () => false,
      cloudBlock: () => block,
      onDeviceReady: async () => ready,
    });
  }

  it("asks Gemini Nano only on device and says the cloud was not asked", async () => {
    const { coach, calls, telemetry } = offlineCoach("simulated_offline", [
      { reply: GOOD_LIVE_TEACHING_SELECTION, source: InferenceSource.ON_DEVICE },
    ]);
    coach.setModeOverride("prefer_in_cloud");
    const answer = await coach.explainInGameFeedback(WEAK_MOVE);
    expect(calls.map((c) => c.mode)).toEqual([InferenceMode.ONLY_ON_DEVICE]);
    expect(answer.inferenceSource).toBe("on_device");
    expect(answer.modelLabel).toBe("Gemini Nano (on device)");
    expect(answer.fallbackReason).toBe(
      "Simulated offline, so no cloud model was asked. Gemini Nano answered on this device.",
    );
    expect(telemetry.list()[0]).toMatchObject({ online: false, source: "on_device", modelId: null });
  });

  it("does not fall back to the cloud when Gemini Nano fails offline", async () => {
    const { coach, calls } = offlineCoach("offline", [
      { error: new DOMException("The model crashed.", "UnknownError") },
      { reply: GOOD_COACH_ANSWER },
    ]);
    const review = await coach.generateDeepGameReview(REVIEW);
    expect(calls).toHaveLength(1);
    expect(calls[0].mode).toBe(InferenceMode.ONLY_ON_DEVICE);
    expect(review.inferenceSource).toBe("deterministic_fallback");
    expect(review.fallbackReason).toBe(
      "Offline, so no cloud model was asked. Gemini Nano could not answer (The model crashed). The offline coach answered.",
    );
  });

  it("asks no model at all when Gemini Nano is not downloaded", async () => {
    const { coach, calls } = offlineCoach("simulated_offline", [{ reply: GOOD_COACH_ANSWER }], false);
    const report = await coach.generateScoutingReport(clubTwin);
    expect(calls).toHaveLength(0);
    expect(report.inferenceSource).toBe("deterministic_fallback");
    expect(report.fallbackReason).toBe(
      "Simulated offline, so no cloud model was asked. Gemini Nano is not ready on this device. The offline coach answered.",
    );
  });

  it("uses Chrome's Prompt API without Firebase and never the network", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network used"));
    const { create } = installLanguageModel("available", GOOD_LIVE_TEACHING_SELECTION);
    const coach = new HybridChessCoach({ firstOnDeviceDeadlineMs: 0, ai: null, cloudBlock: () => "simulated_offline" });
    const answer = await coach.explainInGameFeedback(WEAK_MOVE);
    expect(create).toHaveBeenCalledTimes(1);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(answer.inferenceSource).toBe("on_device");
    expect(answer.fallbackReason).toBe(
      "Simulated offline, so no cloud model was asked. Gemini Nano answered on this device.",
    );
  });

  it("stops before the next cloud call when Simulate offline is switched on mid-answer", async () => {
    let block: CloudBlock | null = null;
    const { coach, calls } = scriptedCoach(
      [
        { error: new DOMException("The service is unable to create new session.", "NotSupportedError") },
        { reply: GOOD_LIVE_TEACHING_SELECTION },
      ],
      new TelemetryLog(20),
      {
        cloudBlock: () => block,
        modelFactory: (ai, params) => {
          calls.push(params);
          block = "simulated_offline";
          return {
            async generateContent() {
              throw new DOMException("The service is unable to create new session.", "NotSupportedError");
            },
          };
        },
      },
    );
    const answer = await coach.explainInGameFeedback(WEAK_MOVE);
    expect(calls).toHaveLength(1);
    expect(answer.inferenceSource).toBe("deterministic_fallback");
    expect(answer.fallbackReason).toBe(
      "Gemini Nano could not answer (The service is unable to create new session). Simulated offline, so no cloud model was asked. The offline coach answered.",
    );
  });
});

describe("Offline routing", () => {
  const tasks: TelemetryTask[] = ["explain_move", "in_game_feedback", "deep_review", "scouting_report"];

  it.each(ALL_OVERRIDES)("routes every task on device only when offline, even with mode %s", (override) => {
    for (const task of tasks) {
      const route = resolveRoutingDecision({
        task,
        overrideMode: override,
        policy: DEFAULT_RUNTIME_POLICY,
        isOnline: false,
        totalPlies: 40,
      });
      expect(route.sdkMode).toBe(InferenceMode.ONLY_ON_DEVICE);
      expect(route.cloudAllowed).toBe(false);
    }
  });

  it("keeps the cloud allowed online", () => {
    const route = resolveRoutingDecision({
      task: "explain_move",
      overrideMode: "auto",
      policy: DEFAULT_RUNTIME_POLICY,
      isOnline: true,
    });
    expect(route.sdkMode).toBe(InferenceMode.PREFER_ON_DEVICE);
    expect(route.cloudAllowed).toBe(true);
  });
});
