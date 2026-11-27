/**
 * Seeding the shared, read-only demo answers (`publicAiCache`) that users
 * can see when cloud inference does not answer: one verified cloud
 * Scouting Report for each preset agent and each historical pack.
 *
 * The logic lives here so it is tested with the package; the command line
 * (`scripts/seed-public-ai-cache.ts`) only adds the network: anonymous
 * sign-in, the App Check debug-token exchange and Firestore writes over REST.
 * The answers come from the app's own `HybridChessCoach`, so the seeding
 * run uses exactly the app's routing, retries, deadlines and move check.
 *
 * Not exported from the package index: the web app and the extension never
 * load it.
 */
import { initializeApp } from "firebase/app";
import { CustomProvider, initializeAppCheck } from "firebase/app-check";
import { getAI, GoogleAIBackend } from "firebase/ai";
import {
  CURATED_OFFLINE_TWINS,
  PRESET_AGENTS,
  type OpponentTwinProfile,
} from "@grounded-chess/chess-core";
import {
  aiCacheDocId,
  buildAiCacheRequest,
  type AiAnswerCache,
  type AiCacheHit,
  type CachedAiAnswer,
} from "./answer-cache.js";
import { HybridChessCoach } from "./coach-service.js";
import { ALLOWED_CLOUD_MODELS, ensureWindowPolyfill, normalizeRuntimePolicy } from "./config.js";
import {
  buildScoutingReportPrompt,
  scoutingPromptFacts,
  SCOUTING_REPORT_SYSTEM_INSTRUCTION,
} from "./grounding.js";
import { PUBLIC_AI_CACHE_COLLECTION } from "./sync-store.js";
import type { OpponentScoutingReport, RuntimePolicy } from "./types.js";

/** The uid in a freshly checked-out firestore.rules: it matches nobody, so nobody can write. */
export const PUBLIC_AI_CACHE_SEEDER_PLACEHOLDER = "PUBLIC_AI_CACHE_SEEDER_UID_NOT_SET";

const SEEDER_FUNCTION_RE = /function\s+isSeeder\(\)\s*\{([^}]*)\}/;
const SEEDER_UID_RE = /request\.auth\.uid\s*==\s*"([^"]*)"/;

/**
 * The one uid firestore.rules lets write `publicAiCache` (named once, in its
 * `isSeeder()` function), or null when the rules still hold the placeholder
 * or have no such function.
 */
export function readSeederUidFromRules(rulesText: string): string | null {
  const body = SEEDER_FUNCTION_RE.exec(rulesText)?.[1];
  const uid = body ? SEEDER_UID_RE.exec(body)?.[1] : undefined;
  return uid && uid !== PUBLIC_AI_CACHE_SEEDER_PLACEHOLDER ? uid : null;
}

/** The fields a `publicAiCache` document must have, and only these. */
export const PUBLIC_AI_CACHE_FIELDS = [
  "requestId",
  "feature",
  "inputsHash",
  "modelId",
  "source",
  "payload",
  "savedAt",
  "schemaVersion",
] as const;

/**
 * TypeScript mirror of the `publicAiCache` write rule in firestore.rules,
 * for tests and for the seeding script's own check. Reads are open to
 * anyone; a write needs the seeding uid named in the rules, and a create or
 * update needs a well-formed saved answer whose document id is
 * `<requestId>--<modelId>`.
 */
export function publicAiCacheWriteAllowed(input: {
  authUid: string | null;
  rulesSeederUid: string;
  docId: string;
  /** The document after the write; null for a delete. */
  data: Record<string, unknown> | null;
}): boolean {
  if (input.authUid === null || input.authUid !== input.rulesSeederUid) return false;
  const { data } = input;
  if (data === null) return true;
  const keys = Object.keys(data);
  const hasExactFields =
    keys.length === PUBLIC_AI_CACHE_FIELDS.length &&
    PUBLIC_AI_CACHE_FIELDS.every((field) => keys.includes(field));
  return (
    hasExactFields &&
    typeof data.requestId === "string" &&
    typeof data.feature === "string" &&
    typeof data.inputsHash === "string" &&
    typeof data.modelId === "string" &&
    (data.source === "in_cloud" || data.source === "on_device") &&
    data.payload !== null &&
    typeof data.payload === "object" &&
    !Array.isArray(data.payload) &&
    typeof data.savedAt === "number" &&
    data.schemaVersion === 1 &&
    data.requestId === `${data.feature}--${data.inputsHash}` &&
    input.docId === `${data.requestId}--${data.modelId}`
  );
}

