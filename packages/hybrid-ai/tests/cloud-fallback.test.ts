import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AIError, AIErrorCode, InferenceMode } from "firebase/ai";
import {
  buildDeterministicDeepReviewFallback,
  buildDeterministicScoutingFallback,
  buildHybridModelParams,
  describeIncompleteAnswer,
  describeModelFailure,
  describeRejection,
  failedAttemptPlace,
  MOVE_COACH_JSON_SCHEMA,
  MOVE_COACH_SCHEMA,
  parseScoutingReportStructuredOutput,
  plainScoutingAnswer,
  setLogSink,
  verifyScoutingReportGrounding,
} from "../src/index.js";
import {
  clubTwin,
  fetchError,
  GOOD_LIVE_TEACHING_SELECTION,
  GOOD_REVIEW_ANSWER,
  ratedClubTwin,
  SAMPLE_SCOUTING_ANSWER,
  REVIEW,
  scriptedCoach,
  WEAK_MOVE,
} from "./fixtures.js";

beforeEach(() => {
  setLogSink(() => undefined);
});

afterEach(() => {
  setLogSink(null);
});

describe("Thinking models get room to answer", () => {
  it("asks gemini-4-hydrogen for LOW thinking with output room on top of the answer budget", () => {
    const deep = buildHybridModelParams({
      mode: InferenceMode.PREFER_IN_CLOUD,
      cloudModel: "gemini-4-hydrogen",
      systemInstruction: "Be grounded.",
      maxOutputTokens: 560,
      responseSchema: MOVE_COACH_SCHEMA,
      responseConstraint: MOVE_COACH_JSON_SCHEMA,
    });
    const deepConfig = deep.inCloudParams?.generationConfig;
    expect(deepConfig?.thinkingConfig).toEqual({ thinkingLevel: "LOW" });
    // 560 tokens were all spent on thoughts in a live call, so the answer needs more room.
    expect(deepConfig?.maxOutputTokens).toBeGreaterThanOrEqual(560 + 2048);
    expect(deepConfig?.temperature).toBeUndefined();

    const fast = buildHybridModelParams({
      mode: InferenceMode.PREFER_ON_DEVICE,
      cloudModel: "gemini-3.5-flash-lite",
      systemInstruction: "Be grounded.",
      maxOutputTokens: 240,
      responseSchema: MOVE_COACH_SCHEMA,
      responseConstraint: MOVE_COACH_JSON_SCHEMA,
    });
    expect(fast.inCloudParams?.generationConfig?.thinkingConfig).toBeUndefined();
    expect(fast.inCloudParams?.generationConfig?.maxOutputTokens).toBe(240);
  });
});

describe("Cut-off or partial answers are never shown as the model's", () => {
  it("treats an empty MAX_TOKENS reply from the deep model as a failure and asks the fast model", async () => {
    const { coach, calls, telemetry } = scriptedCoach([
      { reply: "", finishReason: "MAX_TOKENS" },
      { reply: SAMPLE_SCOUTING_ANSWER },
    ]);
    const report = await coach.generateScoutingReport(ratedClubTwin);

    expect(calls.map((c) => [c.mode, c.inCloudParams?.model])).toEqual([
      [InferenceMode.PREFER_IN_CLOUD, "gemini-4-hydrogen"],
      [InferenceMode.ONLY_IN_CLOUD, "gemini-3.5-flash-lite"],
    ]);
    expect(report.inferenceSource).toBe("in_cloud");
    expect(report.modelId).toBe("gemini-3.5-flash-lite");
    expect(report.headline).toBe("Sample 1650-level opponent report");
    expect(report.fallbackReason).toBe(
      "gemini-4-hydrogen used its whole output limit before writing an answer. gemini-3.5-flash-lite answered instead.",
    );
    expect(telemetry.list()[0]).toMatchObject({
      source: "in_cloud",
      modelId: "gemini-3.5-flash-lite",
      fallbackReason: report.fallbackReason,
    });
  });

  it("serves the offline report, labelled as such, when every cloud reply is partial", async () => {
    const partial = JSON.stringify({ headline: "Club", styleSummary: "Solid." });
    const { coach } = scriptedCoach([{ reply: partial }, { reply: partial }]);
    const report = await coach.generateScoutingReport(clubTwin);

    expect(report.inferenceSource).toBe("deterministic_fallback");
    expect(report.modelId).toBeNull();
    expect(report.modelLabel).toBe("Offline coach (no AI)");
    expect(report).toMatchObject(buildDeterministicScoutingFallback(clubTwin));
    expect(report.fallbackReason).toBe(
      "gemini-4-hydrogen returned an incomplete answer (missing keyOpenings, weaknessToTarget, gamePlan). " +
        "gemini-3.5-flash-lite returned an incomplete answer (missing keyOpenings, weaknessToTarget, gamePlan). " +
        "The offline coach answered.",
    );
  });
});

