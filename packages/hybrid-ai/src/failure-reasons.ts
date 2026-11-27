import { AIError, AIErrorCode } from "firebase/ai";
import type { CloudBlock, HybridInferenceMode, TelemetryTask } from "./types.js";

/** Where a model attempt ran. */
export type AttemptPlace = "on_device" | "in_cloud";

/**
 * A model call that passed its deadline. `place` is where the call was
 * running, so a stuck Gemini Nano call is followed by the cloud, and a stuck
 * cloud call is not reported as the device's.
 */
export class ModelDeadlineError extends Error {
  readonly deadlineMs: number;
  readonly place: AttemptPlace;

  constructor(deadlineMs: number, place: AttemptPlace) {
    super(`No answer within ${formatDeadline(deadlineMs)}.`);
    this.name = "TimeoutError";
    this.deadlineMs = deadlineMs;
    this.place = place;
  }
}

/** "20 s", or "0.25 s" for deadlines under a second. */
export function formatDeadline(ms: number): string {
  const seconds = ms / 1000;
  return `${Number.isInteger(seconds) ? seconds : Number(seconds.toFixed(2))} s`;
}

/** Why no cloud model was asked, as the first sentence of the route log line. */
export function describeCloudBlock(block: CloudBlock): string {
  switch (block) {
    case "simulated_offline":
      return "Simulated offline, so no cloud model was asked.";
    case "offline":
    default:
      return "Offline, so no cloud model was asked.";
  }
}

export const DEVICE_MODEL_NOT_READY_REASON = "Gemini Nano is not ready on this device.";

/** One failed model attempt, in plain English, plus what is worth trying next. */
export interface ModelFailure {
  reason: string;
  place: AttemptPlace;
  /** Cloud model the attempt asked for. */
  cloudModel: string;
  /** Another model (the cloud after the device, or the fast cloud model) may answer. */
  tryAnotherModel: boolean;
  /**
   * The model is busy (HTTP 5xx, or 429 with a short RetryInfo), so the same
   * cloud model may be asked again after at least this long (0: no server
   * minimum; `busyRetryDelayMs` sets the backoff), or null when it must not be.
   */
  retrySameAfterMs: number | null;
}

const ON_DEVICE_MODEL_NAME = "Gemini Nano";
const MAX_RETRY_WAIT_MS = 3_000;

/** What each feature's answers are checked against. */
const CHECKED_EVIDENCE: Record<TelemetryTask, string> = {
  explain_move: "the engine's line or the checked facts",
  explain_move_stream: "the engine's line or the checked facts",
  counterfactual: "the engine's checked lines",
  puzzle_hint: "the puzzle's checked facts",
  in_game_feedback: "the checked facts for this move",
  deep_review: "this game or the engine's review",
  scouting_report: "the opponent's imported games",
};

function modelName(place: AttemptPlace, cloudModel: string): string {
  return place === "on_device" ? ON_DEVICE_MODEL_NAME : cloudModel;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  return String(err);
}

/** The server's own message inside an SDK fetch error, first sentence only. */
function serverSentence(message: string): string {
  const afterStatus = /\]\s*([^]*)$/.exec(message)?.[1] ?? message;
  const withoutCode = afterStatus.replace(/\s*\(AI\/[a-z-]+\)\s*$/i, "").trim();
  const first = (/^(.*?[.!?])(?:\s|$)/.exec(withoutCode)?.[1] ?? withoutCode).replace(
    /[.!?]$/,
    "",
  );
  return first.length > 140 ? `${first.slice(0, 137)}…` : first;
}

function isTimeout(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === "AbortError" || err.name === "TimeoutError") &&
    /timeout|timed out/i.test(err.message)
  );
}

/** Seconds from a google.rpc.RetryInfo detail ("1.28s"), as milliseconds. */
function retryInfoDelayMs(err: AIError): number | null {
  for (const detail of err.customErrorData?.errorDetails ?? []) {
    const delay = detail["retryDelay"];
    if (typeof delay === "string") {
      const seconds = Number.parseFloat(delay);
      if (Number.isFinite(seconds)) return Math.round(seconds * 1000);
    }
  }
  return null;
}

/** "daily" or "per-minute" from a google.rpc.QuotaFailure detail, or null. */
function quotaWindow(err: AIError): "daily" | "per-minute" | null {
  for (const detail of err.customErrorData?.errorDetails ?? []) {
    const violations = detail["violations"];
    if (!Array.isArray(violations)) continue;
    for (const violation of violations) {
      const quotaId: unknown =
        violation !== null && typeof violation === "object" && "quotaId" in violation
          ? violation.quotaId
          : null;
      if (typeof quotaId !== "string") continue;
      if (/PerDay/i.test(quotaId)) return "daily";
      if (/PerMinute/i.test(quotaId)) return "per-minute";
    }
  }
  return null;
}

