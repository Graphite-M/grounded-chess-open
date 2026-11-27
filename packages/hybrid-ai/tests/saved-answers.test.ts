import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InferenceMode, InferenceSource } from "firebase/ai";
import {
  buildAiCacheRequest,
  buildDeterministicScoutingFallback,
  describeAnswerSource,
  GroundedSyncStore,
  liveTeachingCacheFacts,
  LIVE_TEACHING_SYSTEM_INSTRUCTION,
  LOCAL_AI_CACHE_LIMIT,
  MemoryAiAnswerCache,
  parseScoutingReportStructuredOutput,
  plainScoutingAnswer,
  scoutingPromptFacts,
  SCOUTING_REPORT_SYSTEM_INSTRUCTION,
  setLogSink,
  SyncStoreAiAnswerCache,
  type AiAnswerCache,
  type CachedAiAnswer,
  type OpponentTwinProfile,
} from "../src/index.js";
import {
  clubTwin,
  fetchError,
  GOOD_LIVE_TEACHING_SELECTION,
  ratedClubTwin,
  SAMPLE_SCOUTING_ANSWER,
  scriptedCoach,
  WEAK_MOVE,
} from "./fixtures.js";

const NOV_25 = Date.UTC(2026, 10, 25, 12, 0, 0);
// Midday UTC, so the local date is the same in every timezone the tests run in.
const NOW = Date.UTC(2026, 10, 26, 12, 0, 0);
const now = () => NOW;

/** A scouting answer that names a rating and a move the Club twin never had. */
const FABRICATED_SCOUTING_ANSWER = JSON.stringify({
  headline: "2400 Elo attacker",
  styleSummary: "Plays Qh7# whenever possible.",
  keyOpenings: "Strange lines.",
  weaknessToTarget: "None.",
  gamePlan: ["Play Qh7#."],
});

beforeEach(() => {
  setLogSink(() => undefined);
});

afterEach(() => {
  setLogSink(null);
});

async function savedScouting(
  options: { twin?: OpponentTwinProfile; reply?: string; modelId?: string; savedAt?: number } = {},
): Promise<CachedAiAnswer> {
  const request = await buildAiCacheRequest({
    task: "scouting_report",
    systemInstruction: SCOUTING_REPORT_SYSTEM_INSTRUCTION,
    facts: scoutingPromptFacts(options.twin ?? ratedClubTwin),
  });
  return {
    ...request,
    modelId: options.modelId ?? "gemini-3.5-flash-lite",
    source: "in_cloud",
    payload: JSON.parse(options.reply ?? SAMPLE_SCOUTING_ANSWER) as CachedAiAnswer["payload"],
    savedAt: options.savedAt ?? NOV_25,
    schemaVersion: 1,
  };
}

/** Both cloud models fail without a retry: over quota, then a rejected request. */
const BOTH_MODELS_FAIL = [
  { error: fetchError(429, "Resource has been exhausted.") },
  { error: fetchError(400, "Request contains an invalid argument.") },
];
const BOTH_MODELS_FAIL_NOTE =
  "gemini-4-hydrogen is over its request quota (429). " +
  "gemini-3.5-flash-lite rejected the request (400: Request contains an invalid argument).";

