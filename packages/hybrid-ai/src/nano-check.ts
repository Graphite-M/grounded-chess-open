import type { AI } from "firebase/ai";
import {
  defaultModelFactory,
  HybridChessCoach,
  TelemetryLog,
  type HybridChessCoachOptions,
  type HybridModelFactory,
} from "./coach-service.js";
import { DEVICE_MODEL_NOT_READY_REASON } from "./failure-reasons.js";
import { inGameEngineLine, inGameKeyReason } from "./grounding.js";
import { NANO_CHECK_CASES, type NanoCheckCase } from "./nano-check-cases.js";
import type {
  CoachInferenceSource,
  CoachModeOverride,
  CoachResponse,
  RuntimePolicy,
} from "./types.js";

/**
 * The Gemini Nano check: a fixed list of Live Coach positions run one after
 * another through the real Live Coach path (the same prompt, request, answer
 * check and fallbacks the app uses), with Firebase AI Logic in on-device-only
 * mode, and a record of what happened to each. It uses a coach of its own
 * with no telemetry the app reads and no saved answers, so a check run is
 * never counted in the app's figures or saved as an answer.
 */

export type NanoCheckMode = "only_on_device" | "auto";

/**
 * What happened to one position:
 * - `accepted`: Gemini Nano answered and the answer passed the check;
 * - `rejected`: Gemini Nano answered and the answer failed the check;
 * - `timeout`: no answer within the deadline;
 * - `unavailable`: Gemini Nano is not ready on this device;
 * - `error`: another failure of the model call;
 * - `cloud_after_rejection`: auto mode only, Gemini Nano's answer was rejected
 *   and the cloud answered after it;
 * - `cloud_answered`: auto mode only, the cloud answered without a Gemini Nano
 *   rejection first.
 */
export type NanoCheckOutcome =
  | "accepted"
  | "rejected"
  | "timeout"
  | "unavailable"
  | "error"
  | "cloud_after_rejection"
  | "cloud_answered";

export interface NanoCheckRecord {
  caseId: string;
  label: string;
  category: string;
  mode: NanoCheckMode;
  outcome: NanoCheckOutcome;
  /** Time from the request to the answer the coach settled on, in milliseconds. */
  latencyMs: number;
  /** The check's reason for a rejection, or why there was no answer; null for an accepted answer. */
  reason: string | null;
  /** What the model wrote (the last reply, also when it was rejected); null when it wrote nothing. */
  modelText: string | null;
  /** The answer the Live Coach showed. */
  shownAnswer: { source: CoachInferenceSource; headline: string; explanation: string };
  /** Model-selected focus and approach against the deterministic local default. */
  teachingDecision: CoachResponse["liveTeachingDecision"];
  /** The engine's key-reason sentence for the position, which the answer is checked against. */
  engineKeyReason: string | null;
}

export interface NanoCheckSummary {
  total: number;
  accepted: number;
  rejected: number;
  timeout: number;
  unavailable: number;
  error: number;
  /** Median and maximum latency over every position of the on-device-only run, in milliseconds. */
  medianLatencyMs: number | null;
  maxLatencyMs: number | null;
}

export interface NanoCheckAutoRun {
  /** The position whose on-device-only answer was rejected, or null when none was. */
  caseId: string | null;
  attempts: NanoCheckRecord[];
  /** Gemini Nano's answer was rejected and the cloud answered after it. */
  fellThroughToCloud: boolean;
  note: string;
}

export interface NanoCheckReport {
  startedAt: string;
  finishedAt: string;
  userAgent: string;
  /** Plain description of what ran, for whoever reads the file. */
  description: string;
  records: NanoCheckRecord[];
  summary: NanoCheckSummary;
  auto: NanoCheckAutoRun;
}

function summarize(records: readonly NanoCheckRecord[]): NanoCheckSummary {
  const count = (outcome: NanoCheckOutcome) => records.filter((r) => r.outcome === outcome).length;
  const latencies = records.map((r) => r.latencyMs).sort((a, b) => a - b);
  const middle = Math.floor(latencies.length / 2);
  const median =
    latencies.length === 0
      ? null
      : latencies.length % 2 === 1
        ? latencies[middle]
        : Math.round((latencies[middle - 1] + latencies[middle]) / 2);
  return {
    total: records.length,
    accepted: count("accepted"),
    rejected: count("rejected"),
    timeout: count("timeout"),
    unavailable: count("unavailable"),
    error: count("error"),
    medianLatencyMs: median,
    maxLatencyMs: latencies.length === 0 ? null : latencies[latencies.length - 1],
  };
}