export interface SeedArgs {
  /** Ask the cloud and store answers; without it nothing is asked or written. */
  write: boolean;
  /** Ask again even when a saved demo answer already exists. */
  force: boolean;
  /** Only these preset or pack ids; null for all. */
  only: string[] | null;
  help: boolean;
}

export const SEED_USAGE = [
  "Usage: pnpm seed:ai-cache [--write] [--force] [--only <id,id>]",
  "  (no flag)  sign in, print the uid and the plan; asks no model and writes nothing",
  "  --write    ask the cloud for each request and store verified answers in publicAiCache",
  "  --force    ask again even when a demo answer is already stored",
  "  --only     limit to preset or pack ids, for example preset-club,curated-morphy-1858",
].join("\n");

export function parseSeedArgs(argv: readonly string[]): SeedArgs {
  const args: SeedArgs = { write: false, force: false, only: null, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--write") args.write = true;
    else if (arg === "--force") args.force = true;
    else if (arg === "--help" || arg === "-h") args.help = true;
    else if (arg === "--only") {
      const value = argv[++i];
      if (!value) throw new Error("--only needs a comma-separated list of ids.");
      args.only = value.split(",").map((id) => id.trim()).filter(Boolean);
    } else {
      throw new Error(`Unknown option ${arg}.\n${SEED_USAGE}`);
    }
  }
  return args;
}

/** One demo request: a Scouting Report for a built-in opponent. */
export interface SeedRequest {
  twin: OpponentTwinProfile;
  label: string;
  requestId: string;
  promptChars: number;
}

/** Every preset agent and historical pack the app ships. */
export const SEEDED_OPPONENTS: readonly OpponentTwinProfile[] = [
  ...PRESET_AGENTS,
  ...CURATED_OFFLINE_TWINS,
];

/** The Scouting Report requests to seed, keyed exactly as the app keys them. */
export async function buildPublicCacheSeedPlan(
  only: readonly string[] | null,
  opponents: readonly OpponentTwinProfile[] = SEEDED_OPPONENTS,
): Promise<SeedRequest[]> {
  const unknown = (only ?? []).filter((id) => !opponents.some((twin) => twin.id === id));
  if (unknown.length > 0) {
    throw new Error(
      `Unknown id ${unknown.join(", ")}. Known: ${opponents.map((twin) => twin.id).join(", ")}.`,
    );
  }
  const chosen = only ? opponents.filter((twin) => only.includes(twin.id)) : [...opponents];
  return Promise.all(
    chosen.map(async (twin) => ({
      twin,
      label: twin.name,
      promptChars: buildScoutingReportPrompt(twin).length,
      requestId: (
        await buildAiCacheRequest({
          task: "scouting_report",
          systemInstruction: SCOUTING_REPORT_SYSTEM_INSTRUCTION,
          facts: scoutingPromptFacts(twin),
        })
      ).requestId,
    })),
  );
}

/** A Firestore REST value. */
export type FirestoreRestValue =
  | { stringValue: string }
  | { integerValue: string }
  | { doubleValue: number }
  | { arrayValue: { values: FirestoreRestValue[] } }
  | { mapValue: { fields: Record<string, FirestoreRestValue> } };

function restValue(value: string | number | string[] | Record<string, string | string[]>): FirestoreRestValue {
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "number") {
    return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  }
  if (Array.isArray(value)) return { arrayValue: { values: value.map((item) => ({ stringValue: item })) } };
  return {
    mapValue: {
      fields: Object.fromEntries(Object.entries(value).map(([key, item]) => [key, restValue(item)])),
    },
  };
}

/** A saved answer as Firestore REST document fields (the same fields the app's SDK writes). */
export function toFirestoreRestFields(entry: CachedAiAnswer): Record<string, FirestoreRestValue> {
  return {
    requestId: restValue(entry.requestId),
    feature: restValue(entry.feature),
    inputsHash: restValue(entry.inputsHash),
    modelId: restValue(entry.modelId),
    source: restValue(entry.source),
    payload: restValue(entry.payload),
    savedAt: restValue(entry.savedAt),
    schemaVersion: restValue(entry.schemaVersion),
  };
}

/** Thrown by a writer when Firestore refuses a write (HTTP 403). */
export class SeedWriteDeniedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SeedWriteDeniedError";
  }
}