describe("Primary → Fallback → saved answer → offline coach", () => {
  it("does not reuse a built-in agent report cached with the retired Lichess-fit claims", async () => {
    const currentFacts = scoutingPromptFacts(clubTwin);
    const legacyRequest = await buildAiCacheRequest({
      task: "scouting_report",
      systemInstruction:
        "You are Grounded Chess Coach writing a short pre-game scouting report. Use only the rating, game counts, percentages, openings and moves in the prompt; never invent others. Style scores are out of 100, not percentages. Plain chess English. Output JSON matching the schema.",
      facts: {
        kind: "agent",
        opponent: "Club",
        level: "Club",
        fittedRating: 1650,
        blunderPct: 9,
        openings: currentFacts.kind === "agent" ? currentFacts.openings : [],
      },
    });
    const oldAnswer: CachedAiAnswer = {
      ...legacyRequest,
      modelId: "gemini-3.5-flash-lite",
      source: "in_cloud",
      payload: {
        headline: "Club, about 1650 Elo",
        styleSummary: "It plays like Lichess blitz players rated about 1650.",
        keyOpenings: "The Ruy Lopez.",
        weaknessToTarget: "It blunders on about 9% of moves.",
        gamePlan: ["Prepare for the Ruy Lopez.", "Keep it tactical.", "Watch for mistakes."],
      },
      savedAt: NOV_25,
      schemaVersion: 1,
    };
    const cache = new MemoryAiAnswerCache({ user: [oldAnswer] });
    const { coach } = scriptedCoach(BOTH_MODELS_FAIL, undefined, { answerCache: cache, now });
    const report = await coach.generateScoutingReport(clubTwin);

    expect(cache.lookups[0]?.requestId).not.toBe(legacyRequest.requestId);
    expect(report.inferenceSource).toBe("deterministic_fallback");
    expect(report.savedAnswer).toBeNull();
    expect(report.styleSummary).toBe(buildDeterministicScoutingFallback(clubTwin).styleSummary);
  });

  it("looks up a saved answer only after the routed and the fallback model failed, and labels it as saved", async () => {
    const cache = new MemoryAiAnswerCache({ user: [await savedScouting()] });
    const modelCallsAtLookup: number[] = [];
    const watched: AiAnswerCache = {
      find: (requestId, options) => {
        modelCallsAtLookup.push(calls.length);
        return cache.find(requestId, options);
      },
      save: (entry) => cache.save(entry),
    };
    const { coach, calls, telemetry } = scriptedCoach(BOTH_MODELS_FAIL, undefined, {
      answerCache: watched,
      now,
    });
    const report = await coach.generateScoutingReport(ratedClubTwin);

    expect(calls.map((c) => [c.mode, c.inCloudParams?.model])).toEqual([
      [InferenceMode.PREFER_IN_CLOUD, "gemini-4-hydrogen"],
      [InferenceMode.ONLY_IN_CLOUD, "gemini-3.5-flash-lite"],
    ]);
    expect(modelCallsAtLookup).toEqual([2]);
    expect(cache.lookups).toEqual([{ requestId: (await savedScouting()).requestId, localOnly: false }]);

    expect(report.headline).toBe("Sample 1650-level opponent report");
    expect(report.inferenceSource).toBe("in_cloud");
    expect(report.modelId).toBe("gemini-3.5-flash-lite");
    expect(report.savedAnswer).toEqual({ savedAt: NOV_25, modelId: "gemini-3.5-flash-lite", layer: "user" });
    expect(report.groundedCheck.passed).toBe(true);
    expect(report.modelLabel).toBe("gemini-3.5-flash-lite (cloud scouting) · saved answer (25 Nov)");
    expect(describeAnswerSource(report, NOW)).toBe("Cloud · gemini-3.5-flash-lite · saved answer (25 Nov)");
    expect(report.fallbackReason).toBe(
      `${BOTH_MODELS_FAIL_NOTE} No checked answer came back, so a saved answer from gemini-3.5-flash-lite (25 Nov) is shown.`,
    );

    // No model produced it now: it is not counted as a cloud answer, a latency or a pass.
    const [entry] = telemetry.list();
    expect(entry).toMatchObject({
      source: "in_cloud",
      modelSource: null,
      rejected: false,
      savedAnswer: report.savedAnswer,
      fallbackReason: report.fallbackReason,
    });
    expect(telemetry.getSummary()).toMatchObject({ inCloudCalls: 0, avgLatencyMs: null, moveCheckPassRate: null });

    // A saved answer is never saved again.
    await coach.flushSavedAnswers();
    expect(cache.saved).toHaveLength(1);
  });

  it("answers from the offline coach, and says so, when there is no saved answer", async () => {
    const cache = new MemoryAiAnswerCache();
    const { coach } = scriptedCoach(BOTH_MODELS_FAIL, undefined, { answerCache: cache, now });
    const report = await coach.generateScoutingReport(ratedClubTwin);

    expect(report.inferenceSource).toBe("deterministic_fallback");
    expect(report.savedAnswer).toBeNull();
    expect(report.fallbackReason).toBe(
      `${BOTH_MODELS_FAIL_NOTE} No saved answer for this request. The offline coach answered.`,
    );
  });

  it("never shows a saved answer that fails the check against the current request", async () => {
    const cache = new MemoryAiAnswerCache({
      user: [await savedScouting({ reply: FABRICATED_SCOUTING_ANSWER })],
    });
    const { coach } = scriptedCoach(BOTH_MODELS_FAIL, undefined, { answerCache: cache, now });
    const report = await coach.generateScoutingReport(ratedClubTwin);

    expect(report.inferenceSource).toBe("deterministic_fallback");
    expect(report.headline).not.toContain("2400");
    expect(report.fallbackReason).toBe(
      `${BOTH_MODELS_FAIL_NOTE} A saved answer failed the check against the opponent's imported games, so it was not shown. The offline coach answered.`,
    );
  });

  it("rechecks older scouting answers against average length and opening facts", async () => {
    const oldAnswer = await savedScouting({
      savedAt: NOV_25,
      reply: JSON.stringify({
        headline: "Solid Positional 1650 Elo Opponent Scouting Report",
        styleSummary: "The average game lasts 2.0 moves. He often chooses the French Defense.",
        keyOpenings: "The player chooses the Ruy Lopez as Black, scoring 50%.",
        weaknessToTarget: "Watch for loose pieces.",
        gamePlan: ["Prepare the French Defense.", "Meet the Ruy Lopez as Black."],
      }),
    });
    const { coach } = scriptedCoach(BOTH_MODELS_FAIL, undefined, {
      answerCache: new MemoryAiAnswerCache({ user: [oldAnswer] }),
      now,
    });
    const report = await coach.generateScoutingReport(ratedClubTwin);

    expect(report.inferenceSource).toBe("deterministic_fallback");
    expect(report.savedAnswer).toBeNull();
    expect(report.fallbackReason).toContain(
      "A saved answer failed the check against the opponent's imported games, so it was not shown.",
    );
    expect(report.styleSummary).toBe(buildDeterministicScoutingFallback(ratedClubTwin).styleSummary);
  });

  it("gives the lookup its own short deadline", async () => {
    const stuck: AiAnswerCache = {
      find: () => new Promise(() => undefined),
      save: async () => undefined,
    };
    const { coach } = scriptedCoach(BOTH_MODELS_FAIL, undefined, {
      answerCache: stuck,
      savedAnswerLookupMs: 20,
      now,
    });
    const report = await coach.generateScoutingReport(ratedClubTwin);
    expect(report.inferenceSource).toBe("deterministic_fallback");
    expect(report.fallbackReason).toBe(
      `${BOTH_MODELS_FAIL_NOTE} Saved answers could not be read in time. The offline coach answered.`,
    );
  });

  it("explains a rejected fresh reply before showing the saved answer", async () => {
    const cache = new MemoryAiAnswerCache({ user: [await savedScouting()] });
    const { coach, telemetry } = scriptedCoach([{ reply: FABRICATED_SCOUTING_ANSWER }], undefined, {
      answerCache: cache,
      now,
    });
    const report = await coach.generateScoutingReport(ratedClubTwin);

    expect(report.savedAnswer?.layer).toBe("user");
    expect(report.rejectedModelAnswer?.flaggedMoves).toEqual(expect.arrayContaining(["Qh7#"]));
    expect(report.fallbackReason).toBe(
      "Cloud answer rejected: named a move not in the opponent's imported games (Qh7#) and cited numbers not in the opponent's imported games (2400 Elo). " +
        "No checked answer came back, so a saved answer from gemini-3.5-flash-lite (25 Nov) is shown.",
    );
    // The rejected reply still counts as a model answer that failed the check.
    expect(telemetry.list()[0]).toMatchObject({ modelSource: "in_cloud", rejected: true, groundedPassed: false });
    await coach.flushSavedAnswers();
    expect(cache.saved).toHaveLength(1);
  });

  it("uses the shared demo answers after this account's own, and says which it used", async () => {
    const own = await savedScouting({ savedAt: NOV_25 - 86_400_000, modelId: "gemini-3.8-flash" });
    const demo = await savedScouting({ savedAt: NOV_25 });
    const both = scriptedCoach(BOTH_MODELS_FAIL, undefined, {
      answerCache: new MemoryAiAnswerCache({ user: [own], shared: [demo] }),
      now,
    });
    const fromOwn = await both.coach.generateScoutingReport(ratedClubTwin);
    expect(fromOwn.savedAnswer).toEqual({ savedAt: own.savedAt, modelId: "gemini-3.8-flash", layer: "user" });

    const demoOnly = scriptedCoach(BOTH_MODELS_FAIL, undefined, {
      answerCache: new MemoryAiAnswerCache({ shared: [demo] }),
      now,
    });
    const fromDemo = await demoOnly.coach.generateScoutingReport(ratedClubTwin);
    expect(fromDemo.savedAnswer?.layer).toBe("public");
    expect(fromDemo.fallbackReason).toBe(
      `${BOTH_MODELS_FAIL_NOTE} No checked answer came back, so a saved demo answer from gemini-3.5-flash-lite (25 Nov) is shown.`,
    );
  });

  it("reads only saved answers already on this device while Simulate offline is on", async () => {
    const cache = new MemoryAiAnswerCache({ user: [await savedScouting()] });
    const { coach, calls } = scriptedCoach([], undefined, {
      answerCache: cache,
      cloudBlock: () => "simulated_offline",
      onDeviceReady: async () => false,
      now,
    });
    const report = await coach.generateScoutingReport(ratedClubTwin);

    expect(calls).toHaveLength(0);
    expect(cache.lookups[0]?.localOnly).toBe(true);
    expect(report.savedAnswer?.modelId).toBe("gemini-3.5-flash-lite");
    expect(report.fallbackReason).toBe(
      "Simulated offline, so no cloud model was asked. Gemini Nano is not ready on this device. " +
        "No checked answer came back, so a saved answer from gemini-3.5-flash-lite (25 Nov) is shown.",
    );
  });
});

