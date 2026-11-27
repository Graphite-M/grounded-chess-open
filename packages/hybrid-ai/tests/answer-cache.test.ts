import { describe, expect, it } from "vitest";
import {
  CURATED_OFFLINE_TWINS,
  PRESET_AGENTS,
  trimOpeningBookForSync,
} from "@grounded-chess/chess-core";
import {
  aiCacheDocId,
  aiCacheFeature,
  buildAiCacheRequest,
  canonicalJson,
  deepReviewPromptFacts,
  describeAnswerSource,
  describeLastAnswerSource,
  formatSavedAnswerDate,
  moveExplanationPromptFacts,
  readCachedAiAnswer,
  scoutingPromptFacts,
  SCOUTING_REPORT_SYSTEM_INSTRUCTION,
  TelemetryLog,
  toCachedPayload,
  type CachedAiAnswer,
} from "../src/index.js";
import { clubTwin, ratedClubTwin, REVIEW, SAMPLE_MOVE_INPUT } from "./fixtures.js";

const NOV_25 = Date.UTC(2026, 10, 25, 12, 0, 0);
const NOW = Date.UTC(2026, 10, 26, 9, 0, 0);

function scoutingRequest(twin = clubTwin) {
  return buildAiCacheRequest({
    task: "scouting_report",
    systemInstruction: SCOUTING_REPORT_SYSTEM_INSTRUCTION,
    facts: scoutingPromptFacts(twin),
  });
}

describe("Saved-answer keys are stable", () => {
  it("writes canonical JSON: sorted keys at every level, undefined fields left out", () => {
    expect(canonicalJson({ b: 1, a: { d: [1, "x", null], c: true }, skip: undefined })).toBe(
      '{"a":{"c":true,"d":[1,"x",null]},"b":1}',
    );
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }));
    expect(() => canonicalJson({ score: Number.NaN })).toThrow(/non-finite/);
    expect(() => canonicalJson({ when: new Date(NOV_25) })).toThrow(/plain JSON/);
  });

  it("pins the scouting keys of every preset and historical pack (the shared demo answers use them)", async () => {
    const ids = await Promise.all(
      [...PRESET_AGENTS, ...CURATED_OFFLINE_TWINS].map(async (twin) => [
        twin.id,
        (await scoutingRequest(twin)).requestId,
      ]),
    );
    expect(Object.fromEntries(ids)).toEqual({
      "preset-beginner": "scouting_report--86fc90a3f3b963df439029725aea8daf",
      "preset-casual": "scouting_report--b190e26497494857c4fc6664e6ecd67b",
      "preset-club": "scouting_report--dc788cd14fe1fc1e0bdf898f101f4f30",
      "preset-master": "scouting_report--ccd42f06f0b260867838f4254c295fc1",
      "curated-morphy-1858": "scouting_report--35025886f5c18fa505519f40a66eb772",
      "curated-capablanca-1921": "scouting_report--acfcb455257aaa025cb363d44cfd4c8d",
    });
  });

  it("ignores ids, timestamps, platform and the synced (trimmed) opening book", async () => {
    const base = await scoutingRequest();
    const copy = {
      ...trimOpeningBookForSync(clubTwin, 2),
      id: "users-copy-of-club",
      createdAt: 1_800_000_000_000,
      updatedAt: 1_800_000_000_500,
      platform: "android" as const,
    };
    expect((await scoutingRequest(copy)).requestId).toBe(base.requestId);
  });

  it("changes when anything the model is told changes", async () => {
    // A real player's twin: its game count and style are in the prompt.
    const base = await scoutingRequest(ratedClubTwin);
    const moreGames = await scoutingRequest({ ...ratedClubTwin, gameCount: ratedClubTwin.gameCount + 1 });
    const otherStyle = await scoutingRequest({
      ...ratedClubTwin,
      style: { ...ratedClubTwin.style, aggression: 0.9 },
    });
    expect(moreGames.requestId).not.toBe(base.requestId);
    expect(otherStyle.requestId).not.toBe(base.requestId);
    const otherInstruction = await buildAiCacheRequest({
      task: "scouting_report",
      systemInstruction: `${SCOUTING_REPORT_SYSTEM_INSTRUCTION} Be brief.`,
      facts: scoutingPromptFacts(ratedClubTwin),
    });
    expect(otherInstruction.requestId).not.toBe(base.requestId);
    // A built-in agent's prompt holds no stub-game figures, so they do not key it.
    const agent = await scoutingRequest(clubTwin);
    expect((await scoutingRequest({ ...clubTwin, gameCount: 99 })).requestId).toBe(agent.requestId);
  });

  it("keys by feature and model: the streamed explanation shares the explanation's key", async () => {
    const facts = moveExplanationPromptFacts(SAMPLE_MOVE_INPUT);
    const plain = await buildAiCacheRequest({ task: "explain_move", systemInstruction: "x", facts });
    const streamed = await buildAiCacheRequest({ task: "explain_move_stream", systemInstruction: "x", facts });
    const asHint = await buildAiCacheRequest({ task: "puzzle_hint", systemInstruction: "x", facts });
    expect(aiCacheFeature("explain_move_stream")).toBe("explain_move");
    expect(streamed.requestId).toBe(plain.requestId);
    expect(asHint.requestId).not.toBe(plain.requestId);
    expect(plain.requestId).toMatch(/^explain_move--[0-9a-f]{32}$/);
    expect(aiCacheDocId(plain.requestId, "gemini-3.5-flash-lite")).toBe(
      `${plain.requestId}--gemini-3.5-flash-lite`,
    );
  });

  it("keys a study plan by the review figures the prompt states, not the game's id", async () => {
    const key = (report: typeof REVIEW) =>
      buildAiCacheRequest({ task: "deep_review", systemInstruction: "x", facts: deepReviewPromptFacts(report) });
    const base = await key(REVIEW);
    expect((await key({ ...REVIEW, title: "Private names" })).requestId).toBe(base.requestId);
    expect((await key({ ...REVIEW, id: "another-id" })).requestId).toBe(base.requestId);
    // A review whose accuracy differs in the shown decimal is a different request.
    expect((await key({ ...REVIEW, accuracyWhite: 96.0 })).requestId).not.toBe(base.requestId);
  });
});

