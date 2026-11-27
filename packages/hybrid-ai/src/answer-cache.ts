import { ALLOWED_CLOUD_MODELS } from "./config.js";
import type { SavedAnswerLayer, TelemetryTask } from "./types.js";

/**
 * Saved answers: the third step of every AI answer, after the routed model
 * and its fallbacks and before the offline coach.
 *
 * A saved answer is a real model answer that passed its check when it was
 * produced. It is stored under a key made of the feature, a stable hash of
 * what the model was told (the prompt facts, the system instruction and a
 * prompt version, never ids or timestamps) and the id of the model that
 * produced it. When no model answers, the coach looks the request up, checks
 * the saved answer again against the current request, and shows it labelled
 * as a saved answer with its model and date.
 */

/** Features that share one request shape share one cache feature (the streamed explanation is the explanation). */
export type AiCacheFeature = Exclude<TelemetryTask, "explain_move_stream">;

export function aiCacheFeature(task: TelemetryTask): AiCacheFeature {
  return task === "explain_move_stream" ? "explain_move" : task;
}

/** Model id stored for answers Gemini Nano produced on a device. */
export const ON_DEVICE_CACHE_MODEL_ID = "gemini-nano";

/**
 * Bump a feature's version when its prompt template or response schema
 * changes in a way its prompt facts do not show, so old answers are no
 * longer matched. (The system instruction is part of the hash already.)
 */
export const AI_CACHE_PROMPT_VERSIONS: Readonly<Record<AiCacheFeature, number>> = {
  explain_move: 1,
  counterfactual: 2,
  puzzle_hint: 1,
  in_game_feedback: 3,
  deep_review: 1,
  scouting_report: 1,
};

/** Version of the stored document shape. */
export const AI_CACHE_SCHEMA_VERSION = 1;

/** Hex digits of the SHA-256 hash kept in a key (128 bits). */
const HASH_HEX_LENGTH = 32;

/** Saved answers older than 2026 cannot exist (the feature is from November 2026). */
const EARLIEST_SAVED_AT = Date.UTC(2026, 0, 1);
/** Clock skew allowed for a saved answer's date. */
const FUTURE_SKEW_MS = 24 * 60 * 60 * 1000;
const MAX_TEXT_LENGTH = 2_000;
const MAX_LIST_ITEMS = 8;

const FEATURES: ReadonlySet<string> = new Set(Object.keys(AI_CACHE_PROMPT_VERSIONS));

/**
 * JSON with object keys sorted at every level and `undefined` fields left
 * out, so equal facts always give the same text. Only plain JSON values are
 * accepted: a non-finite number or another kind of value throws.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Cache facts must not contain non-finite numbers.");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item: unknown) => canonicalJson(item === undefined ? null : item)).join(",")}]`;
  }
  if (typeof value === "object" && isPlainObject(value)) {
    const fields = Object.entries(value)
      .filter(([, field]) => field !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, field]) => `${JSON.stringify(key)}:${canonicalJson(field)}`);
    return `{${fields.join(",")}}`;
  }
  throw new Error("Cache facts must be plain JSON values.");
}

function isPlainObject(value: object): boolean {
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** SHA-256 of UTF-8 text, as lowercase hex (Web Crypto: browsers, extensions and Node). */
export async function sha256Hex(text: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("Web Crypto is not available, so saved answers are off.");
  const digest = await subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** One request, independent of which model answers it. */
export interface AiCacheRequest {
  feature: AiCacheFeature;
  inputsHash: string;
  /** `<feature>--<inputsHash>`; every saved answer for this request carries it. */
  requestId: string;
}

export interface AiCacheRequestInput {
  task: TelemetryTask;
  systemInstruction: string;
  /** What the prompt tells the model, as plain JSON (no ids, timestamps or platform). */
  facts: unknown;
}

export async function buildAiCacheRequest(input: AiCacheRequestInput): Promise<AiCacheRequest> {
  const feature = aiCacheFeature(input.task);
  const hash = await sha256Hex(
    canonicalJson({
      feature,
      promptVersion: AI_CACHE_PROMPT_VERSIONS[feature],
      systemInstruction: input.systemInstruction,
      facts: input.facts,
    }),
  );
  const inputsHash = hash.slice(0, HASH_HEX_LENGTH);
  return { feature, inputsHash, requestId: `${feature}--${inputsHash}` };
}

/** Document id of one model's saved answer to one request: `<feature>--<hash>--<model id>`. */
export function aiCacheDocId(requestId: string, modelId: string): string {
  return `${requestId}--${modelId}`;
}

export function cachedAnswerModelId(source: "in_cloud" | "on_device", cloudModel: string): string {
  return source === "on_device" ? ON_DEVICE_CACHE_MODEL_ID : cloudModel;
}

/** A saved answer's fields: text, or lists of text. */
export type CachedPayload = Record<string, string | string[]>;

/** One saved answer, as stored locally and in Firestore. */
export interface CachedAiAnswer {
  requestId: string;
  feature: AiCacheFeature;
  inputsHash: string;
  modelId: string;
  source: "in_cloud" | "on_device";
  payload: CachedPayload;
  savedAt: number;
  schemaVersion: number;
}

/** The answer's fields as a saved payload, or null when a field is not text or a list of text. */
export function toCachedPayload(payload: object): CachedPayload | null {
  const out: CachedPayload = {};
  for (const [key, value] of Object.entries(payload)) {
    if (typeof value === "string") {
      out[key] = value;
    } else if (Array.isArray(value) && value.every((item: unknown) => typeof item === "string")) {
      out[key] = value.map((item: unknown) => String(item));
    } else {
      return null;
    }
  }
  return out;
}

function readPayload(raw: unknown): CachedPayload | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: CachedPayload = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string" && value.length <= MAX_TEXT_LENGTH) {
      out[key] = value;
    } else if (
      Array.isArray(value) &&
      value.length <= MAX_LIST_ITEMS &&
      value.every((item: unknown) => typeof item === "string" && item.length <= MAX_TEXT_LENGTH)
    ) {
      out[key] = value.map((item: unknown) => String(item));
    } else {
      return null;
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

function isAllowedModel(modelId: string, source: "in_cloud" | "on_device"): boolean {
  return source === "on_device"
    ? modelId === ON_DEVICE_CACHE_MODEL_ID
    : ALLOWED_CLOUD_MODELS.includes(modelId);
}

/**
 * Reads a stored saved answer. Stored data is untrusted (another tab, an old
 * version, a hand-edited document), so every field is checked: the request id
 * (and, when given, that it is the one asked for), a known model that matches
 * its source, a plausible date, and a payload of bounded text. Returns null
 * for anything else. The answer is still checked again against the request
 * before it is shown.
 */
export function readCachedAiAnswer(
  raw: unknown,
  expectedRequestId?: string,
  now: number = Date.now(),
): CachedAiAnswer | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const { requestId, feature, inputsHash, modelId, source, savedAt, schemaVersion } = record;
  if (
    typeof requestId !== "string" ||
    typeof feature !== "string" ||
    typeof inputsHash !== "string" ||
    typeof modelId !== "string" ||
    (source !== "in_cloud" && source !== "on_device") ||
    typeof savedAt !== "number" ||
    typeof schemaVersion !== "number"
  ) {
    return null;
  }
  if (!FEATURES.has(feature) || !/^[0-9a-f]+$/.test(inputsHash) || inputsHash.length !== HASH_HEX_LENGTH) {
    return null;
  }
  if (requestId !== `${feature}--${inputsHash}`) return null;
  if (expectedRequestId !== undefined && requestId !== expectedRequestId) return null;
  if (!isAllowedModel(modelId, source)) return null;
  if (!Number.isFinite(savedAt) || savedAt < EARLIEST_SAVED_AT || savedAt > now + FUTURE_SKEW_MS) {
    return null;
  }
  if (schemaVersion !== AI_CACHE_SCHEMA_VERSION) return null;
  const payload = readPayload(record.payload);
  if (!payload) return null;
  return {
    requestId,
    feature: feature as AiCacheFeature,
    inputsHash,
    modelId,
    source,
    payload,
    savedAt,
    schemaVersion,
  };
}