/**
 * Where a failed attempt ran. Fetch errors carry an HTTP status or name the
 * cloud request; anything else in a hybrid mode came from the device model.
 */
export function failedAttemptPlace(
  err: unknown,
  mode: HybridInferenceMode,
): AttemptPlace {
  if (err instanceof ModelDeadlineError) return err.place;
  if (mode === "only_in_cloud") return "in_cloud";
  if (mode === "only_on_device") return "on_device";
  if (err instanceof AIError) {
    if (
      err.code === AIErrorCode.FETCH_ERROR ||
      err.code === AIErrorCode.API_NOT_ENABLED ||
      err.code === AIErrorCode.RESPONSE_ERROR ||
      err.customErrorData?.status !== undefined ||
      err.message.includes("Error fetching from")
    ) {
      return "in_cloud";
    }
  }
  if (isTimeout(err)) return "in_cloud";
  return "on_device";
}

/** Plain-English reason for a model call that threw. */
export function describeModelFailure(
  err: unknown,
  place: AttemptPlace,
  cloudModel: string,
): ModelFailure {
  const name = modelName(place, cloudModel);
  const base = { place, cloudModel };

  // A stuck model is not asked again: the next model or the offline coach answers.
  if (err instanceof ModelDeadlineError) {
    return {
      ...base,
      reason: `${name} did not answer within ${formatDeadline(err.deadlineMs)}.`,
      tryAnotherModel: true,
      retrySameAfterMs: null,
    };
  }

  if (place === "on_device") {
    return {
      ...base,
      reason: `${name} could not answer (${serverSentence(errorMessage(err))}).`,
      tryAnotherModel: true,
      retrySameAfterMs: null,
    };
  }

  if (isTimeout(err)) {
    return {
      ...base,
      reason: `${name} took too long to answer.`,
      tryAnotherModel: true,
      retrySameAfterMs: null,
    };
  }

  if (!(err instanceof AIError)) {
    return {
      ...base,
      reason: `${name} failed (${serverSentence(errorMessage(err))}).`,
      tryAnotherModel: true,
      retrySameAfterMs: null,
    };
  }

  if (err.code === AIErrorCode.API_NOT_ENABLED) {
    return {
      ...base,
      reason: "Firebase AI Logic is not enabled for this project.",
      tryAnotherModel: false,
      retrySameAfterMs: null,
    };
  }

  const status = err.customErrorData?.status;
  const sentence = serverSentence(err.message);
  if (status === 429) {
    const delay = retryInfoDelayMs(err);
    const span = quotaWindow(err);
    return {
      ...base,
      reason: `${name} is over its ${span ? `${span} ` : ""}request quota (429).`,
      tryAnotherModel: true,
      retrySameAfterMs: delay !== null && delay <= MAX_RETRY_WAIT_MS ? delay : null,
    };
  }
  if (status !== undefined && status >= 500) {
    return {
      ...base,
      reason: `${name} is overloaded right now (${status}).`,
      tryAnotherModel: true,
      retrySameAfterMs: 0,
    };
  }
  if (status === 401 || status === 403) {
    const appCheck = /app ?check/i.test(err.message);
    return {
      ...base,
      reason: appCheck
        ? `App Check rejected the request to ${name} (${status}).`
        : `${name} refused access (${status}: ${sentence}).`,
      tryAnotherModel: false,
      retrySameAfterMs: null,
    };
  }
  if (status === 404) {
    return {
      ...base,
      reason: `${name} is not available to this project (404).`,
      tryAnotherModel: true,
      retrySameAfterMs: null,
    };
  }
  if (status !== undefined) {
    return {
      ...base,
      reason: `${name} rejected the request (${status}: ${sentence}).`,
      tryAnotherModel: true,
      retrySameAfterMs: null,
    };
  }
  if (err.code === AIErrorCode.RESPONSE_ERROR) {
    return {
      ...base,
      reason: `${name} blocked its answer (${sentence}).`,
      tryAnotherModel: true,
      retrySameAfterMs: null,
    };
  }
  if (/failed to fetch|networkerror|network request failed|load failed/i.test(err.message)) {
    return {
      ...base,
      reason: "Could not reach the cloud (network error).",
      tryAnotherModel: false,
      retrySameAfterMs: null,
    };
  }
  return {
    ...base,
    reason: `${name} failed (${sentence}).`,
    tryAnotherModel: true,
    retrySameAfterMs: null,
  };
}