describe("Only verified model answers are saved", () => {
  it("saves a cloud answer under its feature, request hash and model, and never looks up when a model answered", async () => {
    const cache = new MemoryAiAnswerCache();
    const { coach } = scriptedCoach([{ reply: SAMPLE_SCOUTING_ANSWER }], undefined, { answerCache: cache, now });
    const report = await coach.generateScoutingReport(ratedClubTwin);
    await coach.flushSavedAnswers();

    expect(report.savedAnswer).toBeNull();
    expect(cache.lookups).toHaveLength(0);
    const expected = await savedScouting({ modelId: "gemini-4-hydrogen", savedAt: NOW });
    // What is saved is the answer as shown: style scores read "58 out of 100", not "58%".
    const shown = plainScoutingAnswer(
      parseScoutingReportStructuredOutput(SAMPLE_SCOUTING_ANSWER, buildDeterministicScoutingFallback(ratedClubTwin)).payload,
      ratedClubTwin,
    );
    expect(shown.weaknessToTarget).toContain("tactical sharpness of 58 out of 100");
    expect(cache.saved).toEqual([{ ...expected, payload: shown }]);
  });

  it("saves a Gemini Nano answer as gemini-nano, and labels it on device when shown later", async () => {
    const cache = new MemoryAiAnswerCache();
    const first = scriptedCoach(
      [{ reply: GOOD_LIVE_TEACHING_SELECTION, source: InferenceSource.ON_DEVICE }],
      undefined,
      { answerCache: cache, onDeviceReady: async () => true, now },
    );
    await first.coach.explainInGameFeedback(WEAK_MOVE);
    await first.coach.flushSavedAnswers();
    const request = await buildAiCacheRequest({
      task: "in_game_feedback",
      systemInstruction: LIVE_TEACHING_SYSTEM_INSTRUCTION,
      facts: liveTeachingCacheFacts(WEAK_MOVE),
    });
    expect(cache.saved).toMatchObject([{ requestId: request.requestId, modelId: "gemini-nano", source: "on_device" }]);

    const later = scriptedCoach([], undefined, {
      answerCache: cache,
      cloudBlock: () => "offline",
      onDeviceReady: async () => false,
      now: () => NOW + 60_000,
    });
    const answer = await later.coach.explainInGameFeedback(WEAK_MOVE);
    expect(answer.headline).toBe("Compare the engine's choice");
    expect(answer.modelId).toBeNull();
    expect(describeAnswerSource(answer, NOW)).toBe("On device · Gemini Nano · saved answer (26 Nov)");
    expect(answer.fallbackReason).toBe(
      "Offline, so no cloud model was asked. Gemini Nano is not ready on this device. " +
        "No checked answer came back, so a saved answer from Gemini Nano (26 Nov) is shown.",
    );
  });

  it("never saves a rejected or an offline answer", async () => {
    const cache = new MemoryAiAnswerCache();
    const { coach } = scriptedCoach(
      [{ reply: FABRICATED_SCOUTING_ANSWER }],
      undefined,
      { answerCache: cache, now },
    );
    await coach.generateScoutingReport(ratedClubTwin);
    const offline = scriptedCoach(BOTH_MODELS_FAIL, undefined, { answerCache: cache, now });
    await offline.coach.generateScoutingReport(ratedClubTwin);
    await coach.flushSavedAnswers();
    await offline.coach.flushSavedAnswers();
    expect(cache.saved).toHaveLength(0);
  });
});