const TIMEOUT_REASON = /did not answer within|took too long/i;
const NOT_AVAILABLE_REASON = /LanguageModel API not available|not available in this environment/i;

/** Decides the outcome of one answer from what the coach returned. */
export function classifyNanoAnswer(response: CoachResponse, mode: NanoCheckMode, onDeviceRejectedFirst: boolean): NanoCheckOutcome {
  if (mode === "auto" && onDeviceRejectedFirst && response.inferenceSource === "in_cloud") {
    return "cloud_after_rejection";
  }
  if (mode === "auto" && response.inferenceSource === "in_cloud" && !response.rejectedModelAnswer) {
    return "cloud_answered";
  }
  if (response.inferenceSource === "on_device" && !response.rejectedModelAnswer) return "accepted";
  if (response.rejectedModelAnswer) return "rejected";
  const reason = response.fallbackReason ?? "";
  if (reason.includes(DEVICE_MODEL_NOT_READY_REASON) || NOT_AVAILABLE_REASON.test(reason)) return "unavailable";
  if (TIMEOUT_REASON.test(reason)) return "timeout";
  return "error";
}

/** One coach for the check, and the text of every model reply it received. */
export interface NanoCheckSession {
  /** Asks the Live Coach about one position; resolves with the answer and the model's reply texts. */
  explain(
    testCase: NanoCheckCase,
    signal?: AbortSignal,
  ): Promise<{ response: CoachResponse; replies: string[]; onDeviceRejectedFirst: boolean }>;
}

export interface NanoCheckSessionOptions {
  ai: AI | null;
  policy: RuntimePolicy;
  mode: NanoCheckMode;
  /** Replaces the real model, for tests. */
  modelFactory?: HybridModelFactory;
  isOnline?: () => boolean;
  onDeviceApiAvailable?: () => boolean;
  onDeviceReady?: () => Promise<boolean>;
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
  /** Deadlines of one model step, for tests; the app's own deadlines by default. */
  callDeadlinesMs?: HybridChessCoachOptions["callDeadlinesMs"];
  firstOnDeviceDeadlineMs?: number;
}

function modeOverrideFor(mode: NanoCheckMode): CoachModeOverride {
  return mode === "only_on_device" ? "only_on_device" : "auto";
}

/**
 * A coach for the check: the same `HybridChessCoach` the app uses, with no
 * saved answers and a telemetry log of its own, whose model factory keeps the
 * text of every reply so a rejected answer can be read afterwards.
 */
export function createNanoCheckSession(options: NanoCheckSessionOptions): { session: NanoCheckSession; coach: HybridChessCoach } {
  const replies: string[] = [];
  const base = options.modelFactory ?? defaultModelFactory;
  const telemetry = new TelemetryLog(5);
  const modelFactory: HybridModelFactory = (ai, params) => {
    const model = base(ai, params);
    return {
      async generateContent(request, singleRequestOptions) {
        const result = await model.generateContent(request, singleRequestOptions);
        try {
          replies.push(result.response.text());
        } catch {
          // A blocked or empty reply has no text to keep; the coach reports why.
        }
        return result;
      },
    };
  };
  const coach = new HybridChessCoach({
    ai: options.ai,
    policy: options.policy,
    modeOverride: modeOverrideFor(options.mode),
    telemetry,
    answerCache: null,
    modelFactory,
    isOnline: options.isOnline,
    onDeviceApiAvailable: options.onDeviceApiAvailable,
    onDeviceReady: options.onDeviceReady,
    wait: options.wait,
    now: options.now,
    callDeadlinesMs: options.callDeadlinesMs,
    firstOnDeviceDeadlineMs: options.firstOnDeviceDeadlineMs,
  });
  const session: NanoCheckSession = {
    async explain(testCase, signal) {
      replies.length = 0;
      const response = await coach.explainInGameFeedback({ ...testCase.input, signal });
      const last = telemetry.list().at(-1);
      return {
        response,
        replies: [...replies],
        onDeviceRejectedFirst: last?.onDeviceRejectedFirst === true,
      };
    },
  };
  return { session, coach };
}

function recordOf(
  testCase: NanoCheckCase,
  mode: NanoCheckMode,
  exchange: { response: CoachResponse; replies: string[]; onDeviceRejectedFirst: boolean },
  latencyMs: number,
): NanoCheckRecord {
  const { response } = exchange;
  const outcome = classifyNanoAnswer(response, mode, exchange.onDeviceRejectedFirst);
  const modelText = exchange.replies.at(-1) ?? null;
  const matingLineOnly = testCase.category === "mate unstoppable" && inGameKeyReason(testCase.input)?.kind === "allows_mate";
  return {
    caseId: testCase.id,
    label: matingLineOnly ? `Checkmate after ${testCase.input.playedSan}` : testCase.label,
    category: matingLineOnly ? "mate allowed" : testCase.category,
    mode,
    outcome,
    latencyMs,
    reason: outcome === "accepted" ? null : (response.fallbackReason ?? null),
    modelText,
    shownAnswer: {
      source: response.inferenceSource,
      headline: response.headline,
      explanation: response.explanation,
    },
    teachingDecision: response.liveTeachingDecision,
    engineKeyReason: inGameEngineLine(testCase.input),
  };
}