describe("Cloud fallback chain", () => {
  it("answers a scouting report with the fast model when the deep model is busy", async () => {
    const { coach, calls } = scriptedCoach([
      {
        error: fetchError(
          500,
          "This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.",
        ),
      },
      { reply: SAMPLE_SCOUTING_ANSWER },
    ]);
    const report = await coach.generateScoutingReport(ratedClubTwin);
    expect(calls[1].inCloudParams?.model).toBe("gemini-3.5-flash-lite");
    expect(report.inferenceSource).toBe("in_cloud");
    expect(report.modelId).toBe("gemini-3.5-flash-lite");
    expect(report.modelLabel).toBe("gemini-3.5-flash-lite (cloud scouting)");
    expect(report.fallbackReason).toBe(
      "gemini-4-hydrogen is overloaded right now (500). gemini-3.5-flash-lite answered instead.",
    );
  });

  it("answers a long game's review with the fast model when the deep model is over quota", async () => {
    const { coach, calls } = scriptedCoach([
      { error: fetchError(429, "You exceeded your current quota.", "1.28s") },
      { reply: GOOD_REVIEW_ANSWER },
    ]);
    const review = await coach.generateDeepGameReview(REVIEW);
    expect(calls[0].inCloudParams?.model).toBe("gemini-4-hydrogen");
    expect(calls[1].inCloudParams?.model).toBe("gemini-3.5-flash-lite");
    expect(review.inferenceSource).toBe("in_cloud");
    expect(review.modelId).toBe("gemini-3.5-flash-lite");
    expect(review.executiveSummary).toBe("Black's Bg4 let White win time with dxe5.");
    expect(review.fallbackReason).toContain("gemini-4-hydrogen is over its request quota (429).");
  });

  it("tells exactly why each step failed when no model answers", async () => {
    const { coach, telemetry } = scriptedCoach([
      { error: fetchError(500, "This model is currently experiencing high demand.") },
      { error: fetchError(429, "You exceeded your current quota.", "40s") },
    ]);
    const review = await coach.generateDeepGameReview(REVIEW);
    expect(review.inferenceSource).toBe("deterministic_fallback");
    expect(review).toMatchObject(buildDeterministicDeepReviewFallback(REVIEW));
    expect(review.fallbackReason).toBe(
      "gemini-4-hydrogen is overloaded right now (500). gemini-3.5-flash-lite is over its request quota (429). The offline coach answered.",
    );
    const [entry] = telemetry.list();
    expect(entry).toMatchObject({
      source: "deterministic_fallback",
      modelSource: null,
      fallbackReason: review.fallbackReason,
    });
  });

  it("asks the cloud when Gemini Nano is reported ready but cannot start a session", async () => {
    const { coach, calls } = scriptedCoach([
      { error: new DOMException("The service is unable to create new session.", "NotSupportedError") },
      { reply: GOOD_LIVE_TEACHING_SELECTION },
    ]);
    const answer = await coach.explainInGameFeedback(WEAK_MOVE);
    expect(calls.map((c) => [c.mode, c.inCloudParams?.model])).toEqual([
      [InferenceMode.PREFER_ON_DEVICE, "gemini-3.5-flash-lite"],
      [InferenceMode.ONLY_IN_CLOUD, "gemini-3.5-flash-lite"],
    ]);
    expect(answer.inferenceSource).toBe("in_cloud");
    expect(answer.modelId).toBe("gemini-3.5-flash-lite");
    expect(answer.fallbackReason).toBe(
      "Gemini Nano could not answer (The service is unable to create new session). gemini-3.5-flash-lite answered instead.",
    );
  });

  it("asks a busy fast model again after about 1.5 s", async () => {
    const { coach, calls, waits } = scriptedCoach([
      { error: fetchError(503, "The service is currently unavailable.") },
      { reply: GOOD_LIVE_TEACHING_SELECTION },
    ]);
    const answer = await coach.explainInGameFeedback(WEAK_MOVE);
    expect(calls).toHaveLength(2);
    expect(waits).toEqual([1500]);
    expect(answer.inferenceSource).toBe("in_cloud");
    expect(answer.fallbackReason).toBe(
      "gemini-3.5-flash-lite is overloaded right now (503). gemini-3.5-flash-lite answered on try 2.",
    );
  });

  it("does not retry when App Check rejects the request", async () => {
    const { coach, calls } = scriptedCoach([
      { error: fetchError(403, "Firebase App Check token is invalid.") },
    ]);
    const answer = await coach.explainInGameFeedback(WEAK_MOVE);
    expect(calls).toHaveLength(1);
    expect(answer.inferenceSource).toBe("deterministic_fallback");
    expect(answer.fallbackReason).toBe(
      "App Check rejected the request to gemini-3.5-flash-lite (403). The offline coach answered.",
    );
  });

  it("treats an SDK timeout as a failure instead of a cancellation", async () => {
    const { coach } = scriptedCoach([
      { error: new DOMException("Timeout has expired.", "AbortError") },
      { reply: SAMPLE_SCOUTING_ANSWER },
    ]);
    const report = await coach.generateScoutingReport(ratedClubTwin);
    expect(report.modelId).toBe("gemini-3.5-flash-lite");
    expect(report.fallbackReason).toContain("gemini-4-hydrogen took too long to answer.");
  });

  it("stops at once when the caller cancels", async () => {
    const controller = new AbortController();
    const { coach, calls } = scriptedCoach([
      { error: new DOMException("Aborted", "AbortError") },
      { reply: SAMPLE_SCOUTING_ANSWER },
    ]);
    controller.abort();
    await expect(coach.generateScoutingReport(clubTwin, controller.signal)).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });

  it("never calls the cloud in on-device-only mode", async () => {
    const { coach, calls } = scriptedCoach([
      { error: new AIError(AIErrorCode.UNSUPPORTED, "Inference mode is ONLY_ON_DEVICE, but an on-device model is not available.") },
    ]);
    coach.setModeOverride("only_on_device");
    const answer = await coach.explainInGameFeedback(WEAK_MOVE);
    expect(calls).toHaveLength(1);
    expect(calls[0].mode).toBe(InferenceMode.ONLY_ON_DEVICE);
    expect(answer.inferenceSource).toBe("deterministic_fallback");
    expect(answer.fallbackReason).toContain("Gemini Nano could not answer");
  });
});

