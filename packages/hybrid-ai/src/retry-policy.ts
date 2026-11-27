import { ALLOWED_CLOUD_MODELS } from "./config.js";

/**
 * How long to wait before asking a busy cloud model again (HTTP 500/503, or
 * 429 with a short RetryInfo). Google recommends retrying transient Gemini API
 * errors (429 and 5xx, never 400/403) with exponential backoff, random jitter
 * and a maximum number of attempts:
 * https://aistudio.google.com/docs/troubleshooting#retry-strategy
 * (formerly https://ai.google.dev/gemini-api/docs/troubleshooting), and per
 * status code: https://aistudio.google.com/docs/api-errors
 *
 * The bounded waits keep a retry within the current step's deadline and leave
 * time for the next model or the offline coach to answer.
 */
export const BUSY_RETRY_BACKOFF_MS: readonly number[] = [1_500, 4_000];

/** Each wait is spread by up to ±20 % so that clients do not retry in step. */
export const BUSY_RETRY_JITTER = 0.2;

/**
 * Milliseconds to wait before retry number `retryIndex` (0 for the first
 * retry), or null when every retry for this model has been used. The wait is
 * never shorter than `serverMinimumMs` (a RetryInfo delay from the server).
 */
export function busyRetryDelayMs(
  retryIndex: number,
  serverMinimumMs: number,
  random: () => number,
): number | null {
  const base = BUSY_RETRY_BACKOFF_MS[retryIndex];
  if (base === undefined) return null;
  const spread = 1 - BUSY_RETRY_JITTER + 2 * BUSY_RETRY_JITTER * clampUnit(random());
  return Math.max(serverMinimumMs, Math.round(base * spread));
}

/**
 * A retried call must still have this much of its step's deadline left when it
 * starts, or it is not worth starting: a quarter of the deadline (5 s of the
 * Live Coach's 20 s, about 11 s of the 45 s for reviews and scouting).
 */
export function minimumRetrySliceMs(deadlineMs: number): number {
  return Math.round(deadlineMs / 4);
}

/** Free-tier daily request limit is tight (20 a day), so it is the last choice. */
const LAST_RESORT_CLOUD_MODELS: ReadonlySet<string> = new Set(["gemini-4-hydrogen"]);

/**
 * The one extra cloud model asked when the routed model is also the fallback
 * model and it stayed busy: the first allowed model not yet asked in this
 * answer, with gemini-4-hydrogen last. Null when every allowed model was asked.
 */
export function pickExtraCloudModel(alreadyAsked: ReadonlySet<string>): string | null {
  const ordered = [
    ...ALLOWED_CLOUD_MODELS.filter((model) => !LAST_RESORT_CLOUD_MODELS.has(model)),
    ...ALLOWED_CLOUD_MODELS.filter((model) => LAST_RESORT_CLOUD_MODELS.has(model)),
  ];
  return ordered.find((model) => !alreadyAsked.has(model)) ?? null;
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.min(1, Math.max(0, value));
}
