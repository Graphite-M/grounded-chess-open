import { afterEach, beforeEach, describe, expect, it } from "vitest";
import rulesText from "../../../firestore.rules?raw";
import remoteConfigTemplate from "../../../remoteconfig.template.json?raw";
import { setLogSink, type CachedAiAnswer } from "../src/index.js";
import {
  buildPublicCacheSeedPlan,
  CapturingAiAnswerCache,
  createSeedingCoach,
  parseSeedArgs,
  policyFromRemoteConfigTemplate,
  PUBLIC_AI_CACHE_FIELDS,
  PUBLIC_AI_CACHE_SEEDER_PLACEHOLDER,
  publicAiCacheWriteAllowed,
  readSeederUidFromRules,
  runPublicCacheSeeding,
  SeedWriteDeniedError,
  toFirestoreRestFields,
  type FirestoreRestValue,
  type PublicCacheWriter,
  type SeedArgs,
} from "../src/public-cache-seeding.js";
import { AGENT_CLUB_ANSWER, fetchError, scriptedCoach } from "./fixtures.js";

const SEEDER = "Xk3p9QaZ0bTq2LwYc7RmN4vHs8D1";
/**
 * The repository's rules with `uid` as the seeding account. The tests do not
 * depend on which uid the file holds, so they keep passing after the owner
 * puts the seeding uid in place of the placeholder.
 */