describe("Each feature is checked against what it can verify", () => {
  it("accepts a grounded scouting answer that names the opponent's own opening moves", () => {
    const parsed = parseScoutingReportStructuredOutput(
      SAMPLE_SCOUTING_ANSWER,
      buildDeterministicScoutingFallback(ratedClubTwin),
    );
    expect(parsed.missingFields).toEqual([]);
    // As in the app, the check runs on the answer after its style scores read "out of 100".
    const shown = plainScoutingAnswer(parsed.payload, ratedClubTwin);
    expect(verifyScoutingReportGrounding(shown, ratedClubTwin)).toEqual({
      passed: true,
      flaggedMoves: [],
      contradictions: [],
      checkedFigures: true,
    });
  });

  it("says in plain English which moves or numbers a rejected answer invented", async () => {
    const invented = JSON.stringify({
      headline: "Club (1650 Elo)",
      styleSummary: "Across 4 games Club plays solidly.",
      keyOpenings: "Answers 1. e4 with 1...b6 and 2...Ba6.",
      weaknessToTarget: "Rated 2100 Elo in blitz.",
      gamePlan: ["Play Qh5.", "Trade queens.", "Push pawns."],
    });
    const { coach, telemetry } = scriptedCoach([{ reply: invented }]);
    const report = await coach.generateScoutingReport(ratedClubTwin);
    expect(report.inferenceSource).toBe("deterministic_fallback");
    expect(report.rejectedModelAnswer?.source).toBe("in_cloud");
    expect(report.fallbackReason).toBe(
      "Cloud answer rejected: named moves not in the opponent's imported games (b6, Ba6, Qh5) and cited numbers not in the opponent's imported games (2100 Elo). The offline coach answered.",
    );
    expect(telemetry.list()[0]).toMatchObject({
      rejected: true,
      modelSource: "in_cloud",
      modelId: "gemini-4-hydrogen",
    });
  });

  it("names the evidence each feature uses", () => {
    expect(describeRejection("in_cloud", "in_game_feedback", ["Qxf7"])).toBe(
      "Cloud answer rejected: named a move not in the checked facts for this move (Qxf7).",
    );
    expect(describeRejection("on_device", "deep_review", ["Nf6", "Bb5"])).toBe(
      "On-device answer rejected: named moves not in this game or the engine's review (Nf6, Bb5).",
    );
  });
});