describe("This account's saved answers on the device", () => {
  function memoryStorage() {
    const map = new Map<string, string>();
    return {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => {
        map.set(key, value);
      },
      map,
    };
  }

  it("keeps saved answers in local storage, skips malformed records and caps the count", async () => {
    const storage = memoryStorage();
    const store = new GroundedSyncStore({ db: null, auth: null, storage });
    const entry = await savedScouting();
    await store.saveAiAnswer(entry);
    expect(await store.findAiAnswers(entry.requestId, { localOnly: true })).toEqual([entry]);

    // A hand-edited record is ignored.
    const key = [...storage.map.keys()].find((k) => k.endsWith(":aiCache")) ?? "";
    const raw = JSON.parse(storage.map.get(key) ?? "{}") as Record<string, unknown>;
    raw[`${entry.requestId}--gemini-4-hydrogen`] = { ...entry, modelId: "gemini-4-hydrogen", payload: { headline: 7 } };
    storage.setItem(key, JSON.stringify(raw));
    expect(await store.findAiAnswers(entry.requestId, { localOnly: true })).toEqual([entry]);

    for (let i = 0; i < LOCAL_AI_CACHE_LIMIT + 5; i++) {
      await store.saveAiAnswer({
        ...(await savedScouting({ twin: { ...ratedClubTwin, gameCount: 100 + i } })),
        savedAt: NOV_25 + i,
      });
    }
    const kept = JSON.parse(storage.map.get(key) ?? "{}") as Record<string, unknown>;
    expect(Object.keys(kept)).toHaveLength(LOCAL_AI_CACHE_LIMIT);
    expect(await store.findAiAnswers(entry.requestId, { localOnly: true })).toEqual([]);
  });

  it("still returns the answers on this device when this account's Firestore read fails or hangs", async () => {
    const store = new GroundedSyncStore({ db: null, auth: null, storage: memoryStorage() });
    const entry = await savedScouting();
    await store.saveAiAnswer(entry);
    store.readFirestoreAiAnswers = () => Promise.reject(new Error("permission-denied"));
    expect(await store.findAiAnswers(entry.requestId, { localOnly: false })).toEqual([entry]);
    store.readFirestoreAiAnswers = () => new Promise(() => undefined);
    expect(await store.findAiAnswers(entry.requestId, { localOnly: false })).toEqual([entry]);
  }, 10_000);

  it("does not let a slow shared layer hold back this account's saved answers", async () => {
    const store = new GroundedSyncStore({ db: null, auth: null, storage: memoryStorage() });
    const entry = await savedScouting();
    await store.saveAiAnswer(entry);
    store.findPublicAiAnswers = () => new Promise(() => undefined);
    const hits = await new SyncStoreAiAnswerCache(() => store, 20).find(entry.requestId, { localOnly: false });
    expect(hits).toEqual([{ entry, layer: "user" }]);
  });

  it("serves the sync store's saved answers to the coach as this account's", async () => {
    const store = new GroundedSyncStore({ db: null, auth: null, storage: memoryStorage() });
    await store.saveAiAnswer(await savedScouting());
    const { coach } = scriptedCoach(BOTH_MODELS_FAIL, undefined, {
      answerCache: new SyncStoreAiAnswerCache(() => store),
      now,
    });
    const report = await coach.generateScoutingReport(ratedClubTwin);
    expect(report.savedAnswer?.layer).toBe("user");
    // Without Firestore there are no shared demo answers to read.
    expect(await store.findPublicAiAnswers((await savedScouting()).requestId, { localOnly: false })).toEqual([]);
  });
});