/** Plain-English reason for an answer that arrived empty, cut off or with fields missing. */
export function describeIncompleteAnswer(
  place: AttemptPlace,
  cloudModel: string,
  missingFields: string[],
  allFieldCount: number,
  finishReason: string | undefined,
): ModelFailure {
  const name = modelName(place, cloudModel);
  const nothing = missingFields.length >= allFieldCount;
  const cutOff = finishReason === "MAX_TOKENS";
  const unsupportedFormat = missingFields.some((field) => /required JSON format/.test(field));
  const missing = missingFields.join(", ");
  let reason: string;
  if (unsupportedFormat) {
    reason = `${name} returned an answer in an unsupported format.`;
  } else if (cutOff && nothing) {
    reason = `${name} used its whole output limit before writing an answer.`;
  } else if (cutOff) {
    reason = `${name} hit its output limit before finishing (missing ${missing}).`;
  } else if (nothing) {
    reason = `${name} returned an empty answer${finishReason ? ` (${finishReason})` : ""}.`;
  } else {
    reason = `${name} returned an incomplete answer (missing ${missing}).`;
  }
  return {
    reason,
    place,
    cloudModel,
    tryAnotherModel: true,
    retrySameAfterMs: null,
  };
}

/** The phrases the move check gives when an answer is not about the move played. */
const PLAYED_MOVE_PROBLEM = /^(?:explained .+, not the move played|did not name the move played) \(/;

/**
 * Plain-English reason for an answer the verifier rejected, naming the moves or
 * numbers it could not find in what the feature checks against.
 */
export function describeRejection(
  place: AttemptPlace,
  task: TelemetryTask,
  flagged: string[],
  details: { missingFacts?: string[]; contradictions?: string[] } = {},
): string {
  const who = place === "on_device" ? "On-device answer" : "Cloud answer";
  const evidence = CHECKED_EVIDENCE[task];
  const moves = flagged.filter((item) => !/^(?:Elo|games):/.test(item));
  const numbers = flagged
    .filter((item) => /^(?:Elo|games):/.test(item))
    .map((item) => {
      const [kind, value] = item.split(":");
      return kind === "Elo" ? `${value} Elo` : `${value} games`;
    });
  const parts: string[] = [];
  if (moves.length > 0) {
    parts.push(
      `named ${moves.length === 1 ? "a move" : "moves"} not in ${evidence} (${moves.join(", ")})`,
    );
  }
  if (numbers.length > 0) {
    parts.push(`cited numbers not in ${evidence} (${numbers.join(", ")})`);
  }
  const missing = details.missingFacts ?? [];
  if (missing.length > 0) {
    parts.push(`left out the key reason (${missing.join("; ")})`);
  }
  const contradictions = details.contradictions ?? [];
  const wrongMove = contradictions.filter((item) => PLAYED_MOVE_PROBLEM.test(item));
  const otherContradictions = contradictions.filter((item) => !PLAYED_MOVE_PROBLEM.test(item));
  parts.push(...wrongMove);
  if (otherContradictions.length > 0) {
    parts.push(`contradicted the checked facts (${otherContradictions.join(", ")})`);
  }
  return `${who} rejected: ${parts.join(" and ") || `failed the check against ${evidence}`}.`;
}

/** The saved-answer step found nothing for this request. */
export const NO_SAVED_ANSWER_REASON = "No saved answer for this request.";

/** The saved-answer step hit its deadline or failed to read. */
export const SAVED_ANSWERS_UNREADABLE_REASON = "Saved answers could not be read in time.";

/**
 * Why a saved answer is shown: no checked answer came back now, so the saved
 * one is shown, naming its model, its date and, for the shared demo answers,
 * that it is one of them. `date` is formatted by the caller ("25 Nov").
 */
export function describeSavedAnswer(modelId: string, layer: "user" | "public", date: string): string {
  const name = modelId === "gemini-nano" ? ON_DEVICE_MODEL_NAME : modelId;
  const kind = layer === "public" ? "saved demo answer" : "saved answer";
  return `No checked answer came back, so a ${kind} from ${name} (${date}) is shown.`;
}

/** Saved answers that failed the check against the current request are never shown. */
export function describeRefusedSavedAnswers(task: TelemetryTask, count: number): string {
  const evidence = CHECKED_EVIDENCE[task];
  return count === 1
    ? `A saved answer failed the check against ${evidence}, so it was not shown.`
    : `${count} saved answers failed the check against ${evidence}, so none was shown.`;
}

/**
 * Route log notes with repeats folded: the same reason several times in a row
 * (a busy model asked again) reads "gemini-3.5-flash-lite is overloaded right
 * now (500, 3 tries)." instead of three identical sentences.
 */
export function foldRepeatedNotes(notes: readonly string[]): string[] {
  const folded: Array<{ note: string; count: number }> = [];
  for (const note of notes) {
    const last = folded[folded.length - 1];
    if (last && last.note === note) last.count++;
    else folded.push({ note, count: 1 });
  }
  return folded.map(({ note, count }) => {
    if (count === 1) return note;
    if (note.endsWith(").")) return `${note.slice(0, -2)}, ${count} tries).`;
    return `${note.replace(/[.!?]$/, "")} (${count} tries).`;
  });
}