describe("Plain-English failure reasons", () => {
  it("maps SDK errors to short reasons", () => {
    expect(describeModelFailure(fetchError(404, "Model not found."), "in_cloud", "gemini-9").reason).toBe(
      "gemini-9 is not available to this project (404).",
    );
    expect(
      describeModelFailure(
        fetchError(400, "Thinking level MINIMAL is not supported for this model. Please retry."),
        "in_cloud",
        "gemini-4-hydrogen",
      ).reason,
    ).toBe(
      "gemini-4-hydrogen rejected the request (400: Thinking level MINIMAL is not supported for this model).",
    );
    expect(
      describeModelFailure(
        new AIError(AIErrorCode.ERROR, "Error fetching from https://x: Failed to fetch"),
        "in_cloud",
        "gemini-3.5-flash-lite",
      ).reason,
    ).toBe("Could not reach the cloud (network error).");
    expect(
      describeModelFailure(
        new AIError(AIErrorCode.API_NOT_ENABLED, "The Firebase AI SDK requires the Firebase AI API."),
        "in_cloud",
        "gemini-3.5-flash-lite",
      ).tryAnotherModel,
    ).toBe(false);
    expect(describeModelFailure(fetchError(429, "Quota.", "1.5s"), "in_cloud", "m").retrySameAfterMs).toBe(1500);
    // The live free-tier error for gemini-4-hydrogen on 25.11.2026 (20 requests per day).
    const daily = new AIError(AIErrorCode.FETCH_ERROR, "[429 ] You exceeded your current quota.", {
      status: 429,
      errorDetails: [
        {
          "@type": "type.googleapis.com/google.rpc.QuotaFailure",
          violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier", quotaValue: "20" }],
        },
        { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "72055s" },
      ],
    });
    expect(describeModelFailure(daily, "in_cloud", "gemini-4-hydrogen")).toMatchObject({
      reason: "gemini-4-hydrogen is over its daily request quota (429).",
      tryAnotherModel: true,
      retrySameAfterMs: null,
    });
    expect(describeModelFailure(fetchError(429, "Quota.", "40s"), "in_cloud", "m").retrySameAfterMs).toBeNull();
  });

  it("tells where a hybrid attempt failed", () => {
    expect(failedAttemptPlace(fetchError(500, "Busy."), "prefer_on_device")).toBe("in_cloud");
    expect(failedAttemptPlace(new DOMException("No session", "NotSupportedError"), "prefer_on_device")).toBe("on_device");
    expect(failedAttemptPlace(new Error("anything"), "only_in_cloud")).toBe("in_cloud");
  });

  it("describes cut-off and empty replies", () => {
    expect(describeIncompleteAnswer("in_cloud", "m", ["gamePlan"], 5, "MAX_TOKENS").reason).toBe(
      "m hit its output limit before finishing (missing gamePlan).",
    );
    expect(describeIncompleteAnswer("on_device", "m", ["a", "b", "c"], 3, "STOP").reason).toBe(
      "Gemini Nano returned an empty answer (STOP).",
    );
  });
});