/** Reads and writes `publicAiCache` documents. */
export interface PublicCacheWriter {
  /** Model ids that already have a demo answer for the request, or null when they cannot be read. */
  existingModels(requestId: string): Promise<string[] | null>;
  write(docId: string, entry: CachedAiAnswer): Promise<void>;
}

/** Document ids a request's demo answers can have: one per allowed cloud model. */
export function candidateDocIds(requestId: string): Array<{ modelId: string; docId: string }> {
  return ALLOWED_CLOUD_MODELS.map((modelId) => ({ modelId, docId: aiCacheDocId(requestId, modelId) }));
}

/**
 * The saved-answer cache the seeding coach uses: it keeps what the coach
 * saves (only verified answers are ever saved) and never offers a saved
 * answer, so every stored demo answer is a fresh cloud answer.
 */
export class CapturingAiAnswerCache implements AiAnswerCache {
  readonly captured: CachedAiAnswer[] = [];

  async find(): Promise<AiCacheHit[]> {
    return [];
  }

  async save(entry: CachedAiAnswer): Promise<void> {
    this.captured.push(entry);
  }
}

/** What the seeding run needs from the coach. */
export interface SeedingCoach {
  generateScoutingReport(twin: OpponentTwinProfile): Promise<OpponentScoutingReport>;
  flushSavedAnswers(): Promise<void>;
}

export interface SeedRunDeps {
  args: SeedArgs;
  uid: string;
  rulesText: string;
  plan: readonly SeedRequest[];
  writer: PublicCacheWriter;
  /** Builds the coach and its capturing cache; called only for a --write run the rules allow. */
  createCoach: () => { coach: SeedingCoach; cache: CapturingAiAnswerCache };
  print: (line: string) => void;
  /** Pause between requests, so the free tier's per-minute limit is not hit. */
  pause?: () => Promise<void>;
}

export interface SeedRunResult {
  /** 0 when everything asked for was done, 1 otherwise. */
  exitCode: number;
  written: string[];
  skipped: string[];
  failed: string[];
  asked: boolean;
}

/**
 * The seeding run. Without --write it prints the uid, the rules check and
 * the plan, and asks no model and writes nothing. With --write it refuses
 * unless firestore.rules names this uid, then asks the cloud once per request
 * (through the app's coach) and stores only a fresh, verified cloud answer.
 */
