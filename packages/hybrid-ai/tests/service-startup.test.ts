import { describe, expect, it, vi } from "vitest";
import { InferenceSource, type AI } from "firebase/ai";
import { DEFAULT_RUNTIME_POLICY, HybridChessCoach } from "../src/index.js";
import { SAMPLE_MOVE_INPUT } from "./fixtures.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("Firebase service startup before coaching", () => {
  it("waits for cloud-capable coaching, then uses the initialized SDK and policy", async () => {
    const startup = deferred<void>();
    const factory = vi.fn(() => ({
      async generateContent() {
        return {
          response: {
            text: () =>
              JSON.stringify({
                headline: "Nf3 develops with pressure on e5",
                explanation: "Nf3 brings the knight out and targets the e5 pawn.",
                tacticalPlan: "If Black replies Nc6, continue with Bb5.",
              }),
            inferenceSource: InferenceSource.IN_CLOUD,
          },
        };
      },
    }));
    const coach = new HybridChessCoach({
      ai: null,
      isOnline: () => true,
      onDeviceApiAvailable: () => false,
      onDeviceReady: async () => false,
      modelFactory: factory,
    });
    coach.setServiceStartup(startup.promise);

    const responsePromise = coach.explainMove(SAMPLE_MOVE_INPUT);
    await Promise.resolve();
    expect(factory).not.toHaveBeenCalled();

    coach.setAI({} as AI);
    coach.setCloudReadiness(async () => ({ state: "accepted" }));
    startup.resolve();

    const response = await responsePromise;
    expect(response.inferenceSource).toBe("in_cloud");
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it("does not wait for Firebase startup when the browser is offline", async () => {
    const startup = deferred<void>();
    const coach = new HybridChessCoach({
      ai: null,
      isOnline: () => false,
      onDeviceApiAvailable: () => false,
      onDeviceReady: async () => false,
    });
    coach.setServiceStartup(startup.promise);

    const response = await coach.explainMove(SAMPLE_MOVE_INPUT);

    expect(response.inferenceSource).toBe("deterministic_fallback");
  });

  it("uses the Remote Config policy installed before startup resolves", async () => {
    const startup = deferred<void>();
    const factory = vi.fn();
    const checkCloudReadiness = vi.fn(async () => ({ state: "accepted" as const }));
    const coach = new HybridChessCoach({
      ai: null,
      isOnline: () => true,
      onDeviceApiAvailable: () => false,
      onDeviceReady: async () => false,
      modelFactory: factory,
    });
    coach.setServiceStartup(startup.promise);

    const responsePromise = coach.explainMove(SAMPLE_MOVE_INPUT);
    await Promise.resolve();
    coach.setAI({} as AI);
    coach.setCloudReadiness(checkCloudReadiness);
    coach.updatePolicy({
      ...DEFAULT_RUNTIME_POLICY,
      hybridInferenceMode: "only_on_device",
    });
    startup.resolve();

    const response = await responsePromise;
    expect(response.inferenceSource).toBe("deterministic_fallback");
    // The SDK may create a local-only model attempt; it must not check App
    // Check or dispatch a cloud request under the updated Remote Config.
    expect(factory).toHaveBeenCalledTimes(1);
    expect(factory.mock.calls[0]?.[1]).toMatchObject({ mode: "only_on_device" });
    expect(checkCloudReadiness).not.toHaveBeenCalled();
  });

  it("aborts a pending startup wait with the caller's signal", async () => {
    const startup = deferred<void>();
    const factory = vi.fn();
    const coach = new HybridChessCoach({
      ai: null,
      isOnline: () => true,
      onDeviceApiAvailable: () => false,
      modelFactory: factory,
    });
    coach.setServiceStartup(startup.promise);
    const controller = new AbortController();

    const responsePromise = coach.explainMove({
      ...SAMPLE_MOVE_INPUT,
      signal: controller.signal,
    });
    await Promise.resolve();
    controller.abort();

    await expect(responsePromise).rejects.toMatchObject({ name: "AbortError" });
    expect(factory).not.toHaveBeenCalled();
  });
});