const SEEDER_UID_IN_RULES = /(function isSeeder\(\) \{\s*return request\.auth != null && request\.auth\.uid == ")([^"]*)(")/;
const rulesFor = (uid: string) => rulesText.replace(SEEDER_UID_IN_RULES, `$1${uid}$3`);

/** A real-shaped cloud scouting answer that is grounded for the Club preset (no rating, real counts). */
/** The Club agent's answer must state no game counts or invented percentages (see fixtures). */
const CLUB_ANSWER = AGENT_CLUB_ANSWER;

beforeEach(() => {
  setLogSink(() => undefined);
});

afterEach(() => {
  setLogSink(null);
});

function args(overrides: Partial<SeedArgs> = {}): SeedArgs {
  return { write: false, force: false, only: null, help: false, ...overrides };
}

function fakeWriter(existing: Record<string, string[]> | null = {}) {
  const writes: Array<{ docId: string; entry: CachedAiAnswer }> = [];
  const writer: PublicCacheWriter = {
    async existingModels(requestId) {
      return existing === null ? null : existing[requestId] ?? [];
    },
    async write(docId, entry) {
      writes.push({ docId, entry });
    },
  };
  return { writer, writes };
}

function noCoach(): never {
  throw new Error("A dry run must not build a coach.");
}

function decodeRest(value: FirestoreRestValue): unknown {
  if ("stringValue" in value) return value.stringValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return value.doubleValue;
  if ("arrayValue" in value) return value.arrayValue.values.map(decodeRest);
  return Object.fromEntries(Object.entries(value.mapValue.fields).map(([k, v]) => [k, decodeRest(v)]));
}

describe("firestore.rules for the shared demo answers (rule text and a TypeScript mirror; not run in the emulator)", () => {
  const publicBlock = /match \/publicAiCache\/\{docId\} \{([\s\S]*?)\n {4}\}/.exec(rulesText)?.[1] ?? "";

  it("lets anyone read publicAiCache and only the seeding account write it", () => {
    expect(publicBlock).toContain("allow read: if true;");
    expect(publicBlock).toContain(
      "allow create, update: if isSeeder() && isSavedAnswer(docId, request.resource.data);",
    );
    expect(publicBlock).toContain("allow delete: if isSeeder();");
    expect(publicBlock.match(/allow /g)).toHaveLength(3);
    expect(rulesText).toMatch(
      /function isSeeder\(\) \{\s*return request\.auth != null && request\.auth\.uid == "[^"]+";\s*\}/,
    );
  });

  it("allows no other writes: the only other rule is each user's own data", () => {
    expect(rulesText.match(/allow /g)).toHaveLength(4);
    expect(rulesText).toContain(
      "match /users/{userId}/{document=**} {\n      allow read, write: if request.auth != null && request.auth.uid == userId;",
    );
  });

  it("names the seeding uid exactly once, inside isSeeder(); the placeholder counts as none", () => {
    expect(rulesText.match(/request\.auth\.uid == "/g)).toHaveLength(1);
    expect(SEEDER_UID_IN_RULES.test(rulesText)).toBe(true);
    expect(readSeederUidFromRules(rulesFor(PUBLIC_AI_CACHE_SEEDER_PLACEHOLDER))).toBeNull();
    expect(readSeederUidFromRules(rulesFor(SEEDER))).toBe(SEEDER);
  });

  it("requires exactly the saved-answer fields the app and the script write", () => {
    const lists = [...rulesText.matchAll(/data\.keys\(\)\.has(?:Only|All)\(\[([^\]]*)\]\)/g)].map((m) =>
      (m[1] ?? "").split(",").map((field) => field.trim().replace(/'/g, "")),
    );
    expect(lists).toEqual([[...PUBLIC_AI_CACHE_FIELDS], [...PUBLIC_AI_CACHE_FIELDS]]);
    expect(rulesText).toContain("docId == data.requestId + '--' + data.modelId");
    expect(rulesText).toContain("data.requestId == data.feature + '--' + data.inputsHash");
  });

  it("mirrors the write condition: seeder only, well-formed answer, matching document id", async () => {
    const [plan] = await buildPublicCacheSeedPlan(["preset-club"]);
    const requestId = plan?.requestId ?? "";
    const entry: CachedAiAnswer = {
      requestId,
      feature: "scouting_report",
      inputsHash: requestId.split("--")[1] ?? "",
      modelId: "gemini-3.5-flash-lite",
      source: "in_cloud",
      payload: { headline: "Club" },
      savedAt: Date.UTC(2026, 10, 25, 12),
      schemaVersion: 1,
    };
    const docId = `${requestId}--gemini-3.5-flash-lite`;
    // The document the REST writer sends is the document the rule accepts.
    const data = Object.fromEntries(
      Object.entries(toFirestoreRestFields(entry)).map(([key, value]) => [key, decodeRest(value)]),
    );
    expect(Object.keys(data).sort()).toEqual([...PUBLIC_AI_CACHE_FIELDS].sort());
    const write = (authUid: string | null, rulesSeederUid: string, overrides: Record<string, unknown> = {}, id = docId) =>
      publicAiCacheWriteAllowed({ authUid, rulesSeederUid, docId: id, data: { ...data, ...overrides } });

    expect(write(SEEDER, SEEDER)).toBe(true);
    expect(write("someone-else", SEEDER)).toBe(false);
    expect(write(null, SEEDER)).toBe(false);
    expect(write(SEEDER, PUBLIC_AI_CACHE_SEEDER_PLACEHOLDER)).toBe(false);
    expect(write(SEEDER, SEEDER, {}, `${requestId}--gemini-4-hydrogen`)).toBe(false);
    expect(write(SEEDER, SEEDER, { extra: "field" })).toBe(false);
    expect(write(SEEDER, SEEDER, { source: "offline" })).toBe(false);
    expect(write(SEEDER, SEEDER, { schemaVersion: 2 })).toBe(false);
    expect(publicAiCacheWriteAllowed({ authUid: SEEDER, rulesSeederUid: SEEDER, docId, data: null })).toBe(true);
    expect(publicAiCacheWriteAllowed({ authUid: "x", rulesSeederUid: SEEDER, docId, data: null })).toBe(false);
  });
});

describe("Seeding script", () => {
  it("parses its flags", () => {
    expect(parseSeedArgs([])).toEqual(args());
    expect(parseSeedArgs(["--write", "--only", "preset-club,curated-morphy-1858"])).toEqual(
      args({ write: true, only: ["preset-club", "curated-morphy-1858"] }),
    );
    expect(() => parseSeedArgs(["--writ"])).toThrow(/Unknown option --writ/);
    expect(() => parseSeedArgs(["--only"])).toThrow(/--only needs/);
  });

  it("plans one Scouting Report per preset agent and historical pack, keyed as the app keys them", async () => {
    const plan = await buildPublicCacheSeedPlan(null);
    expect(plan.map((request) => [request.twin.id, request.requestId])).toEqual([
      ["preset-beginner", "scouting_report--86fc90a3f3b963df439029725aea8daf"],
      ["preset-casual", "scouting_report--b190e26497494857c4fc6664e6ecd67b"],
      ["preset-club", "scouting_report--dc788cd14fe1fc1e0bdf898f101f4f30"],
      ["preset-master", "scouting_report--ccd42f06f0b260867838f4254c295fc1"],
      ["curated-morphy-1858", "scouting_report--35025886f5c18fa505519f40a66eb772"],
      ["curated-capablanca-1921", "scouting_report--acfcb455257aaa025cb363d44cfd4c8d"],
    ]);
    await expect(buildPublicCacheSeedPlan(["preset-grandmaster"])).rejects.toThrow(/Unknown id/);
  });

  it("dry run: prints the uid, the rules check and the plan, asks no model and writes nothing", async () => {
    const lines: string[] = [];
    const { writer, writes } = fakeWriter({ "scouting_report--dc788cd14fe1fc1e0bdf898f101f4f30": ["gemini-3.5-flash-lite"] });
    const result = await runPublicCacheSeeding({
      args: args(),
      uid: SEEDER,
      rulesText: rulesFor(PUBLIC_AI_CACHE_SEEDER_PLACEHOLDER),
      plan: await buildPublicCacheSeedPlan(null),
      writer,
      createCoach: noCoach,
      print: (line) => lines.push(line),
    });

    expect(result).toEqual({ exitCode: 0, written: [], skipped: [], failed: [], asked: false });
    expect(writes).toHaveLength(0);
    expect(lines[0]).toBe(`Signed in anonymously. Seeding uid: ${SEEDER}`);
    expect(lines[1]).toContain("no seeding uid yet (PUBLIC_AI_CACHE_SEEDER_UID_NOT_SET)");
    expect(lines[2]).toBe("Plan: 6 Scouting Reports for publicAiCache.");
    expect(
      lines.some((line) =>
        /^  preset-club  scouting_report--dc788cd14fe1fc1e0bdf898f101f4f30  prompt \d+ chars  stored: gemini-3\.5-flash-lite$/.test(
          line,
        ),
      ),
    ).toBe(true);
    expect(lines.filter((line) => line.endsWith("not stored yet"))).toHaveLength(5);
    expect(lines.at(-2)).toBe("Dry run: no model was asked and nothing was written.");
    expect(lines.at(-1)).toBe(
      `Next: put ${SEEDER} in firestore.rules in place of PUBLIC_AI_CACHE_SEEDER_UID_NOT_SET, deploy the rules, then run with --write.`,
    );
  });

  it("dry run says when stored answers cannot be read yet", async () => {
    const lines: string[] = [];
    await runPublicCacheSeeding({
      args: args(),
      uid: SEEDER,
      rulesText: rulesFor(SEEDER),
      plan: await buildPublicCacheSeedPlan(["preset-club"]),
      writer: fakeWriter(null).writer,
      createCoach: noCoach,
      print: (line) => lines.push(line),
    });
    expect(lines[1]).toBe("firestore.rules: names this uid as the seeding account.");
    expect(lines[3]).toContain("stored answers not readable (rules not deployed yet?)");
    expect(lines.at(-1)).toBe("Next: run with --write (deploy firestore.rules first if you have not).");
  });

  it("--write refuses, without asking any model, when firestore.rules does not name this uid", async () => {
    const lines: string[] = [];
    const result = await runPublicCacheSeeding({
      args: args({ write: true }),
      uid: SEEDER,
      rulesText: rulesFor("another-account"),
      plan: await buildPublicCacheSeedPlan(["preset-club"]),
      writer: fakeWriter().writer,
      createCoach: noCoach,
      print: (line) => lines.push(line),
    });
    expect(result.exitCode).toBe(1);
    expect(result.asked).toBe(false);
    expect(lines.at(-1)).toBe(
      `Refusing to write: firestore.rules does not name ${SEEDER} as the seeding uid. Nothing was asked.`,
    );
  });

  it("--write stores only a fresh, verified cloud answer, under the app's key and model", async () => {
    const cache = new CapturingAiAnswerCache();
    const { coach, calls } = scriptedCoach([{ reply: CLUB_ANSWER }], undefined, { answerCache: cache });
    const { writer, writes } = fakeWriter();
    const lines: string[] = [];
    const result = await runPublicCacheSeeding({
      args: args({ write: true, only: ["preset-club"] }),
      uid: SEEDER,
      rulesText: rulesFor(SEEDER),
      plan: await buildPublicCacheSeedPlan(["preset-club"]),
      writer,
      createCoach: () => ({ coach, cache }),
      print: (line) => lines.push(line),
    });

    expect(result).toMatchObject({ exitCode: 0, written: ["preset-club"], failed: [] });
    expect(calls).toHaveLength(1);
    const requestId = "scouting_report--dc788cd14fe1fc1e0bdf898f101f4f30";
    expect(writes).toHaveLength(1);
    expect(writes[0]?.docId).toBe(`${requestId}--gemini-4-hydrogen`);
    expect(writes[0]?.entry).toMatchObject({ requestId, modelId: "gemini-4-hydrogen", source: "in_cloud" });
    expect(writes[0]?.entry.payload.headline).toBe("Club R9 practice agent");
    expect(lines.at(-1)).toMatch(new RegExp(`stored publicAiCache/${requestId}--gemini-4-hydrogen \\(gemini-4-hydrogen, \\d+ ms\\)$`));
    // The seeding coach never offers a saved answer, so nothing stored is a re-used one.
    expect(await cache.find()).toEqual([]);
  });

  it("--write stores nothing when no verified cloud answer came back, and skips stored requests", async () => {
    const cache = new CapturingAiAnswerCache();
    const { coach } = scriptedCoach(
      [{ error: fetchError(429, "Quota exceeded.") }, { error: fetchError(429, "Quota exceeded.") }],
      undefined,
      { answerCache: cache },
    );
    const plan = await buildPublicCacheSeedPlan(["preset-club", "preset-master"]);
    const { writer, writes } = fakeWriter({ [plan[1]?.requestId ?? ""]: ["gemini-3.5-flash-lite"] });
    const lines: string[] = [];
    const result = await runPublicCacheSeeding({
      args: args({ write: true }),
      uid: SEEDER,
      rulesText: rulesFor(SEEDER),
      plan,
      writer,
      createCoach: () => ({ coach, cache }),
      print: (line) => lines.push(line),
    });
    expect(writes).toHaveLength(0);
    expect(result).toMatchObject({ exitCode: 1, failed: ["preset-club"], skipped: ["preset-master"] });
    expect(lines).toContain(
      "  preset-club: no verified cloud answer, nothing stored. gemini-4-hydrogen is over its request quota (429). gemini-3.5-flash-lite is over its request quota (429). No saved answer for this request. The offline coach answered.",
    );
    expect(lines).toContain(
      "  preset-master: already stored (gemini-3.5-flash-lite); skipped. Use --force to ask again.",
    );
  });

  it("--write stops before asking any model when publicAiCache cannot be read (rules not deployed)", async () => {
    const lines: string[] = [];
    const result = await runPublicCacheSeeding({
      args: args({ write: true, force: true }),
      uid: SEEDER,
      rulesText: rulesFor(SEEDER),
      plan: await buildPublicCacheSeedPlan(["preset-club"]),
      writer: fakeWriter(null).writer,
      createCoach: () => ({ coach: { generateScoutingReport: noCoach, flushSavedAnswers: async () => undefined }, cache: new CapturingAiAnswerCache() }),
      print: (line) => lines.push(line),
    });
    expect(result).toMatchObject({ exitCode: 1, asked: false, failed: ["preset-club"] });
    expect(lines.at(-1)).toContain("publicAiCache cannot be read, so the new firestore.rules are not deployed yet");
  });

  it("--write stops at the first write the deployed rules refuse", async () => {
    const cache = new CapturingAiAnswerCache();
    const { coach } = scriptedCoach([{ reply: CLUB_ANSWER }], undefined, { answerCache: cache });
    const lines: string[] = [];
    const result = await runPublicCacheSeeding({
      args: args({ write: true }),
      uid: SEEDER,
      rulesText: rulesFor(SEEDER),
      plan: await buildPublicCacheSeedPlan(["preset-club"]),
      writer: {
        existingModels: async () => [],
        write: async () => {
          throw new SeedWriteDeniedError("403");
        },
      },
      createCoach: () => ({ coach, cache }),
      print: (line) => lines.push(line),
    });
    expect(result.exitCode).toBe(1);
    expect(lines.at(-1)).toBe(
      `  preset-club: Firestore refused the write. The deployed rules do not allow ${SEEDER} yet; deploy firestore.rules and run again.`,
    );
  });

  it("uses the app's Remote Config models and the app's coach", () => {
    const policy = policyFromRemoteConfigTemplate(remoteConfigTemplate);
    expect(policy).toMatchObject({
      cloudFallbackModel: "gemini-3.5-flash-lite",
      cloudDeepReviewModel: "gemini-3.5-flash-lite",
      hybridInferenceMode: "prefer_on_device",
      source: "remote_config",
    });
    const { coach, cache } = createSeedingCoach({
      config: { apiKey: "test-key", projectId: "test-project", appId: "1:1:web:1" },
      policy,
      appCheckToken: null,
    });
    expect(coach.getPolicy()).toEqual(policy);
    expect(coach.getModeOverride()).toBe("auto");
    expect(cache.captured).toEqual([]);
  });
});