export async function runPublicCacheSeeding(deps: SeedRunDeps): Promise<SeedRunResult> {
  const { args, uid, plan, writer, print } = deps;
  const result: SeedRunResult = { exitCode: 0, written: [], skipped: [], failed: [], asked: false };
  const rulesUid = readSeederUidFromRules(deps.rulesText);

  print(`Signed in anonymously. Seeding uid: ${uid}`);
  if (rulesUid === null) {
    print(`firestore.rules: no seeding uid yet (${PUBLIC_AI_CACHE_SEEDER_PLACEHOLDER}), so nobody can write publicAiCache.`);
  } else if (rulesUid === uid) {
    print("firestore.rules: names this uid as the seeding account.");
  } else {
    print(`firestore.rules: names another uid (${rulesUid}), not this one.`);
  }

  print(`Plan: ${plan.length} Scouting Report${plan.length === 1 ? "" : "s"} for publicAiCache.`);
  for (const request of plan) {
    const existing = await writer.existingModels(request.requestId);
    const status =
      existing === null
        ? "stored answers not readable (rules not deployed yet?)"
        : existing.length > 0
          ? `stored: ${existing.join(", ")}`
          : "not stored yet";
    print(`  ${request.twin.id}  ${request.requestId}  prompt ${request.promptChars} chars  ${status}`);
  }

  if (!args.write) {
    print("Dry run: no model was asked and nothing was written.");
    if (rulesUid !== uid) {
      print(`Next: put ${uid} in firestore.rules in place of ${rulesUid ?? PUBLIC_AI_CACHE_SEEDER_PLACEHOLDER}, deploy the rules, then run with --write.`);
    } else {
      print("Next: run with --write (deploy firestore.rules first if you have not).");
    }
    return result;
  }

  if (rulesUid !== uid) {
    print(`Refusing to write: firestore.rules does not name ${uid} as the seeding uid. Nothing was asked.`);
    return { ...result, exitCode: 1 };
  }

  const { coach, cache } = deps.createCoach();
  for (const [index, request] of plan.entries()) {
    if (index > 0) await deps.pause?.();
    const existing = await writer.existingModels(request.requestId);
    if (existing === null) {
      // Anyone may read publicAiCache under the new rules, so a refused read
      // means they are not deployed yet: stop before spending a model request.
      print(
        `  ${request.twin.id}: publicAiCache cannot be read, so the new firestore.rules are not deployed yet (or Firestore enforces App Check). Deploy the rules and run again. Nothing was asked.`,
      );
      result.failed.push(request.twin.id);
      return { ...result, exitCode: 1 };
    }
    if (!args.force && existing.length > 0) {
      print(`  ${request.twin.id}: already stored (${existing.join(", ")}); skipped. Use --force to ask again.`);
      result.skipped.push(request.twin.id);
      continue;
    }
    result.asked = true;
    const report = await coach.generateScoutingReport(request.twin);
    await coach.flushSavedAnswers();
    const entry = cache.captured.find(
      (saved) =>
        saved.requestId === request.requestId &&
        saved.source === "in_cloud" &&
        saved.modelId === report.modelId,
    );
    if (report.inferenceSource !== "in_cloud" || report.savedAnswer !== null || !entry) {
      print(`  ${request.twin.id}: no verified cloud answer, nothing stored. ${report.fallbackReason ?? ""}`.trimEnd());
      result.failed.push(request.twin.id);
      continue;
    }
    const docId = aiCacheDocId(entry.requestId, entry.modelId);
    try {
      await writer.write(docId, entry);
    } catch (err) {
      if (err instanceof SeedWriteDeniedError) {
        print(`  ${request.twin.id}: Firestore refused the write. The deployed rules do not allow ${uid} yet; deploy firestore.rules and run again.`);
        result.failed.push(request.twin.id);
        return { ...result, exitCode: 1 };
      }
      throw err;
    }
    print(
      `  ${request.twin.id}: stored ${PUBLIC_AI_CACHE_COLLECTION}/${docId} (${entry.modelId}, ${report.latencyMs} ms${report.fallbackReason ? `; ${report.fallbackReason}` : ""})`,
    );
    result.written.push(request.twin.id);
  }
  return { ...result, exitCode: result.failed.length > 0 ? 1 : 0 };
}

/** The cloud policy the app uses, read from the deployed Remote Config template. */
export function policyFromRemoteConfigTemplate(templateJson: string): RuntimePolicy {
  const template = JSON.parse(templateJson) as {
    parameters?: Record<string, { defaultValue?: { value?: string } }>;
  };
  const values: Record<string, string> = {};
  for (const [key, parameter] of Object.entries(template.parameters ?? {})) {
    const value = parameter.defaultValue?.value;
    if (typeof value === "string") values[key] = value;
  }
  return normalizeRuntimePolicy(values, "remote_config");
}

export interface SeedingFirebaseConfig {
  apiKey: string;
  projectId: string;
  appId: string;
  authDomain?: string;
}

/**
 * The app's coach for a seeding run: Firebase AI Logic in Node, the app's
 * Remote Config policy, Auto mode with no Gemini Nano (so the Scouting
 * Report goes to the deep cloud model first, as in a browser without Nano),
 * the default deadlines and retries, and a capturing cache. App Check uses
 * the given token source (the debug-token exchange), so the SDK never
 * prints a debug token.
 */
export function createSeedingCoach(options: {
  config: SeedingFirebaseConfig;
  policy: RuntimePolicy;
  appCheckToken: (() => Promise<{ token: string; expireTimeMillis: number }>) | null;
}): { coach: HybridChessCoach; cache: CapturingAiAnswerCache } {
  ensureWindowPolyfill();
  const app = initializeApp(options.config, "seed-public-ai-cache");
  const tokenSource = options.appCheckToken;
  if (tokenSource) {
    initializeAppCheck(app, {
      provider: new CustomProvider({ getToken: () => tokenSource() }),
      isTokenAutoRefreshEnabled: false,
    });
  }
  const cache = new CapturingAiAnswerCache();
  const coach = new HybridChessCoach({
    ai: getAI(app, { backend: new GoogleAIBackend() }),
    policy: options.policy,
    modeOverride: "auto",
    isOnline: () => true,
    onDeviceApiAvailable: () => false,
    onDeviceReady: async () => false,
    answerCache: cache,
  });
  return { coach, cache };
}