describe("Stored saved answers are untrusted", () => {
  async function validEntry(): Promise<CachedAiAnswer> {
    const request = await scoutingRequest();
    return {
      ...request,
      modelId: "gemini-3.5-flash-lite",
      source: "in_cloud",
      payload: { headline: "Club", gamePlan: ["Castle early."] },
      savedAt: NOV_25,
      schemaVersion: 1,
    };
  }

  it("accepts a well-formed record for the request asked for", async () => {
    const entry = await validEntry();
    expect(readCachedAiAnswer(entry, entry.requestId, NOW)).toEqual(entry);
    expect(readCachedAiAnswer({ ...entry, modelId: "gemini-nano", source: "on_device" }, entry.requestId, NOW)).not.toBeNull();
  });

  it("rejects other requests, unknown models, mismatched sources, odd dates and odd payloads", async () => {
    const entry = await validEntry();
    const bad: unknown[] = [
      null,
      "text",
      { ...entry, requestId: "scouting_report--0000" },
      { ...entry, modelId: "gemini-1.5-pro" },
      { ...entry, modelId: "gemini-nano" },
      { ...entry, source: "on_device" },
      { ...entry, savedAt: NOW + 3 * 24 * 60 * 60 * 1000 },
      { ...entry, savedAt: Date.UTC(2020, 0, 1) },
      { ...entry, schemaVersion: 2 },
      { ...entry, payload: { headline: 42 } },
      { ...entry, payload: { headline: "x".repeat(2_001) } },
      { ...entry, payload: {} },
      { ...entry, feature: "different_feature" },
    ];
    for (const raw of bad) expect(readCachedAiAnswer(raw, entry.requestId, NOW)).toBeNull();
    const other = await scoutingRequest(PRESET_AGENTS[0]);
    expect(readCachedAiAnswer(entry, other.requestId, NOW)).toBeNull();
  });

  it("saves only text fields and lists of text", () => {
    expect(toCachedPayload({ headline: "a", gamePlan: ["b"] })).toEqual({ headline: "a", gamePlan: ["b"] });
    expect(toCachedPayload({ headline: "a", score: 3 })).toBeNull();
  });
});

describe("Saved answers are labelled as saved", () => {
  const cloudSaved = { savedAt: NOV_25, modelId: "gemini-3.5-flash-lite", layer: "user" as const };

  it("names the model and the date, never as a fresh answer", () => {
    expect(
      describeAnswerSource(
        { inferenceSource: "in_cloud", modelId: "gemini-3.5-flash-lite", savedAnswer: cloudSaved },
        NOW,
      ),
    ).toBe("Cloud · gemini-3.5-flash-lite · saved answer (25 Nov)");
    expect(
      describeAnswerSource(
        {
          inferenceSource: "on_device",
          modelId: null,
          savedAnswer: { savedAt: NOV_25, modelId: "gemini-nano", layer: "public" },
        },
        NOW,
      ),
    ).toBe("On device · Gemini Nano · saved answer (25 Nov)");
    expect(formatSavedAnswerDate(Date.UTC(2025, 5, 3, 12), NOW)).toBe("3 Jun 2025");
  });

  it("keeps the top-bar pill honest about a saved last answer", () => {
    const log = new TelemetryLog(5);
    log.record({
      task: "scouting_report",
      source: "in_cloud",
      modelSource: null,
      rejected: false,
      modelId: "gemini-3.5-flash-lite",
      modelLabel: "gemini-3.5-flash-lite (cloud scouting) · saved answer (25 Nov)",
      savedAnswer: cloudSaved,
      requestedMode: "prefer_in_cloud",
      latencyMs: 25_900,
      online: true,
      groundedPassed: true,
    });
    const summary = log.getSummary();
    expect(summary.inCloudCalls).toBe(0);
    expect(summary.avgLatencyMs).toBeNull();
    expect(summary.moveCheckPassRate).toBeNull();
    expect(summary.lastSavedAnswer).toEqual(cloudSaved);
    expect(describeLastAnswerSource(summary, NOW)).toBe(
      "Cloud · gemini-3.5-flash-lite · saved answer (25 Nov)",
    );
  });
});
