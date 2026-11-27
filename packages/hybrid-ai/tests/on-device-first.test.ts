import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InferenceMode, InferenceSource } from "firebase/ai";
import {
  buildDeepReviewPrompt,
  buildScoutingReportPrompt,
  DEEP_REVIEW_SYSTEM_INSTRUCTION,
  ON_DEVICE_TOKEN_BUDGET,
  promptFitsOnDevice,
  SCOUTING_REPORT_MAX_OUTPUT_TOKENS,
  SCOUTING_REPORT_SYSTEM_INSTRUCTION,
  setLogSink,
} from "../src/index.js";
import {
  GOOD_REVIEW_ANSWER,
  ratedClubTwin,
  SAMPLE_SCOUTING_ANSWER,
  REVIEW,
  scriptedCoach,
} from "./fixtures.js";

beforeEach(() => {
  setLogSink(() => undefined);
});

afterEach(() => {
  setLogSink(null);
});

const nanoReady = { onDeviceReady: async () => true };

describe("Gemini Nano answers first when it is downloaded and the prompt fits", () => {
  it("asks Gemini Nano first for a scouting report, with the deep cloud model as backup", async () => {
    const { coach, calls } = scriptedCoach(
      [{ reply: SAMPLE_SCOUTING_ANSWER, source: InferenceSource.ON_DEVICE }],
      undefined,
      nanoReady,
    );
    const report = await coach.generateScoutingReport(ratedClubTwin);

    expect(calls.map((c) => [c.mode, c.inCloudParams?.model])).toEqual([
      [InferenceMode.PREFER_ON_DEVICE, "gemini-4-hydrogen"],
    ]);
    expect(report.inferenceSource).toBe("on_device");
    expect(report.modelId).toBeNull();
    expect(report.modelLabel).toBe("Gemini Nano (on device)");
    expect(report.requestedMode).toBe("prefer_on_device");
    expect(report.fallbackReason).toBeUndefined();
  });

  it("asks the deep cloud model when Gemini Nano fails, and says so", async () => {
    const { coach, calls } = scriptedCoach(
      [{ error: new Error("The model process crashed.") }, { reply: SAMPLE_SCOUTING_ANSWER }],
      undefined,
      nanoReady,
    );
    const report = await coach.generateScoutingReport(ratedClubTwin);

    expect(calls.map((c) => [c.mode, c.inCloudParams?.model])).toEqual([
      [InferenceMode.PREFER_ON_DEVICE, "gemini-4-hydrogen"],
      [InferenceMode.ONLY_IN_CLOUD, "gemini-4-hydrogen"],
    ]);
    expect(report.inferenceSource).toBe("in_cloud");
    expect(report.fallbackReason).toBe(
      "Gemini Nano could not answer (The model process crashed). gemini-4-hydrogen answered instead.",
    );
  });

  it("asks the cloud first when Gemini Nano is not downloaded, or when the mode is not Auto", async () => {
    const notReady = scriptedCoach([{ reply: SAMPLE_SCOUTING_ANSWER }], undefined, {
      onDeviceReady: async () => false,
    });
    await notReady.coach.generateScoutingReport(ratedClubTwin);
    expect(notReady.calls[0].mode).toBe(InferenceMode.PREFER_IN_CLOUD);

    const cloudMode = scriptedCoach([{ reply: SAMPLE_SCOUTING_ANSWER }], undefined, {
      ...nanoReady,
      modeOverride: "prefer_in_cloud",
    });
    await cloudMode.coach.generateScoutingReport(ratedClubTwin);
    expect(cloudMode.calls[0].mode).toBe(InferenceMode.PREFER_IN_CLOUD);

    const noApi = scriptedCoach([{ reply: SAMPLE_SCOUTING_ANSWER }], undefined, {
      ...nanoReady,
      onDeviceApiAvailable: () => false,
    });
    await noApi.coach.generateScoutingReport(ratedClubTwin);
    expect(noApi.calls[0].mode).toBe(InferenceMode.PREFER_IN_CLOUD);
  });

  it("asks Gemini Nano first for a study plan that fits, and the cloud for one that does not", async () => {
    const fits = scriptedCoach([{ reply: GOOD_REVIEW_ANSWER, source: InferenceSource.ON_DEVICE }], undefined, nanoReady);
    const plan = await fits.coach.generateDeepGameReview(REVIEW);
    expect(fits.calls[0].mode).toBe(InferenceMode.PREFER_ON_DEVICE);
    expect(plan.inferenceSource).toBe("on_device");

    expect(buildDeepReviewPrompt({ ...REVIEW, title: "Private club ".repeat(500) })).toBe(buildDeepReviewPrompt(REVIEW));
    // Even if an older review stored a whole annotated line in one entry, routing respects its size.
    const longGame = { ...REVIEW, criticalMoments: REVIEW.plies.map(moment => ({
      ...moment, pvSan: ["e4 e5 Nf3 Nc6 ".repeat(700)],
    })) };
    expect(
      promptFitsOnDevice({
        systemInstruction: DEEP_REVIEW_SYSTEM_INSTRUCTION,
        prompt: buildDeepReviewPrompt(longGame),
        maxOutputTokens: 700,
      }),
    ).toBe(false);
    const tooLong = scriptedCoach([{ reply: GOOD_REVIEW_ANSWER }], undefined, nanoReady);
    await tooLong.coach.generateDeepGameReview(longGame);
    expect(tooLong.calls[0].mode).toBe(InferenceMode.PREFER_IN_CLOUD);
  });

  it("fits the scouting request inside the on-device budget with room to spare", () => {
    const request = {
      systemInstruction: SCOUTING_REPORT_SYSTEM_INSTRUCTION,
      prompt: buildScoutingReportPrompt(ratedClubTwin),
      maxOutputTokens: SCOUTING_REPORT_MAX_OUTPUT_TOKENS,
    };
    expect(promptFitsOnDevice(request)).toBe(true);
    expect(ON_DEVICE_TOKEN_BUDGET).toBe(2_048);
  });
});

describe("Who will write the Live Coach answer", () => {
  it("names Gemini Nano when it is downloaded, the routed cloud model when it is not", async () => {
    const withNano = scriptedCoach([], undefined, nanoReady).coach;
    expect(await withNano.expectedAnswerer("in_game_feedback")).toBe("Gemini Nano");
    const withoutNano = scriptedCoach([], undefined, { onDeviceReady: async () => false }).coach;
    expect(await withoutNano.expectedAnswerer("in_game_feedback")).toBe("gemini-3.5-flash-lite");
  });

  it("names nobody when no model can be asked: Simulate offline without Gemini Nano", async () => {
    const offline = scriptedCoach([], undefined, {
      cloudBlock: () => "simulated_offline",
      onDeviceReady: async () => false,
    }).coach;
    expect(await offline.expectedAnswerer("in_game_feedback")).toBeNull();
    const offlineWithNano = scriptedCoach([], undefined, {
      cloudBlock: () => "simulated_offline",
      onDeviceReady: async () => true,
    }).coach;
    expect(await offlineWithNano.expectedAnswerer("in_game_feedback")).toBe("Gemini Nano");
  });
});