/** A saved answer found for a request, and where it was found. */
export interface AiCacheHit {
  entry: CachedAiAnswer;
  layer: SavedAnswerLayer;
}

export interface AiCacheLookupOptions {
  /**
   * Read only what is already on this device (local storage and Firestore's
   * offline cache), never the network: set while no cloud model may be asked.
   */
  localOnly: boolean;
}

/**
 * Where saved answers live. `find` returns every saved answer for a request,
 * in the order they should be tried; `save` stores one verified answer.
 */
export interface AiAnswerCache {
  find(requestId: string, options: AiCacheLookupOptions): Promise<AiCacheHit[]>;
  save(entry: CachedAiAnswer): Promise<void>;
}

/** This account's answers first, then the shared demo answers; newest first within each. */
export function orderCacheHits(hits: readonly AiCacheHit[]): AiCacheHit[] {
  const rank = (layer: SavedAnswerLayer) => (layer === "user" ? 0 : 1);
  return [...hits].sort(
    (a, b) => rank(a.layer) - rank(b.layer) || b.entry.savedAt - a.entry.savedAt,
  );
}

/** Keeps the newest answer per model (document id) from several reads of one layer. */
export function newestPerModel(entries: readonly CachedAiAnswer[]): CachedAiAnswer[] {
  const byDoc = new Map<string, CachedAiAnswer>();
  for (const entry of entries) {
    const id = aiCacheDocId(entry.requestId, entry.modelId);
    const existing = byDoc.get(id);
    if (!existing || existing.savedAt < entry.savedAt) byDoc.set(id, entry);
  }
  return [...byDoc.values()];
}

/** In-memory saved answers, for tests and for builds without storage. */
export class MemoryAiAnswerCache implements AiAnswerCache {
  readonly saved: CachedAiAnswer[] = [];
  private readonly shared: CachedAiAnswer[];
  readonly lookups: Array<{ requestId: string; localOnly: boolean }> = [];

  constructor(options: { user?: CachedAiAnswer[]; shared?: CachedAiAnswer[] } = {}) {
    this.saved.push(...(options.user ?? []));
    this.shared = [...(options.shared ?? [])];
  }

  async find(requestId: string, options: AiCacheLookupOptions): Promise<AiCacheHit[]> {
    this.lookups.push({ requestId, localOnly: options.localOnly });
    const matching = (entries: CachedAiAnswer[], layer: SavedAnswerLayer): AiCacheHit[] =>
      newestPerModel(entries.filter((entry) => entry.requestId === requestId)).map((entry) => ({
        entry,
        layer,
      }));
    return orderCacheHits([...matching(this.saved, "user"), ...matching(this.shared, "public")]);
  }

  async save(entry: CachedAiAnswer): Promise<void> {
    this.saved.push(entry);
  }
}