export interface RunNanoCheckOptions {
  /** One session in on-device-only mode, and one in auto mode for the fall-through run. */
  sessions: Record<NanoCheckMode, NanoCheckSession | null>;
  cases?: readonly NanoCheckCase[];
  /** How many times the rejected position may be asked in auto mode while Gemini Nano keeps answering it correctly. */
  autoAttempts?: number;
  now?: () => number;
  userAgent?: string;
  signal?: AbortSignal;
  onRecord?: (record: NanoCheckRecord, index: number, total: number) => void;
}

const DESCRIPTION =
  "Each position was run through the Live Coach with Firebase AI Logic in on-device-only mode (Gemini Nano). " +
  "An answer is accepted only when it passes the app's answer check. " +
  "Then the first position whose answer was rejected was asked again in auto mode with the cloud allowed, to see whether a Gemini Nano rejection falls through to the cloud. " +
  "Nothing here is counted in the app's figures or saved as an answer.";

async function timed<T>(now: () => number, run: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const started = now();
  const value = await run();
  return { value, ms: Math.max(1, now() - started) };
}

/**
 * Runs the check: every position once in on-device-only mode, one after
 * another, then the auto-mode fall-through run for the first rejected
 * position, if there was one. A rejection is never produced on purpose: when
 * every answer passed, the auto run says that nothing was rejected.
 */
export async function runNanoCheck(options: RunNanoCheckOptions): Promise<NanoCheckReport> {
  const cases = options.cases ?? NANO_CHECK_CASES;
  const now = options.now ?? Date.now;
  const startedAt = new Date(now()).toISOString();
  const records: NanoCheckRecord[] = [];
  const only = options.sessions.only_on_device;
  if (!only) throw new Error("The check needs an on-device-only session.");

  for (const [index, testCase] of cases.entries()) {
    if (options.signal?.aborted) break;
    const { value, ms } = await timed(now, () => only.explain(testCase, options.signal));
    const record = recordOf(testCase, "only_on_device", value, ms);
    records.push(record);
    options.onRecord?.(record, index, cases.length);
  }

  const auto = await runAutoMode(options, cases, records, now);
  return {
    startedAt,
    finishedAt: new Date(now()).toISOString(),
    userAgent: options.userAgent ?? "",
    description: DESCRIPTION,
    records,
    summary: summarize(records),
    auto,
  };
}

async function runAutoMode(
  options: RunNanoCheckOptions,
  cases: readonly NanoCheckCase[],
  records: readonly NanoCheckRecord[],
  now: () => number,
): Promise<NanoCheckAutoRun> {
  const rejected = records.find((record) => record.outcome === "rejected");
  const target = rejected ? cases.find((testCase) => testCase.id === rejected.caseId) : undefined;
  const auto = options.sessions.auto;
  if (!rejected || !target) {
    return {
      caseId: null,
      attempts: [],
      fellThroughToCloud: false,
      note: "No Gemini Nano answer was rejected, so there was nothing to fall through to the cloud.",
    };
  }
  if (!auto) {
    return {
      caseId: target.id,
      attempts: [],
      fellThroughToCloud: false,
      note: "The cloud is not available here, so the fall-through run was skipped.",
    };
  }
  const attempts: NanoCheckRecord[] = [];
  const limit = Math.max(1, options.autoAttempts ?? 3);
  for (let attempt = 0; attempt < limit; attempt++) {
    if (options.signal?.aborted) break;
    const { value, ms } = await timed(now, () => auto.explain(target, options.signal));
    const record = recordOf(target, "auto", value, ms);
    attempts.push(record);
    if (record.outcome === "cloud_after_rejection") break;
  }
  const fellThroughToCloud = attempts.some((record) => record.outcome === "cloud_after_rejection");
  return {
    caseId: target.id,
    attempts,
    fellThroughToCloud,
    note: fellThroughToCloud
      ? "Gemini Nano's answer was rejected and the cloud answered after it."
      : `Gemini Nano's answer was not rejected again in ${attempts.length} ${attempts.length === 1 ? "try" : "tries"}, so no fall-through happened.`,
  };
}
