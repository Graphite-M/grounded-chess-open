import {
  getGenerativeModel,
  InferenceMode,
  InferenceSource,
  type AI,
  type GenerateContentResult,
  type GenerateContentStreamResult,
  type GenerativeModel,
  type HybridParams,
  type ObjectSchema,
  type SingleRequestOptions,
} from "firebase/ai";
import {
  buildAiCacheRequest,
  cachedAnswerModelId,
  toCachedPayload,
  AI_CACHE_SCHEMA_VERSION,
  type AiAnswerCache,
  type AiCacheHit,
  type AiCacheRequest,
} from "./answer-cache.js";
import { formatSavedAnswerDate } from "./answer-source.js";
import {
  cloudModelProfile,
  DEFAULT_RUNTIME_POLICY,
  ensureWindowPolyfill,
} from "./config.js";
import {
  checkChromeNanoStatus,
  DEFAULT_ON_DEVICE_EXPECTED_IO,
  getChromeLanguageModelAPI,
  warmUpOnDeviceModel,
} from "./device-status.js";
import {
  buildCounterfactualPrompt,
  buildDeepReviewPrompt,
  counterfactualPromptFacts,
  deepReviewPromptFacts,
  moveExplanationPromptFacts,
  puzzleHintPromptFacts,
  scoutingPromptFacts,
  buildDeterministicCounterfactualFallback,
  buildDeterministicDeepReviewFallback,
  buildDeterministicMoveFallback,
  buildDeterministicPuzzleHintFallback,
  buildDeterministicScoutingFallback,
  buildMoveExplanationPrompt,
  buildPuzzleHintPrompt,
  buildScoutingReportPrompt,
  buildVerifiedStreamPreview,
  COACH_SYSTEM_INSTRUCTION,
  collectAllowedSansForCounterfactual,
  collectAllowedSansForMove,
  collectAllowedSansForPuzzleHint,
  COUNTERFACTUAL_SYSTEM_INSTRUCTION,
  DEEP_REVIEW_JSON_SCHEMA,
  DEEP_REVIEW_SCHEMA,
  DEEP_REVIEW_SYSTEM_INSTRUCTION,
  DEVICE_IN_GAME_FEEDBACK_SYSTEM_INSTRUCTION,
  MOVE_COACH_JSON_SCHEMA,
  MOVE_COACH_SCHEMA,
  parseCoachStructuredOutput,
  parseCompactCoachOutput,
  parseDeepReviewStructuredOutput,
  parseScoutingReportStructuredOutput,
  plainDeepReviewAnswer,
  plainScoutingAnswer,
  verifyDeepReviewAnswer,
  PUZZLE_HINT_SYSTEM_INSTRUCTION,
  SCOUTING_REPORT_JSON_SCHEMA,
  SCOUTING_REPORT_SCHEMA,
  SCOUTING_REPORT_SYSTEM_INSTRUCTION,
  calmCoachAnswer,
  FREE_BOARD_MAX_SENTENCES,
  verifyCounterfactualAnswer,
  verifyMoveExplanationAnswer,
  verifyPuzzleHintAnswer,
  moveExplanationClaimContext,
  stripEngineJargon,
  stripSpoilerFromHint,
  verifyCoachOutputGrounding,
  verifyScoutingReportGrounding,
  type DeepReviewStructuredPayload,
  type ParsedModelAnswer,
  type ScoutingReportStructuredPayload,
} from "./grounding.js";
import {
  describeCloudBlock,
  describeIncompleteAnswer,
  describeModelFailure,
  describeRejection,
  describeRefusedSavedAnswers,
  describeSavedAnswer,
  DEVICE_MODEL_NOT_READY_REASON,
  NO_SAVED_ANSWER_REASON,
  SAVED_ANSWERS_UNREADABLE_REASON,
  failedAttemptPlace,
  foldRepeatedNotes,
  formatDeadline,
  ModelDeadlineError,
  type AttemptPlace,
  type ModelFailure,
} from "./failure-reasons.js";
import type { ClaimCheckContext } from "./key-reason.js";
import { createLogger } from "./logger.js";
import {
  busyRetryDelayMs,
  minimumRetrySliceMs,
  pickExtraCloudModel,
} from "./retry-policy.js";
import {
  LIVE_TEACHING_DEVICE_INSTRUCTION,
  LIVE_TEACHING_DEVICE_JSON_SCHEMA,
  LIVE_TEACHING_JSON_SCHEMA,
  LIVE_TEACHING_SCHEMA,
  LIVE_TEACHING_SYSTEM_INSTRUCTION,
  buildLiveTeachingPrompt,
  defaultLiveTeachingSelection,
  liveTeachingDecisionEvidence,
  liveTeachingCacheFacts,
  parseLiveTeachingSelection,
  renderLiveTeachingSelection,
  verifyLiveTeachingSelection,
  type LiveTeachingSelection,
} from "./live-teaching.js";
import type {
  AnswerProvenance,
  AppCheckTokenCheck,
  CloudBlock,
  CoachInferenceSource,
  CoachModeOverride,
  CoachResponse,
  DeepGameReviewReport,
  DeviceModelStatus,
  ExplainCounterfactualInput,
  ExplainInGameFeedbackInput,
  ExplainMoveInput,
  ExplainPuzzleHintInput,
  GameReviewReport,
  GroundedCheckResult,
  HybridInferenceMode,
  OpponentScoutingReport,
  OpponentTwinProfile,
  RuntimePolicy,
  SavedAnswerInfo,
  TelemetryEntry,
  TelemetrySummary,
  TelemetryTask,
} from "./types.js";

const log = createLogger("coach");

export type TelemetryListener = (
  entries: TelemetryEntry[],
  summary: TelemetrySummary,
) => void;

/**
 * Fixed-capacity ring buffer of recent hybrid AI inference calls for the live
 * Hybrid Inference Telemetry Drawer.
 */
export class TelemetryLog {
  private readonly capacity: number;
  private entries: TelemetryEntry[] = [];
  private listeners = new Set<TelemetryListener>();
  private seq = 0;

  constructor(capacity = 50) {
    this.capacity = Math.max(1, capacity);
  }

  record(input: Omit<TelemetryEntry, "id" | "timestamp"> & { timestamp?: number }): TelemetryEntry {
    const entry: TelemetryEntry = {
      id: `tel-${++this.seq}-${Date.now()}`,
      timestamp: input.timestamp ?? Date.now(),
      task: input.task,
      source: input.source,
      modelSource: input.modelSource,
      rejected: input.rejected,
      modelId: input.modelId,
      modelLabel: input.modelLabel,
      savedAnswer: input.savedAnswer,
      requestedMode: input.requestedMode,
      latencyMs: Math.max(0, Math.round(input.latencyMs)),
      online: input.online,
      groundedPassed: input.groundedPassed,
      ...(input.onDeviceRejectedFirst ? { onDeviceRejectedFirst: true } : {}),
      fallbackReason: input.fallbackReason,
    };
    this.entries.push(entry);
    if (this.entries.length > this.capacity) {
      this.entries.splice(0, this.entries.length - this.capacity);
    }
    this.notify();
    return entry;
  }

  list(): TelemetryEntry[] {
    return [...this.entries];
  }

  getSummary(): TelemetrySummary {
    let onDeviceCalls = 0;
    let inCloudCalls = 0;
    let deterministicFallbackCalls = 0;
    let rejectedAnswers = 0;
    let latencySum = 0;
    let timedAnswers = 0;
    let modelAnswers = 0;
    let modelAnswersPassed = 0;

    for (const e of this.entries) {
      // Count the model that actually ran, even when its text was rejected.
      if (e.modelSource === "on_device") onDeviceCalls++;
      else if (e.modelSource === "in_cloud") inCloudCalls++;
      if (e.source === "deterministic_fallback") deterministicFallbackCalls++;
      if (e.rejected) rejectedAnswers++;
      if (e.modelSource !== null) {
        modelAnswers++;
        timedAnswers++;
        latencySum += e.latencyMs;
        if (e.groundedPassed) modelAnswersPassed++;
      }
      // A rejected Gemini Nano answer before the cloud's is one more model
      // answer that failed the check (its time is part of the entry's latency).
      if (e.onDeviceRejectedFirst) {
        onDeviceCalls++;
        rejectedAnswers++;
        modelAnswers++;
      }
    }

    const total = this.entries.length;
    const last = total > 0 ? this.entries[total - 1] : null;
    return {
      totalCalls: total,
      onDeviceCalls,
      inCloudCalls,
      deterministicFallbackCalls,
      rejectedAnswers,
      avgLatencyMs: timedAnswers > 0 ? Math.round(latencySum / timedAnswers) : null,
      moveCheckPassRate: modelAnswers > 0 ? modelAnswersPassed / modelAnswers : null,
      lastSource: last ? last.source : null,
      lastModelId: last && last.source === "in_cloud" ? last.modelId : null,
      lastModelLabel: last ? last.modelLabel : null,
      lastSavedAnswer: last ? last.savedAnswer : null,
    };
  }

  clear(): void {
    this.entries = [];
    this.notify();
  }

  subscribe(listener: TelemetryListener): () => void {
    this.listeners.add(listener);
    listener(this.list(), this.getSummary());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    const snapshot = this.list();
    const summary = this.getSummary();
    for (const listener of this.listeners) {
      try {
        listener(snapshot, summary);
      } catch {
        // Ignore subscriber errors.
      }
    }
  }
}

export interface RoutingDecisionInput {
  task: TelemetryTask;
  overrideMode: CoachModeOverride;
  policy: RuntimePolicy;
  /**
   * False when no cloud model may be asked (offline or simulated offline).
   * The route is then on-device only, whatever the mode or Remote Config says.
   */
  isOnline: boolean;
  totalPlies?: number;
  /** Chrome's `LanguageModel` exists in this context (defaults to true). */
  onDeviceApiAvailable?: boolean;
  /**
   * Gemini Nano is already downloaded and this request fits it (see
   * `promptFitsOnDevice`). In Auto mode the scouting report and the study
   * plan then ask Gemini Nano first, with the deep cloud model as backup.
   */
  onDeviceFirst?: boolean;
}

export interface RoutingDecision {
  sdkMode: InferenceMode;
  requestedModeLabel: HybridInferenceMode;
  cloudModel: string;
  offlineCapable: boolean;
  /** A cloud model may be asked on this route. */
  cloudAllowed: boolean;
  remoteConfigPolicySummary: string;
}

export function mapModeStringToSdkMode(mode: HybridInferenceMode): InferenceMode {
  switch (mode) {
    case "only_on_device":
      return InferenceMode.ONLY_ON_DEVICE;
    case "prefer_in_cloud":
      return InferenceMode.PREFER_IN_CLOUD;
    case "only_in_cloud":
      return InferenceMode.ONLY_IN_CLOUD;
    case "prefer_on_device":
    default:
      return InferenceMode.PREFER_ON_DEVICE;
  }
}

/**
 * The scouting report, and a study plan for a game of at least
 * `deepReviewMinMoves` plies, use the deep cloud model and, in Auto mode, ask
 * the cloud first unless Gemini Nano is downloaded and the prompt fits it.
 */
export function usesDeepCloudModel(
  task: TelemetryTask,
  totalPlies: number,
  policy: RuntimePolicy,
): boolean {
  return (
    task === "scouting_report" ||
    (task === "deep_review" && totalPlies >= policy.deepReviewMinMoves)
  );
}

/**
 * Tokens of a request that Gemini Nano is asked for at most: the system
 * instruction and prompt (estimated at 4 characters a token) plus the answer
 * budget. A conservative limit chosen for this app, well inside Chrome's
 * on-device session; it is not a measured model limit.
 */
export const ON_DEVICE_TOKEN_BUDGET = 2_048;

/** Rough token count of English prompt text: 4 characters a token, rounded up. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** True when a request fits `ON_DEVICE_TOKEN_BUDGET`. */
export function promptFitsOnDevice(request: {
  systemInstruction: string;
  prompt: string;
  maxOutputTokens: number;
}): boolean {
  return (
    estimateTokens(request.systemInstruction) +
      estimateTokens(request.prompt) +
      request.maxOutputTokens <=
    ON_DEVICE_TOKEN_BUDGET
  );
}

/**
 * Pure routing policy resolver combining Firebase Remote Config, user mode override,
 * connectivity state, and task complexity (`deepReviewMinMoves`).
 */
export function resolveRoutingDecision(
  input: RoutingDecisionInput,
): RoutingDecision {
  const {
    task,
    overrideMode,
    policy,
    isOnline,
    totalPlies = 0,
    onDeviceApiAvailable = true,
    onDeviceFirst = false,
  } = input;
  const qualifiesForDeepCloud = usesDeepCloudModel(task, totalPlies, policy);

  const cloudModel = qualifiesForDeepCloud
    ? policy.cloudDeepReviewModel
    : policy.cloudFallbackModel;

  let effectiveMode: HybridInferenceMode;
  if (overrideMode !== "auto") {
    effectiveMode = overrideMode;
  } else if (qualifiesForDeepCloud) {
    effectiveMode = onDeviceFirst ? "prefer_on_device" : "prefer_in_cloud";
  } else if (task === "in_game_feedback") {
    effectiveMode = "prefer_on_device";
  } else {
    effectiveMode = policy.hybridInferenceMode;
  }

  if (!isOnline) {
    // Offline (real or simulated): never a mode that can reach the network.
    // PREFER_ON_DEVICE would call the cloud whenever Gemini Nano is not ready.
    effectiveMode = "only_on_device";
  } else if (!onDeviceApiAvailable && effectiveMode === "prefer_on_device") {
    // No on-device model API in this context (for example an extension document
    // without `LanguageModel`): ask for the cloud honestly instead of
    // "preferring" a device model that cannot run.
    effectiveMode = "prefer_in_cloud";
  }

  const sdkMode = mapModeStringToSdkMode(effectiveMode);
  const offlineCapable = effectiveMode !== "only_in_cloud";

  return {
    sdkMode,
    requestedModeLabel: effectiveMode,
    cloudModel,
    offlineCapable,
    cloudAllowed: isOnline && effectiveMode !== "only_on_device",
    remoteConfigPolicySummary: `${policy.source}:${policy.hybridInferenceMode}|fallback=${policy.cloudFallbackModel}|deep=${policy.cloudDeepReviewModel}(min=${policy.deepReviewMinMoves})`,
  };
}

/**
 * Minimal model interface used internally so unit tests can inject deterministic fakes.
 */
export interface GenerativeModelLike {
  generateContent(
    request: string,
    singleRequestOptions?: SingleRequestOptions,
  ): Promise<
    Pick<GenerateContentResult, "response"> | {
      response: {
        text: () => string;
        inferenceSource?: InferenceSource;
        usageMetadata?: { totalTokenCount?: number };
        candidates?: ReadonlyArray<{ finishReason?: string }>;
      };
    }
  >;
  generateContentStream?(
    request: string,
    singleRequestOptions?: SingleRequestOptions,
  ): Promise<
    | GenerateContentStreamResult
    | {
        stream: AsyncIterable<{ text: () => string; inferenceSource?: InferenceSource }>;
        response: Promise<{
          text: () => string;
          inferenceSource?: InferenceSource;
          usageMetadata?: { totalTokenCount?: number };
          candidates?: ReadonlyArray<{ finishReason?: string }>;
        }>;
      }
  >;
}

interface CoachTextPayload {
  headline: string;
  explanation: string;
  tacticalPlan: string;
}

export type HybridModelFactory = (
  ai: AI,
  params: HybridParams,
) => GenerativeModelLike;

export interface HybridChessCoachOptions {
  ai: AI | null;
  policy?: RuntimePolicy;
  modeOverride?: CoachModeOverride;
  telemetry?: TelemetryLog;
  isOnline?: () => boolean;
  /**
   * Why no cloud model may be asked right now, or null when it may. Read before
   * every model call. Defaults to "offline" whenever `isOnline` returns false.
   */
  cloudBlock?: () => CloudBlock | null;
  /** Revalidates App Check before a cloud-capable attempt. Omit for legacy/offline callers. */
  cloudReadiness?: () => Promise<AppCheckTokenCheck>;
  modelFactory?: HybridModelFactory;
  /** Whether Chrome's on-device model API exists here; detected at runtime by default. */
  onDeviceApiAvailable?: () => boolean;
  /**
   * Gemini Nano is downloaded and can answer now (no download would start).
   * Checked with Chrome's `LanguageModel.availability()` by default.
   */
  onDeviceReady?: () => Promise<boolean>;
  /** Pause before asking a busy model again; a real timer by default. */
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Per-feature deadline of one model step; `DEFAULT_CALL_DEADLINES_MS` by default. */
  callDeadlinesMs?: Partial<Record<TelemetryTask, number>>;
  /**
   * Deadline of the first Gemini Nano request of a visit, while the model has
   * not yet been loaded by a warm-up or an answer;
   * `FIRST_ON_DEVICE_DEADLINE_MS` by default.
   */
  firstOnDeviceDeadlineMs?: number;
  /** Clock for the deadline of a step's retries; `Date.now` by default. */
  now?: () => number;
  /** Source of the backoff jitter, in [0, 1); `Math.random` by default. */
  random?: () => number;
  /**
   * Saved answers: every verified model answer is saved here, and when no
   * model answers, a saved answer for the same request is shown (labelled as
   * saved) before the offline coach. None by default.
   */
  answerCache?: AiAnswerCache | null;
  /** How long the saved-answer lookup may take; `SAVED_ANSWER_LOOKUP_MS` by default. */
  savedAnswerLookupMs?: number;
}

/**
 * The saved-answer lookup runs only after the models failed, so it gets a
 * short deadline of its own: the offline coach answers if it takes longer.
 */
export const SAVED_ANSWER_LOOKUP_MS = 4_000;
/** Maximum time a cloud-capable first request waits for Firebase configuration and policy. */
export const SERVICE_STARTUP_WAIT_MS = 12_000;

/**
 * Streaming progress. Raw model text never leaves the coach: `verifiedPreview`
 * is the readable part of the answer so far, cut at a word boundary, and it is
 * only emitted while every move it names passes the move check.
 */
export interface StreamChunkEvent {
  verifiedPreview: string;
  sourceHint?: CoachInferenceSource;
}

function defaultIsOnline(): boolean {
  if (typeof navigator !== "undefined" && typeof navigator.onLine === "boolean") {
    return navigator.onLine;
  }
  return true;
}

export function defaultModelFactory(ai: AI, params: HybridParams): GenerativeModel {
  ensureWindowPolyfill();
  return getGenerativeModel(ai, params);
}

async function defaultOnDeviceReady(): Promise<boolean> {
  return (await checkChromeNanoStatus()).ready;
}

/**
 * Builds strict SDK-compliant `HybridParams` for `@firebase/ai@3.1.0`:
 * - Cloud config ONLY inside `inCloudParams`
 * - ZERO deprecated/forbidden Gemini 3.x/4.x params (`temperature`, `topP`, `topK`, `presencePenalty`, `frequencyPenalty`)
 * - Thinking models get their thinking level and extra output room on top of
 *   the answer budget (see `cloudModelProfile`)
 * - On-device config ONLY inside `onDeviceParams`
 */
export function buildHybridModelParams(options: {
  mode: InferenceMode;
  cloudModel: string;
  systemInstruction: string;
  /** The on-device system instruction, when Gemini Nano gets a shorter one than the cloud. */
  deviceSystemInstruction?: string;
  maxOutputTokens: number;
  responseSchema: ObjectSchema;
  responseConstraint: object;
}): HybridParams {
  const profile = cloudModelProfile(options.cloudModel);
  return {
    mode: options.mode,
    inCloudParams: {
      model: options.cloudModel,
      systemInstruction: options.systemInstruction,
      generationConfig: {
        maxOutputTokens: options.maxOutputTokens + profile.thinkingHeadroomTokens,
        responseMimeType: "application/json",
        responseSchema: options.responseSchema,
        ...(profile.thinkingLevel
          ? { thinkingConfig: { thinkingLevel: profile.thinkingLevel } }
          : {}),
      },
    },
    onDeviceParams: {
      createOptions: {
        expectedInputs: DEFAULT_ON_DEVICE_EXPECTED_IO.expectedInputs,
        expectedOutputs: DEFAULT_ON_DEVICE_EXPECTED_IO.expectedOutputs,
        initialPrompts: [
          {
            role: "system",
            content: [
              { type: "text", value: options.deviceSystemInstruction ?? options.systemInstruction },
            ],
          },
        ],
      },
      promptOptions: {
        responseConstraint: options.responseConstraint,
      },
    },
  };
}

function mapInferenceSource(
  rawSource: InferenceSource | undefined,
  requestedMode: HybridInferenceMode,
): AttemptPlace {
  if (rawSource === InferenceSource.ON_DEVICE) {
    return "on_device";
  }
  if (rawSource === InferenceSource.IN_CLOUD) {
    return "in_cloud";
  }
  // firebase/ai always sets `inferenceSource` (it defaults to IN_CLOUD), so this
  // branch only runs for models that are not the SDK. Without a report, only the
  // ONLY_ON_DEVICE mode guarantees where the answer came from.
  return requestedMode === "only_on_device" ? "on_device" : "in_cloud";
}

type AnswerLabelKind = "default" | "deep_review" | "scouting_report";

function formatModelLabel(
  source: CoachInferenceSource,
  cloudModel: string,
  kind: AnswerLabelKind = "default",
): string {
  if (source === "on_device") {
    return "Gemini Nano (on device)";
  }
  if (source === "in_cloud") {
    if (kind === "deep_review") return `${cloudModel} (cloud review)`;
    if (kind === "scouting_report") return `${cloudModel} (cloud scouting)`;
    return `${cloudModel} (cloud)`;
  }
  return "Offline coach (no AI)";
}

function attemptModelName(place: AttemptPlace, cloudModel: string): string {
  return place === "on_device" ? "Gemini Nano" : cloudModel;
}

function isAbortError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === "AbortError" || err.message.toLowerCase().includes("aborted"))
  );
}

function abortError(): Error {
  return new DOMException("The request was cancelled.", "AbortError");
}

function defaultWait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * At most this many model calls per answer: Gemini Nano, the routed cloud
 * model and up to two retries of it while it is busy, and one other cloud
 * model. The deadlines below bound the wait long before this cap is reached.
 */
const MAX_MODEL_CALLS = 5;

/**
 * Deadline for one model step, per feature. A step is one model: its first
 * call and every retry of it while it is busy share this deadline, so a
 * backoff never makes the step longer. Another model starts a new step. With
 * at most three steps per answer (Gemini Nano, the routed cloud model, one
 * other cloud model), the longest wait before the offline coach answers is
 * bounded. Live answers on 25.11.2026 took 1–2 s (Live Coach) and about 6 s
 * (study plan). The scouting report has 25 s: its prompt is short, and on the
 * free tier a scouting call either answered or hung for the whole 45 s it
 * used to have, so a hang now reaches a saved answer or the offline coach
 * sooner. Both busy-model backoffs (about 1.5 s and 4 s) still fit in it.
 */
export const DEFAULT_CALL_DEADLINES_MS: Readonly<Record<TelemetryTask, number>> = {
  explain_move: 20_000,
  explain_move_stream: 20_000,
  counterfactual: 20_000,
  puzzle_hint: 20_000,
  in_game_feedback: 20_000,
  deep_review: 45_000,
  scouting_report: 25_000,
};

/** Output budget for a structured scouting report. */
export const SCOUTING_REPORT_MAX_OUTPUT_TOKENS = 400;

/** Extra time for a first on-device request before the model has generated an answer. */
export const FIRST_ON_DEVICE_DEADLINE_MS = 45_000;

/** Deadline of the warm-up generation, which only loads the model and is never an answer. */
export const WARM_UP_GENERATION_DEADLINE_MS = 60_000;

/** The warm-up generation's prompt: the shortest request that still loads the model. */
export const WARM_UP_GENERATION_PROMPT = "Reply with OK.";

/** What a warm-up generation did; it is never a coach answer. */
export type DeviceWarmUpOutcome =
  | { kind: "done"; generationMs: number }
  | { kind: "skipped"; reason: string }
  | { kind: "failed"; reason: string };

/**
 * Runs one model call against its own deadline. The SDK's request timeout is
 * not enough: it stops at the first response bytes, does not cover a stream
 * or an on-device call, and does not cover the App Check token wait. At the
 * deadline the call's signal is aborted (cancelling a cloud fetch) and the
 * returned promise rejects with `ModelDeadlineError`; anything the abandoned
 * call does later is ignored. The caller's own cancellation rejects at once.
 */
function runWithDeadline<T>(
  deadline: CallDeadline,
  place: AttemptPlace,
  callerSignal: AbortSignal | undefined,
  run: (signal: AbortSignal, expired: () => boolean) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const signal = callerSignal
    ? AbortSignal.any([callerSignal, controller.signal])
    : controller.signal;
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let removeCallerListener = (): void => undefined;

  const work = run(signal, () => expired);
  // The abandoned call may still reject after the deadline; nothing waits for it.
  work.catch(() => undefined);

  const limit = new Promise<never>((neverResolves, reject) => {
    if (callerSignal?.aborted) {
      reject(abortError());
      return;
    }
    const onCallerAbort = () => reject(abortError());
    callerSignal?.addEventListener("abort", onCallerAbort, { once: true });
    removeCallerListener = () => callerSignal?.removeEventListener("abort", onCallerAbort);
    timer = setTimeout(() => {
      expired = true;
      reject(new ModelDeadlineError(deadline.stepMs, place));
      controller.abort();
    }, Math.max(0, deadline.remainingMs));
  });

  return Promise.race([work, limit]).finally(() => {
    clearTimeout(timer);
    removeCallerListener();
  });
}

/** Thrown when a step without a model (the saved-answer lookup) passes its own limit. */
class StepLimitError extends Error {
  constructor(limitMs: number) {
    super(`No result within ${limitMs} ms.`);
    this.name = "TimeoutError";
  }
}

/** Waits for `work` at most `limitMs`; the caller's cancellation rejects at once. */
function runWithLimit<T>(limitMs: number, callerSignal: AbortSignal | undefined, work: Promise<T>): Promise<T> {
  work.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let removeCallerListener = (): void => undefined;
  const limit = new Promise<never>((neverResolves, reject) => {
    if (callerSignal?.aborted) {
      reject(abortError());
      return;
    }
    const onCallerAbort = () => reject(abortError());
    callerSignal?.addEventListener("abort", onCallerAbort, { once: true });
    removeCallerListener = () => callerSignal?.removeEventListener("abort", onCallerAbort);
    timer = setTimeout(() => reject(new StepLimitError(limitMs)), Math.max(0, limitMs));
  });
  return Promise.race([work, limit]).finally(() => {
    clearTimeout(timer);
    removeCallerListener();
  });
}

/**
 * Time left for one model call: what remains of its step's deadline
 * (`remainingMs`), and the step's whole deadline (`stepMs`), which a reason
 * names ("did not answer within 20 s") even when a retry had less of it left.
 */
interface CallDeadline {
  remainingMs: number;
  stepMs: number;
}

/** One model call: an SDK inference mode and the cloud model it may use. */
interface ModelAttempt {
  mode: InferenceMode;
  modeLabel: HybridInferenceMode;
  cloudModel: string;
}

/** The call after a failure: a retry within the same step, or a new step. */
interface PlannedAttempt {
  attempt: ModelAttempt;
  /** Pause before the call (backoff for a retry of a busy model); 0 for none. */
  waitMs: number;
  /** True for a retry of the same model, which shares the step's deadline. */
  sameStep: boolean;
  /** True for the one extra cloud model asked when routed and fallback models are the same. */
  extraModel: boolean;
}

/** What the model chain has done so far in one answer. */
interface ChainState {
  calls: number;
  /** Calls per cloud model in this answer. */
  cloudCalls: Map<string, number>;
  /** When the current step started; its retries must end by `stepStartedAt + stepMs`. */
  stepStartedAt: number;
  /** A busy failure (5xx, or 429 with a short RetryInfo) happened in the current step. */
  stepSawBusy: boolean;
  /** The extra cloud model, once asked; it gets one call and no retries. */
  extraModel: string | null;
}

interface ModelReply {
  rawText: string;
  source: AttemptPlace;
  tokenCount?: number;
  finishReason?: string;
}

/** A complete model answer that failed the check. */
interface RejectedOutcome {
  kind: "rejected";
  check: GroundedCheckResult;
  source: AttemptPlace;
  cloudModel: string;
  tokenCount?: number;
}

/**
 * A model answer that was complete; it either passed the check or was
 * rejected. `rejectedOnDevice` is set when Gemini Nano's answer was rejected
 * first and the cloud was asked after it (see `planCloudAfterRejection`).
 */
type ModelOutcome<TPayload> = (
  | {
      kind: "accepted";
      payload: TPayload;
      check: GroundedCheckResult;
      source: AttemptPlace;
      cloudModel: string;
      tokenCount?: number;
      /** How many times the answering cloud model was asked in this answer (1 for the first try). */
      cloudTries?: number;
    }
  | RejectedOutcome
) & { rejectedOnDevice?: RejectedOutcome };

type ReplyVerdict<TPayload> =
  | { outcome: ModelOutcome<TPayload> }
  | { failure: ModelFailure };

/** The request Gemini Nano receives, and how its reply is read. */
interface DeviceRequest<TPayload extends object> {
  systemInstruction: string;
  prompt: string;
  maxOutputTokens: number;
  responseConstraint: object;
  parse: (rawText: string, fallback: TPayload) => ParsedModelAnswer<TPayload>;
}

/** Facts about one answer's run that the route log mentions but that are not failures. */
interface RunContext {
  /** Set when the first on-device request of the visit got the longer deadline. */
  firstDeviceDeadlineMs: number | null;
}

interface GroundedTaskParams<TPayload extends object> {
  task: TelemetryTask;
  labelKind: AnswerLabelKind;
  totalPlies?: number;
  systemInstruction: string;
  prompt: string;
  maxOutputTokens: number;
  responseSchema: ObjectSchema;
  responseConstraint: object;
  fallbackPayload: TPayload;
  parse: (rawText: string, fallback: TPayload) => ParsedModelAnswer<TPayload>;
  /**
   * A smaller request for Gemini Nano, used whenever the on-device model is
   * asked instead of `systemInstruction` and `prompt`. The answer check
   * (`verify`) is the same for both requests.
   */
  device?: DeviceRequest<TPayload>;
  postProcess: (payload: TPayload) => TPayload;
  verify: (payload: TPayload) => GroundedCheckResult;
  /**
   * What the prompt tells the model, as plain JSON: the saved-answer key is a
   * hash of it (with the feature, the system instruction and a prompt version).
   */
  cacheFacts: unknown;
  signal?: AbortSignal;
  /** Receives the accumulated raw text of a streaming answer. */
  onText?: (accumulatedText: string, sourceHint?: CoachInferenceSource) => void;
}

/**
 * Core hybrid chess coach orchestrating Firebase AI Logic (`PREFER_ON_DEVICE` /
 * `PREFER_IN_CLOUD` / `ONLY_ON_DEVICE` / `ONLY_IN_CLOUD`), Chrome Built-in AI
 * direct local fallback, deterministic grounding verification, and live telemetry.
 *
 * Every answer follows one chain: the routed model first; when it throws or
 * returns an empty or cut-off answer, the cloud (after a device failure) or the
 * fast cloud model (after a deep-model failure); a busy cloud model (5xx, or
 * 429 with a short RetryInfo) is asked again after about 1.5 s and 4 s, within
 * its step's deadline; when the routed model is also the fallback model and it
 * stayed busy, one other allowed cloud model; then the offline coach. Each step
 * that did not produce the shown answer is reported in plain English in
 * `fallbackReason` and the telemetry route log.
 */
export class HybridChessCoach {
  private ai: AI | null;
  private policy: RuntimePolicy;
  private modeOverride: CoachModeOverride;
  private readonly telemetry: TelemetryLog;
  private readonly checkOnline: () => boolean;
  private readonly modelFactory: HybridModelFactory;
  private readonly checkOnDeviceApi: () => boolean;
  private readonly checkOnDeviceReady: () => Promise<boolean>;
  private readonly readCloudBlock: () => CloudBlock | null;
  private checkCloudReadiness: (() => Promise<AppCheckTokenCheck>) | null;
  private serviceStartup: Promise<unknown> | null = null;
  private readonly wait: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly callDeadlinesMs: Readonly<Record<TelemetryTask, number>>;
  private readonly firstOnDeviceDeadlineMs: number;
  /** A warm-up generation or an on-device request has loaded Gemini Nano in this visit. */
  private deviceLoaded = false;
  /** The first on-device request of this visit has been made. */
  private firstDeviceRequestMade = false;
  private warmUpGeneration: Promise<DeviceWarmUpOutcome> | null = null;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly answerCache: AiAnswerCache | null;
  private readonly savedAnswerLookupMs: number;
  private readonly pendingSaves = new Set<Promise<void>>();

  constructor(options: HybridChessCoachOptions) {
    this.ai = options.ai;
    this.policy = options.policy ? { ...options.policy } : { ...DEFAULT_RUNTIME_POLICY };
    this.modeOverride = options.modeOverride ?? "auto";
    this.telemetry = options.telemetry ?? new TelemetryLog();
    const checkOnline = options.isOnline ?? defaultIsOnline;
    this.checkOnline = checkOnline;
    this.modelFactory = options.modelFactory ?? defaultModelFactory;
    this.checkOnDeviceApi =
      options.onDeviceApiAvailable ?? (() => getChromeLanguageModelAPI() !== null);
    this.checkOnDeviceReady = options.onDeviceReady ?? defaultOnDeviceReady;
    this.readCloudBlock =
      options.cloudBlock ?? (() => (checkOnline() ? null : "offline"));
    this.checkCloudReadiness = options.cloudReadiness ?? null;
    this.wait = options.wait ?? defaultWait;
    this.callDeadlinesMs = { ...DEFAULT_CALL_DEADLINES_MS, ...options.callDeadlinesMs };
    this.firstOnDeviceDeadlineMs = options.firstOnDeviceDeadlineMs ?? FIRST_ON_DEVICE_DEADLINE_MS;
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
    this.answerCache = options.answerCache ?? null;
    this.savedAnswerLookupMs = options.savedAnswerLookupMs ?? SAVED_ANSWER_LOOKUP_MS;
  }

  /** Resolves once every answer handed to the saved-answer cache so far has been stored (or failed). */
  async flushSavedAnswers(): Promise<void> {
    await Promise.allSettled([...this.pendingSaves]);
  }

  setAI(ai: AI | null): void {
    this.ai = ai;
  }

  setCloudReadiness(check: () => Promise<AppCheckTokenCheck>): void {
    this.checkCloudReadiness = check;
  }

  setServiceStartup(startup: Promise<unknown>): void {
    this.serviceStartup = startup;
  }

  getModeOverride(): CoachModeOverride {
    return this.modeOverride;
  }

  setModeOverride(mode: CoachModeOverride): void {
    this.modeOverride = mode;
  }

  getPolicy(): RuntimePolicy {
    return { ...this.policy };
  }

  updatePolicy(policy: RuntimePolicy): void {
    this.policy = { ...policy };
  }

  getTelemetryLog(): TelemetryLog {
    return this.telemetry;
  }

  getTelemetrySummary(): TelemetrySummary {
    return this.telemetry.getSummary();
  }

  checkDeviceStatus(): Promise<DeviceModelStatus> {
    return checkChromeNanoStatus();
  }

  warmUpDeviceModel(
    onProgress?: (progress: number) => void,
  ): Promise<DeviceModelStatus> {
    return warmUpOnDeviceModel(this.ai, onProgress);
  }

  /**
   * Loads Gemini Nano with one tiny generation through the same Firebase AI
   * Logic hybrid model the answers use, in on-device-only mode, so the first
   * real request does not pay for the model start. It never downloads the
   * model and is never a coach answer: it is not in the telemetry or the
   * route log and nothing is saved. Calls made while one is running share it.
   */
  warmUpDeviceGeneration(signal?: AbortSignal): Promise<DeviceWarmUpOutcome> {
    if (this.warmUpGeneration) return this.warmUpGeneration;
    const run = this.runWarmUpGeneration(signal).finally(() => {
      this.warmUpGeneration = null;
    });
    this.warmUpGeneration = run;
    return run;
  }

  private async runWarmUpGeneration(signal?: AbortSignal): Promise<DeviceWarmUpOutcome> {
    if (!this.checkOnDeviceApi()) {
      return { kind: "skipped", reason: DEVICE_MODEL_NOT_READY_REASON };
    }
    const ready = await this.checkOnDeviceReady().catch(() => false);
    if (!ready) return { kind: "skipped", reason: DEVICE_MODEL_NOT_READY_REASON };
    const startedAt = this.now();
    const deadline: CallDeadline = {
      remainingMs: WARM_UP_GENERATION_DEADLINE_MS,
      stepMs: WARM_UP_GENERATION_DEADLINE_MS,
    };
    try {
      await runWithDeadline(deadline, "on_device", signal, async (callSignal) => {
        if (this.ai) {
          const model = this.modelFactory(this.ai, {
            mode: InferenceMode.ONLY_ON_DEVICE,
            onDeviceParams: {
              createOptions: {
                expectedInputs: DEFAULT_ON_DEVICE_EXPECTED_IO.expectedInputs,
                expectedOutputs: DEFAULT_ON_DEVICE_EXPECTED_IO.expectedOutputs,
                initialPrompts: [
                  {
                    role: "system",
                    content: [
                      { type: "text", value: DEVICE_IN_GAME_FEEDBACK_SYSTEM_INSTRUCTION },
                    ],
                  },
                ],
              },
            },
          });
          await model.generateContent(WARM_UP_GENERATION_PROMPT, { signal: callSignal });
          return;
        }
        const direct = await this.runLocalPromptApiDirect({
          systemInstruction: DEVICE_IN_GAME_FEEDBACK_SYSTEM_INSTRUCTION,
          prompt: WARM_UP_GENERATION_PROMPT,
          signal: callSignal,
        });
        if ("failure" in direct) throw new Error(direct.failure);
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      return { kind: "failed", reason: describeModelFailure(err, "on_device", "").reason };
    }
    this.deviceLoaded = true;
    return { kind: "done", generationMs: Math.max(1, this.now() - startedAt) };
  }

  /**
   * Chrome's Prompt API without Firebase. Never starts a model download: a
   * model that is not already available returns a reason instead of text.
   */
  private async runLocalPromptApiDirect(options: {
    systemInstruction: string;
    prompt: string;
    responseConstraint?: object;
    signal?: AbortSignal;
    onText?: (accumulatedText: string, sourceHint: CoachInferenceSource) => void;
  }): Promise<{ text: string } | { failure: string }> {
    const api = getChromeLanguageModelAPI();
    if (!api) return { failure: DEVICE_MODEL_NOT_READY_REASON };
    try {
      const avail = await api.availability(DEFAULT_ON_DEVICE_EXPECTED_IO);
      if (avail !== "available" && avail !== "readily") {
        return { failure: DEVICE_MODEL_NOT_READY_REASON };
      }
      const session = await api.create({
        ...DEFAULT_ON_DEVICE_EXPECTED_IO,
        initialPrompts: [
          {
            role: "system",
            content: [{ type: "text", value: options.systemInstruction }],
          },
        ],
        signal: options.signal,
      });
      try {
        if (options.onText && typeof session.promptStreaming === "function") {
          let accumulated = "";
          const stream = session.promptStreaming(options.prompt, {
            responseConstraint: options.responseConstraint,
            signal: options.signal,
          });
          for await (const chunk of stream) {
            accumulated += chunk;
            options.onText(accumulated, "on_device");
          }
          return { text: accumulated };
        }
        return {
          text: await session.prompt(options.prompt, {
            responseConstraint: options.responseConstraint,
            signal: options.signal,
          }),
        };
      } finally {
        session.destroy?.();
      }
    } catch (err) {
      if (isAbortError(err)) throw err;
      return { failure: describeModelFailure(err, "on_device", "").reason };
    }
  }

  /**
   * In Auto mode, a feature that would ask the deep cloud model first asks
   * Gemini Nano first instead when it is already downloaded (no download
   * starts) and the request fits it.
   */
  private async shouldAskDeviceFirst<TPayload extends object>(
    params: GroundedTaskParams<TPayload>,
  ): Promise<boolean> {
    if (
      this.modeOverride !== "auto" ||
      !usesDeepCloudModel(params.task, params.totalPlies ?? 0, this.policy) ||
      !promptFitsOnDevice(params)
    ) {
      return false;
    }
    return this.checkOnDeviceReady().catch(() => false);
  }

  /**
   * The model the first call for this feature will ask, by name ("Gemini
   * Nano" or a cloud model id), so the page can say who is writing while the
   * engine's own text is shown. Null when no model can be asked (offline,
   * Simulate offline without Gemini Nano, or a cloud-only route that is off
   * limits): the offline coach then answers at once.
   */
  async expectedAnswerer(task: TelemetryTask): Promise<string | null> {
    let cloudBlock = this.readCloudBlock();
    let onDeviceApiAvailable = this.checkOnDeviceApi();
    let routing = resolveRoutingDecision({
      task,
      overrideMode: this.modeOverride,
      policy: this.policy,
      isOnline: cloudBlock === null,
      onDeviceApiAvailable,
    });
    if (
      routing.cloudAllowed &&
      this.serviceStartup &&
      (this.ai === null || this.checkCloudReadiness === null)
    ) {
      await runWithLimit(
        SERVICE_STARTUP_WAIT_MS,
        undefined,
        this.serviceStartup,
      ).catch(() => undefined);
      cloudBlock = this.readCloudBlock();
      onDeviceApiAvailable = this.checkOnDeviceApi();
      routing = resolveRoutingDecision({
        task,
        overrideMode: this.modeOverride,
        policy: this.policy,
        isOnline: cloudBlock === null,
        onDeviceApiAvailable,
      });
    }
    const place = await this.expectedPlace({
      mode: routing.sdkMode,
      modeLabel: routing.requestedModeLabel,
      cloudModel: routing.cloudModel,
    });
    if (place === "on_device") {
      const ready = await this.checkOnDeviceReady().catch(() => false);
      return ready ? attemptModelName("on_device", routing.cloudModel) : null;
    }
    return routing.cloudAllowed && this.ai !== null
      ? attemptModelName("in_cloud", routing.cloudModel)
      : null;
  }

  /** The deadline of one model step for this feature. */
  private deadlineFor(task: TelemetryTask): number {
    return this.callDeadlinesMs[task];
  }

  /**
   * The deadline of a step that asks Gemini Nano. The very first on-device
   * request of a visit gets `firstOnDeviceDeadlineMs` (when it is longer),
   * but only while no warm-up generation or earlier request has loaded the
   * model; the route log then says so through `context`. Every later request
   * has the usual deadline of its feature.
   */
  private onDeviceStepMs(task: TelemetryTask, context: RunContext): number {
    const usual = this.deadlineFor(task);
    const first = !this.deviceLoaded && !this.firstDeviceRequestMade;
    this.firstDeviceRequestMade = true;
    if (!first || this.firstOnDeviceDeadlineMs <= usual) return usual;
    context.firstDeviceDeadlineMs = this.firstOnDeviceDeadlineMs;
    return this.firstOnDeviceDeadlineMs;
  }

  /**
   * Where an attempt runs, so a deadline names the right model. The SDK's
   * PREFER_ON_DEVICE uses Gemini Nano exactly when it is downloaded.
   */
  private async expectedPlace(attempt: ModelAttempt): Promise<AttemptPlace> {
    switch (attempt.modeLabel) {
      case "only_on_device":
        return "on_device";
      case "prefer_on_device":
        return (await this.checkOnDeviceReady().catch(() => false)) ? "on_device" : "in_cloud";
      default:
        return "in_cloud";
    }
  }

  /** Calls one model through Firebase AI Logic, within its deadline, and returns its raw reply. */
  private async callModel<TPayload extends object>(
    ai: AI,
    attempt: ModelAttempt,
    params: GroundedTaskParams<TPayload>,
    deadline: CallDeadline,
  ): Promise<ModelReply> {
    const place = await this.expectedPlace(attempt);
    // Gemini Nano gets its own smaller request when the task has one. The hybrid
    // model keeps the cloud's system instruction and schema for the case that
    // the SDK asks the cloud after all.
    const device = place === "on_device" ? params.device : undefined;
    const request = device ?? params;
    return runWithDeadline(
      deadline,
      place,
      params.signal,
      async (signal, expired) => {
        const model = this.modelFactory(
          ai,
          buildHybridModelParams({
            mode: attempt.mode,
            cloudModel: attempt.cloudModel,
            systemInstruction: params.systemInstruction,
            deviceSystemInstruction: device?.systemInstruction,
            maxOutputTokens: params.maxOutputTokens,
            responseSchema: params.responseSchema,
            responseConstraint: request.responseConstraint,
          }),
        );
        const reqOpts: SingleRequestOptions = { signal };

        if (params.onText && typeof model.generateContentStream === "function") {
          const streamResult = await model.generateContentStream(request.prompt, reqOpts);
          let accumulated = "";
          for await (const chunk of streamResult.stream) {
            // A call past its deadline was abandoned: its late text is never shown.
            if (expired()) break;
            const text = chunk.text();
            if (text) {
              accumulated += text;
              params.onText(
                accumulated,
                chunk.inferenceSource
                  ? mapInferenceSource(chunk.inferenceSource, attempt.modeLabel)
                  : undefined,
              );
            }
          }
          if (expired()) throw abortError();
          const finalResponse = await streamResult.response;
          return {
            rawText: finalResponse.text() || accumulated,
            source: mapInferenceSource(finalResponse.inferenceSource, attempt.modeLabel),
            tokenCount: finalResponse.usageMetadata?.totalTokenCount,
            finishReason: finalResponse.candidates?.[0]?.finishReason,
          };
        }

        const result = await model.generateContent(request.prompt, reqOpts);
        return {
          rawText: result.response.text(),
          source: mapInferenceSource(result.response.inferenceSource, attempt.modeLabel),
          tokenCount: result.response.usageMetadata?.totalTokenCount,
          finishReason: result.response.candidates?.[0]?.finishReason,
        };
      },
    );
  }

  /**
   * Parses and checks one reply. Empty, cut-off or partial replies are failures
   * (they are never padded with offline text and shown as the model's answer).
   */
  private judgeReply<TPayload extends object>(
    params: GroundedTaskParams<TPayload>,
    reply: ModelReply,
    cloudModel: string,
  ): ReplyVerdict<TPayload> {
    const parse =
      reply.source === "on_device" && params.device ? params.device.parse : params.parse;
    const parsed = parse(reply.rawText, params.fallbackPayload);
    if (parsed.missingFields.length > 0) {
      return {
        failure: describeIncompleteAnswer(
          reply.source,
          cloudModel,
          parsed.missingFields,
          Object.keys(params.fallbackPayload).length - (reply.source === "on_device" && params.device ? 1 : 0),
          reply.finishReason,
        ),
      };
    }
    const payload = params.postProcess(parsed.payload);
    const check = params.verify(payload);
    if (check.passed) {
      return {
        outcome: {
          kind: "accepted",
          payload,
          check,
          source: reply.source,
          cloudModel,
          tokenCount: reply.tokenCount,
        },
      };
    }
    return {
      outcome: {
        kind: "rejected",
        check,
        source: reply.source,
        cloudModel,
        tokenCount: reply.tokenCount,
      },
    };
  }

  /**
   * Picks the next call after a failure, or null when nothing else is worth
   * asking. In order: the cloud after Gemini Nano; the fast cloud model after
   * another cloud model; the same model again after a backoff while it is
   * busy, if the wait and a useful slice of time still fit in its step's
   * deadline; then, only when the routed model is also the fallback model and
   * it stayed busy, one call to one other allowed cloud model
   * (gemini-4-hydrogen last, because of its daily free-tier quota).
   * App Check, permission, "API not enabled" and network errors are never
   * retried: their failures allow neither another model nor a retry.
   */
  private planNextAttempt(
    failure: ModelFailure,
    state: ChainState,
    routing: RoutingDecision,
    stepMs: number,
  ): PlannedAttempt | null {
    if (!routing.cloudAllowed || state.calls >= MAX_MODEL_CALLS) {
      return null;
    }
    const cloudOnly = (cloudModel: string): ModelAttempt => ({
      mode: InferenceMode.ONLY_IN_CLOUD,
      modeLabel: "only_in_cloud",
      cloudModel,
    });
    const newStep = (cloudModel: string, extraModel = false): PlannedAttempt => ({
      attempt: cloudOnly(cloudModel),
      waitMs: 0,
      sameStep: false,
      extraModel,
    });
    const callsTo = (model: string) => state.cloudCalls.get(model) ?? 0;

    if (failure.place === "on_device") {
      return callsTo(routing.cloudModel) === 0 ? newStep(routing.cloudModel) : null;
    }
    const fastModel = this.policy.cloudFallbackModel;
    if (failure.tryAnotherModel && failure.cloudModel !== fastModel && callsTo(fastModel) === 0) {
      return newStep(fastModel);
    }
    if (failure.retrySameAfterMs !== null && failure.cloudModel !== state.extraModel) {
      const waitMs = busyRetryDelayMs(
        callsTo(failure.cloudModel) - 1,
        failure.retrySameAfterMs,
        this.random,
      );
      const stepEndsAt = state.stepStartedAt + stepMs;
      if (waitMs !== null && this.now() + waitMs + minimumRetrySliceMs(stepMs) <= stepEndsAt) {
        return {
          attempt: cloudOnly(failure.cloudModel),
          waitMs,
          sameStep: true,
          extraModel: false,
        };
      }
    }
    if (
      state.stepSawBusy &&
      state.extraModel === null &&
      routing.cloudModel === fastModel &&
      failure.cloudModel === fastModel
    ) {
      const extra = pickExtraCloudModel(new Set(state.cloudCalls.keys()));
      if (extra) return newStep(extra, true);
    }
    return null;
  }

  /**
   * The call after a rejected answer, or null. Only a Gemini Nano answer on a
   * route that prefers the device (Auto, or On-Device) is followed by the
   * routed cloud model, once, while the cloud may be asked: a cloud answer may
   * still state the key reason the device model left out. Simulate offline,
   * a real loss of network and On-device only never reach the cloud, and a
   * rejected cloud answer is not sent to another model.
   */
  private planCloudAfterRejection(
    rejected: RejectedOutcome,
    attempt: ModelAttempt,
    state: ChainState,
    routing: RoutingDecision,
  ): PlannedAttempt | null {
    if (
      rejected.source !== "on_device" ||
      attempt.modeLabel !== "prefer_on_device" ||
      !routing.cloudAllowed ||
      state.calls >= MAX_MODEL_CALLS ||
      (state.cloudCalls.get(routing.cloudModel) ?? 0) > 0
    ) {
      return null;
    }
    return {
      attempt: {
        mode: InferenceMode.ONLY_IN_CLOUD,
        modeLabel: "only_in_cloud",
        cloudModel: routing.cloudModel,
      },
      waitMs: 0,
      sameStep: false,
      extraModel: false,
    };
  }

  /**
   * Runs the model chain through Firebase AI Logic. Returns null when no model
   * gave a complete answer. A rejected answer is explained in `notes` here; a
   * rejected Gemini Nano answer is followed by the cloud when
   * `planCloudAfterRejection` allows it, and is returned when the cloud gives
   * no complete answer either.
   */
  private async runFirebaseAttempts<TPayload extends object>(
    ai: AI,
    params: GroundedTaskParams<TPayload>,
    routing: RoutingDecision,
    notes: string[],
    context: RunContext,
  ): Promise<ModelOutcome<TPayload> | null> {
    const usualStepMs = this.deadlineFor(params.task);
    let stepMs = usualStepMs;
    const state: ChainState = {
      calls: 0,
      cloudCalls: new Map<string, number>(),
      stepStartedAt: this.now(),
      stepSawBusy: false,
      extraModel: null,
    };
    const countCloudCall = (model: string) =>
      state.cloudCalls.set(model, (state.cloudCalls.get(model) ?? 0) + 1);
    let attempt: ModelAttempt | null = {
      mode: routing.sdkMode,
      modeLabel: routing.requestedModeLabel,
      cloudModel: routing.cloudModel,
    };
    let rejectedOnDevice: RejectedOutcome | null = null;
    const chain = { task: params.task, notes, state, routing, stepMs };

    while (attempt) {
      const current: ModelAttempt = attempt;
      state.calls++;
      // Only the first step can be the first on-device request; a later step is a cloud step.
      if (state.calls === 1 && (await this.expectedPlace(current)) === "on_device") {
        stepMs = this.onDeviceStepMs(params.task, context);
        chain.stepMs = stepMs;
        state.stepStartedAt = this.now();
      }
      let deadline: CallDeadline = {
        remainingMs: state.stepStartedAt + stepMs - this.now(),
        stepMs,
      };
      const expectedPlace = await this.expectedPlace(current);
      let attemptForCall = current;
      const useLocalOnlyAttempt = (): void => {
        attemptForCall = {
          ...current,
          mode: InferenceMode.ONLY_ON_DEVICE,
          modeLabel: "only_on_device",
        };
        stepMs = usualStepMs;
        chain.stepMs = stepMs;
        state.stepStartedAt = this.now();
        deadline = { remainingMs: stepMs, stepMs };
      };
      const usePreferredLocalFallback = async (): Promise<boolean> => {
        if (
          (current.modeLabel !== "prefer_in_cloud" &&
            current.modeLabel !== "prefer_on_device") ||
          !this.checkOnDeviceApi()
        ) {
          return false;
        }
        const ready = await this.checkOnDeviceReady().catch(() => false);
        if (!ready) return false;
        useLocalOnlyAttempt();
        return true;
      };
      const localFirstHybrid =
        current.modeLabel === "prefer_on_device" && expectedPlace === "on_device";
      if (current.modeLabel !== "only_on_device" && this.checkCloudReadiness !== null) {
        try {
          const appCheck = await runWithDeadline(
            deadline,
            "in_cloud",
            params.signal,
            () => this.checkCloudReadiness!(),
          );
          if (appCheck.state !== "accepted") {
            notes.push(
              appCheck.state === "rejected"
                ? appCheck.reason
                : "App Check is unavailable. The cloud was not contacted.",
            );
            if (localFirstHybrid) {
              useLocalOnlyAttempt();
            } else if (!(await usePreferredLocalFallback())) {
              attempt = null;
              break;
            }
          }
        } catch (err) {
          if (params.signal?.aborted) throw err;
          notes.push(
            err instanceof ModelDeadlineError
              ? `App Check did not become ready within ${formatDeadline(deadline.stepMs)}. The cloud was not contacted.`
              : "App Check could not be checked. The cloud was not contacted.",
          );
          if (localFirstHybrid) {
            useLocalOnlyAttempt();
          } else if (!(await usePreferredLocalFallback())) {
            attempt = null;
            break;
          }
        }
      }
      const currentCloudBlock = this.readCloudBlock();
      if (currentCloudBlock !== null && attemptForCall.modeLabel !== "only_on_device") {
        notes.push(describeCloudBlock(currentCloudBlock));
        if (localFirstHybrid) {
          useLocalOnlyAttempt();
        } else if (!(await usePreferredLocalFallback())) {
          attempt = null;
          break;
        }
      }
      // App Check may have used part of the step deadline. Apply only the
      // remaining time to the model call, including when the token was cached.
      deadline = {
        remainingMs: state.stepStartedAt + stepMs - this.now(),
        stepMs,
      };
      let planned: PlannedAttempt | null;
      try {
        const reply: ModelReply = await this.callModel(ai, attemptForCall, params, deadline);
        if (reply.source === "in_cloud") countCloudCall(current.cloudModel);
        if (reply.source === "on_device") this.deviceLoaded = true;
        const verdict: ReplyVerdict<TPayload> = this.judgeReply(params, reply, current.cloudModel);
        if ("outcome" in verdict) {
          const outcome: ModelOutcome<TPayload> = verdict.outcome;
          const earlier = rejectedOnDevice ? { rejectedOnDevice } : {};
          if (outcome.kind === "accepted") {
            return reply.source === "in_cloud"
              ? { ...outcome, ...earlier, cloudTries: state.cloudCalls.get(current.cloudModel) }
              : { ...outcome, ...earlier };
          }
          notes.push(
            describeRejection(outcome.source, params.task, outcome.check.flaggedMoves, outcome.check),
          );
          planned = rejectedOnDevice
            ? null
            : this.planCloudAfterRejection(outcome, current, state, routing);
          if (!planned) return { ...outcome, ...earlier };
          rejectedOnDevice = outcome;
        } else {
          planned = this.planAfterFailure(verdict.failure, chain);
        }
      } catch (err) {
        // Only the caller's own cancellation stops the chain; an SDK timeout is a failure.
        if (params.signal?.aborted) throw err;
        const place = failedAttemptPlace(err, attemptForCall.modeLabel);
        if (place === "in_cloud") countCloudCall(current.cloudModel);
        planned = this.planAfterFailure(describeModelFailure(err, place, current.cloudModel), chain);
      }

      attempt = planned?.attempt ?? null;
      if (planned && planned.waitMs > 0) {
        await this.wait(planned.waitMs, params.signal);
      }
      // Every next attempt involves the cloud: stop if it became off limits
      // meanwhile (for example Simulate offline switched on during a backoff).
      const block = attempt ? this.readCloudBlock() : null;
      if (block !== null) {
        notes.push(describeCloudBlock(block));
        attempt = null;
      }
      if (planned && attempt && !planned.sameStep) {
        stepMs = usualStepMs;
        chain.stepMs = stepMs;
        state.stepStartedAt = this.now();
        state.stepSawBusy = false;
        if (planned.extraModel) state.extraModel = planned.attempt.cloudModel;
      }
    }
    // The cloud gave no complete answer after Gemini Nano's rejected one.
    return rejectedOnDevice;
  }

  /** Notes a failed call in the route log and plans the next call, if any. */
  private planAfterFailure(
    failure: ModelFailure,
    chain: { task: TelemetryTask; notes: string[]; state: ChainState; routing: RoutingDecision; stepMs: number },
  ): PlannedAttempt | null {
    chain.notes.push(failure.reason);
    log.warn(`${chain.task}: ${failure.reason}`);
    if (failure.retrySameAfterMs !== null) chain.state.stepSawBusy = true;
    return this.planNextAttempt(failure, chain.state, chain.routing, chain.stepMs);
  }

  /**
   * No network AI call at all: Gemini Nano answers only when it is already
   * downloaded (so no download starts), through Firebase AI Logic in
   * `ONLY_ON_DEVICE` mode or Chrome's Prompt API without Firebase. Otherwise
   * no model is asked and the offline coach answers.
   */
  private async runOnDeviceOnly<TPayload extends object>(
    params: GroundedTaskParams<TPayload>,
    routing: RoutingDecision,
    notes: string[],
    context: RunContext,
  ): Promise<ModelOutcome<TPayload> | null> {
    const ready = await this.checkOnDeviceReady().catch(() => false);
    if (!ready) {
      notes.push(DEVICE_MODEL_NOT_READY_REASON);
      return null;
    }
    return this.ai
      ? this.runFirebaseAttempts(this.ai, params, routing, notes, context)
      : this.runDirectPromptApi(params, routing, notes, context);
  }

  /** Without Firebase: Chrome's Prompt API directly, when allowed and ready. */
  private async runDirectPromptApi<TPayload extends object>(
    params: GroundedTaskParams<TPayload>,
    routing: RoutingDecision,
    notes: string[],
    context: RunContext,
  ): Promise<ModelOutcome<TPayload> | null> {
    if (routing.requestedModeLabel === "only_in_cloud") {
      notes.push("Firebase is not set up in this build, so the cloud cannot answer.");
      return null;
    }
    const onText = params.onText;
    let local: { text: string } | { failure: string };
    try {
      const stepMs = this.onDeviceStepMs(params.task, context);
      const request = params.device ?? params;
      local = await runWithDeadline(
        { remainingMs: stepMs, stepMs },
        "on_device",
        params.signal,
        (signal, expired) =>
          this.runLocalPromptApiDirect({
            systemInstruction: request.systemInstruction,
            prompt: request.prompt,
            responseConstraint: request.responseConstraint,
            signal,
            onText: onText
              ? (accumulatedText, sourceHint) => {
                  if (!expired()) onText(accumulatedText, sourceHint);
                }
              : undefined,
          }),
      );
    } catch (err) {
      if (params.signal?.aborted) throw err;
      local = { failure: describeModelFailure(err, "on_device", routing.cloudModel).reason };
    }
    if ("failure" in local) {
      if (routing.cloudAllowed) {
        notes.push("Firebase is not set up in this build, so the cloud cannot answer.");
      }
      notes.push(local.failure);
      return null;
    }
    this.deviceLoaded = true;
    const verdict = this.judgeReply(
      params,
      { rawText: local.text, source: "on_device" },
      routing.cloudModel,
    );
    if ("outcome" in verdict) {
      const outcome = verdict.outcome;
      if (outcome.kind === "rejected") {
        notes.push(
          describeRejection(outcome.source, params.task, outcome.check.flaggedMoves, outcome.check),
        );
      }
      return outcome;
    }
    notes.push(verdict.failure.reason);
    return null;
  }

  private cacheRequestFor<TPayload extends object>(
    params: GroundedTaskParams<TPayload>,
  ): Promise<AiCacheRequest> {
    return buildAiCacheRequest({
      task: params.task,
      systemInstruction: params.systemInstruction,
      facts: params.cacheFacts,
    });
  }

  /**
   * Saves a verified model answer (cloud or Gemini Nano) for later. Runs in
   * the background: the answer is shown at once, and a failed save is only
   * logged. Saved and offline answers are never saved again.
   */
  private rememberAnswer<TPayload extends object>(
    params: GroundedTaskParams<TPayload>,
    outcome: Extract<ModelOutcome<TPayload>, { kind: "accepted" }>,
  ): void {
    const cache = this.answerCache;
    const payload = toCachedPayload(outcome.payload);
    if (!cache || !payload) return;
    const savedAt = this.now();
    const save = this.cacheRequestFor(params)
      .then((request) =>
        cache.save({
          ...request,
          modelId: cachedAnswerModelId(outcome.source, outcome.cloudModel),
          source: outcome.source,
          payload,
          savedAt,
          schemaVersion: AI_CACHE_SCHEMA_VERSION,
        }),
      )
      .catch(() => {
        log.warn(`${params.task}: the answer could not be saved for later.`);
      });
    this.pendingSaves.add(save);
    void save.finally(() => this.pendingSaves.delete(save));
  }

  /**
   * The saved-answer step, after every model failed: reads the saved answers
   * for this request (only what is on this device while the cloud is off
   * limits) within `savedAnswerLookupMs`, and returns the first one that
   * passes the same parse, post-processing and check as a fresh answer.
   */
  private async findSavedAnswer<TPayload extends object>(
    params: GroundedTaskParams<TPayload>,
    localOnly: boolean,
    notes: string[],
  ): Promise<{ payload: TPayload; check: GroundedCheckResult; hit: AiCacheHit } | null> {
    const cache = this.answerCache;
    if (!cache) return null;
    let hits: AiCacheHit[];
    try {
      const request = await this.cacheRequestFor(params);
      hits = await runWithLimit(
        this.savedAnswerLookupMs,
        params.signal,
        cache.find(request.requestId, { localOnly }),
      );
      hits = hits.filter((hit) => hit.entry.requestId === request.requestId);
    } catch (err) {
      if (params.signal?.aborted) throw err;
      log.warn(`${params.task}: ${SAVED_ANSWERS_UNREADABLE_REASON}`);
      notes.push(SAVED_ANSWERS_UNREADABLE_REASON);
      return null;
    }
    let refused = 0;
    for (const hit of hits) {
      const parse =
        hit.entry.source === "on_device" && params.device ? params.device.parse : params.parse;
      const parsed = parse(JSON.stringify(hit.entry.payload), params.fallbackPayload);
      if (parsed.missingFields.length > 0) {
        refused++;
        continue;
      }
      const payload = params.postProcess(parsed.payload);
      const check = params.verify(payload);
      if (!check.passed) {
        refused++;
        continue;
      }
      return { payload, check, hit };
    }
    notes.push(
      refused > 0 ? describeRefusedSavedAnswers(params.task, refused) : NO_SAVED_ANSWER_REASON,
    );
    return null;
  }

  /**
   * Runs one grounded task end to end and records it in telemetry, in this
   * order: the routed model and its fallbacks; then, when none of them gave a
   * checked answer, a saved answer for the same request (checked again and
   * labelled as saved, with its model and date); then the offline coach.
   * Only a complete model answer that passes `verify` is shown as a model's,
   * and `fallbackReason` says why the first choice did not answer.
   */
  private async runGroundedTask<TPayload extends object>(
    params: GroundedTaskParams<TPayload>,
  ): Promise<TPayload & AnswerProvenance> {
    const startMs = Date.now();
    let startupNote: string | null = null;
    const startupCloudBlock = this.readCloudBlock();
    const startupRoute = resolveRoutingDecision({
      task: params.task,
      overrideMode: this.modeOverride,
      policy: this.policy,
      isOnline: startupCloudBlock === null,
      onDeviceApiAvailable: this.checkOnDeviceApi(),
      totalPlies: params.totalPlies,
    });
    if (
      startupRoute.cloudAllowed &&
      this.serviceStartup &&
      (this.ai === null || this.checkCloudReadiness === null)
    ) {
      try {
        await runWithLimit(
          Math.min(SERVICE_STARTUP_WAIT_MS, this.deadlineFor(params.task)),
          params.signal,
          this.serviceStartup,
        );
      } catch (err) {
        if (params.signal?.aborted) throw err;
        startupNote =
          err instanceof StepLimitError
            ? "Firebase services did not become ready in time. The local engine is still available."
            : "Firebase services could not be started. The local engine is still available.";
      }
    }
    const online = this.checkOnline();
    const cloudBlock = this.readCloudBlock();
    const onDeviceApiAvailable = this.checkOnDeviceApi();
    const routing = resolveRoutingDecision({
      task: params.task,
      overrideMode: this.modeOverride,
      policy: this.policy,
      isOnline: cloudBlock === null,
      onDeviceApiAvailable,
      totalPlies: params.totalPlies,
      onDeviceFirst:
        cloudBlock === null &&
        onDeviceApiAvailable &&
        (await this.shouldAskDeviceFirst(params)),
    });

    // While the cloud is off limits the route log always says so first, even
    // when Gemini Nano answers, so a demo of offline mode is never ambiguous.
    const notes: string[] = cloudBlock === null ? [] : [describeCloudBlock(cloudBlock)];
    if (startupNote) notes.push(startupNote);
    const context: RunContext = { firstDeviceDeadlineMs: null };
    const outcome =
      cloudBlock !== null
        ? await this.runOnDeviceOnly(params, routing, notes, context)
        : this.ai
          ? await this.runFirebaseAttempts(this.ai, params, routing, notes, context)
          : await this.runDirectPromptApi(params, routing, notes, context);
    // The longer deadline of the first on-device request is told in the route
    // log, right after the line that says why no cloud model was asked.
    const firstNote =
      context.firstDeviceDeadlineMs === null
        ? null
        : `First Gemini Nano request of this visit: it had ${formatDeadline(context.firstDeviceDeadlineMs)} to load the model.`;
    const reasonParts = (tail: string[]): string[] => {
      const head = foldRepeatedNotes(notes);
      if (firstNote) head.splice(cloudBlock !== null ? 1 : 0, 0, firstNote);
      return [...head, ...tail];
    };

    const routeFieldsAt = (latencyMs: number) => ({
      requestedMode: routing.requestedModeLabel,
      latencyMs,
      offlineCapable: routing.offlineCapable,
      remoteConfigPolicy: routing.remoteConfigPolicySummary,
    });

    if (outcome?.kind === "accepted") {
      const latencyMs = Math.max(1, Date.now() - startMs);
      const modelId = outcome.source === "in_cloud" ? outcome.cloudModel : null;
      const modelLabel = formatModelLabel(outcome.source, outcome.cloudModel, params.labelKind);
      const answeredName = attemptModelName(outcome.source, outcome.cloudModel);
      const onlyTheBlockNote = cloudBlock !== null && notes.length === 1;
      const tries = outcome.cloudTries ?? 1;
      const answeredNote = onlyTheBlockNote
        ? `${answeredName} answered on this device.`
        : tries > 1
          ? `${answeredName} answered on try ${tries}.`
          : `${answeredName} answered instead.`;
      const fallbackReason =
        notes.length > 0
          ? reasonParts([answeredNote]).join(" ")
          : firstNote
            ? firstNote
            : undefined;
      this.rememberAnswer(params, outcome);
      this.telemetry.record({
        task: params.task,
        source: outcome.source,
        modelSource: outcome.source,
        rejected: false,
        modelId,
        modelLabel,
        savedAnswer: null,
        requestedMode: routing.requestedModeLabel,
        latencyMs,
        online,
        groundedPassed: true,
        onDeviceRejectedFirst: outcome.rejectedOnDevice !== undefined,
        fallbackReason,
      });
      return {
        ...outcome.payload,
        inferenceSource: outcome.source,
        modelId,
        modelLabel,
        savedAnswer: null,
        ...routeFieldsAt(latencyMs),
        groundedCheck: outcome.check,
        tokenCount: outcome.tokenCount,
        fallbackReason,
      };
    }

    // No checked model answer. A rejected reply is explained first, then the
    // saved-answer step runs, then the offline coach.
    const rejected = outcome?.kind === "rejected" ? outcome : null;
    const rejectedLabel = rejected
      ? formatModelLabel(rejected.source, rejected.cloudModel, params.labelKind)
      : null;
    const rejectedModelAnswer =
      rejected && rejectedLabel
        ? {
            rejectedModelAnswer: {
              source: rejected.source,
              modelLabel: rejectedLabel,
              flaggedMoves: rejected.check.flaggedMoves,
              ...(rejected.check.missingFacts?.length
                ? { missingFacts: rejected.check.missingFacts }
                : {}),
              ...(rejected.check.contradictions?.length
                ? { contradictions: rejected.check.contradictions }
                : {}),
            },
          }
        : {};
    const saved = await this.findSavedAnswer(params, cloudBlock !== null, notes);
    if (saved) {
      const latencyMs = Math.max(1, Date.now() - startMs);
      const { entry, layer } = saved.hit;
      const savedAnswer: SavedAnswerInfo = { savedAt: entry.savedAt, modelId: entry.modelId, layer };
      const date = formatSavedAnswerDate(entry.savedAt, this.now());
      const modelLabel = `${formatModelLabel(entry.source, entry.modelId, params.labelKind)} · saved answer (${date})`;
      const fallbackReason = reasonParts([describeSavedAnswer(entry.modelId, layer, date)]).join(" ");
      const modelId = entry.source === "in_cloud" ? entry.modelId : null;
      // No model produced this answer now: it adds nothing to the model
      // counters, latency or pass rate (a rejected fresh reply still counts).
      this.telemetry.record({
        task: params.task,
        source: entry.source,
        modelSource: rejected ? rejected.source : null,
        rejected: rejected !== null,
        modelId,
        modelLabel,
        savedAnswer,
        requestedMode: routing.requestedModeLabel,
        latencyMs,
        online,
        groundedPassed: rejected === null && saved.check.passed,
        onDeviceRejectedFirst: rejected?.rejectedOnDevice !== undefined,
        fallbackReason,
      });
      return {
        ...saved.payload,
        inferenceSource: entry.source,
        modelId,
        modelLabel,
        savedAnswer,
        ...routeFieldsAt(latencyMs),
        groundedCheck: saved.check,
        ...rejectedModelAnswer,
        tokenCount: rejected?.tokenCount,
        fallbackReason,
      };
    }

    const latencyMs = Math.max(1, Date.now() - startMs);
    const served = params.postProcess(params.fallbackPayload);
    const servedCheck = params.verify(served);
    if (!servedCheck.passed) {
      log.error(
        `Offline ${params.task} answer failed its own check`,
        [
          ...servedCheck.flaggedMoves,
          ...(servedCheck.missingFacts ?? []),
          ...(servedCheck.contradictions ?? []),
        ].join(", "),
      );
    }
    const offlineLabel = formatModelLabel(
      "deterministic_fallback",
      routing.cloudModel,
      params.labelKind,
    );
    const fallbackReason = reasonParts(["The offline coach answered."]).join(" ");

    if (rejected && rejectedLabel) {
      this.telemetry.record({
        task: params.task,
        source: "deterministic_fallback",
        modelSource: rejected.source,
        rejected: true,
        modelId: rejected.source === "in_cloud" ? rejected.cloudModel : null,
        modelLabel: rejectedLabel,
        savedAnswer: null,
        requestedMode: routing.requestedModeLabel,
        latencyMs,
        online,
        groundedPassed: false,
        onDeviceRejectedFirst: rejected.rejectedOnDevice !== undefined,
        fallbackReason,
      });
      return {
        ...served,
        inferenceSource: "deterministic_fallback",
        modelId: null,
        modelLabel: offlineLabel,
        savedAnswer: null,
        ...routeFieldsAt(latencyMs),
        groundedCheck: servedCheck,
        ...rejectedModelAnswer,
        tokenCount: rejected.tokenCount,
        fallbackReason,
      };
    }

    this.telemetry.record({
      task: params.task,
      source: "deterministic_fallback",
      modelSource: null,
      rejected: false,
      modelId: null,
      modelLabel: offlineLabel,
      savedAnswer: null,
      requestedMode: routing.requestedModeLabel,
      latencyMs,
      online,
      groundedPassed: servedCheck.passed,
      fallbackReason,
    });
    return {
      ...served,
      inferenceSource: "deterministic_fallback",
      modelId: null,
      modelLabel: offlineLabel,
      savedAnswer: null,
      ...routeFieldsAt(latencyMs),
      groundedCheck: servedCheck,
      fallbackReason,
    };
  }

  private invokeCoachTask(params: {
    task: Exclude<TelemetryTask, "deep_review" | "scouting_report">;
    systemInstruction: string;
    prompt: string;
    maxOutputTokens: number;
    allowedSans: string[];
    fallbackPayload: CoachTextPayload;
    cacheFacts: unknown;
    signal?: AbortSignal;
    onChunk?: (chunk: StreamChunkEvent) => void;
    postProcess?: (payload: CoachTextPayload) => CoachTextPayload;
    /** The full answer check; by default the move check against `allowedSans`. */
    verify?: (payload: CoachTextPayload) => GroundedCheckResult;
    /** Positions and facts a streamed preview's claims are checked against. */
    previewClaims?: ClaimCheckContext;
    /** A smaller request for Gemini Nano (headline and explanation only). */
    deviceRequest?: {
      systemInstruction: string;
      prompt: string;
      maxOutputTokens: number;
      responseConstraint: object;
    };
  }): Promise<CoachResponse> {
    const postProcess = params.postProcess ?? ((payload: CoachTextPayload) => payload);
    const verify =
      params.verify ??
      ((payload: CoachTextPayload) =>
        verifyCoachOutputGrounding(
          `${payload.headline}\n${payload.explanation}\n${payload.tacticalPlan}`,
          params.allowedSans,
        ));

    // Streaming previews pass the same move check as the final answer; once a
    // preview fails, nothing more is shown until the verified answer arrives.
    let previewBlocked = false;
    let lastPreview = "";
    const onChunk = params.onChunk;
    const onText = onChunk
      ? (accumulatedText: string, sourceHint?: CoachInferenceSource) => {
          if (previewBlocked) return;
          const preview = buildVerifiedStreamPreview(
            accumulatedText,
            params.allowedSans,
            postProcess,
            params.previewClaims,
          );
          if (preview === null) {
            previewBlocked = true;
            return;
          }
          if (preview === lastPreview) return;
          lastPreview = preview;
          onChunk({ verifiedPreview: preview, sourceHint });
        }
      : undefined;

    return this.runGroundedTask<CoachTextPayload>({
      task: params.task,
      labelKind: "default",
      systemInstruction: params.systemInstruction,
      prompt: params.prompt,
      maxOutputTokens: params.maxOutputTokens,
      responseSchema: MOVE_COACH_SCHEMA,
      responseConstraint: MOVE_COACH_JSON_SCHEMA,
      fallbackPayload: params.fallbackPayload,
      parse: parseCoachStructuredOutput,
      ...(params.deviceRequest
        ? { device: { ...params.deviceRequest, parse: parseCompactCoachOutput } }
        : {}),
      postProcess,
      verify,
      cacheFacts: params.cacheFacts,
      signal: params.signal,
      onText,
    });
  }

  /**
   * Explains Stockfish's verified move using Hybrid AI (`PREFER_ON_DEVICE` by default).
   */
  explainMove(input: ExplainMoveInput): Promise<CoachResponse> {
    return this.invokeCoachTask({
      task: "explain_move",
      systemInstruction: COACH_SYSTEM_INSTRUCTION,
      prompt: buildMoveExplanationPrompt(input),
      maxOutputTokens: 320,
      allowedSans: collectAllowedSansForMove(input),
      fallbackPayload: buildDeterministicMoveFallback(input),
      cacheFacts: moveExplanationPromptFacts(input),
      signal: input.signal,
      postProcess: (payload) => calmCoachAnswer(payload, FREE_BOARD_MAX_SENTENCES),
      verify: (payload) => verifyMoveExplanationAnswer(payload, input),
    });
  }

  /**
   * Streams a move explanation using `model.generateContentStream` for instant UX.
   */
  explainMoveStream(
    input: ExplainMoveInput,
    onChunk: (chunk: StreamChunkEvent) => void,
  ): Promise<CoachResponse> {
    return this.invokeCoachTask({
      task: "explain_move_stream",
      systemInstruction: COACH_SYSTEM_INSTRUCTION,
      prompt: buildMoveExplanationPrompt(input),
      maxOutputTokens: 320,
      allowedSans: collectAllowedSansForMove(input),
      fallbackPayload: buildDeterministicMoveFallback(input),
      cacheFacts: moveExplanationPromptFacts(input),
      signal: input.signal,
      onChunk,
      postProcess: (payload) => calmCoachAnswer(payload, FREE_BOARD_MAX_SENTENCES),
      verify: (payload) => verifyMoveExplanationAnswer(payload, input),
      previewClaims: moveExplanationClaimContext(input),
    });
  }

  /**
   * Explains why the verified reference move beats the player's alternative move.
   */
  explainCounterfactual(
    input: ExplainCounterfactualInput,
  ): Promise<CoachResponse> {
    return this.invokeCoachTask({
      task: "counterfactual",
      systemInstruction: COUNTERFACTUAL_SYSTEM_INSTRUCTION,
      prompt: buildCounterfactualPrompt(input),
      maxOutputTokens: 320,
      allowedSans: collectAllowedSansForCounterfactual(input),
      fallbackPayload: buildDeterministicCounterfactualFallback(input),
      cacheFacts: counterfactualPromptFacts(input),
      signal: input.signal,
      postProcess: (payload) => calmCoachAnswer(payload),
      verify: (payload) => verifyCounterfactualAnswer(payload, input),
    });
  }

  /**
   * Turns a progressive training hint and checked facts into a calm Socratic nudge.
   * Works offline with Gemini Nano or the offline coach.
   */
  explainPuzzleHint(input: ExplainPuzzleHintInput): Promise<CoachResponse> {
    return this.invokeCoachTask({
      task: "puzzle_hint",
      systemInstruction: PUZZLE_HINT_SYSTEM_INSTRUCTION,
      prompt: buildPuzzleHintPrompt(input),
      maxOutputTokens: 240,
      allowedSans: collectAllowedSansForPuzzleHint(input),
      fallbackPayload: buildDeterministicPuzzleHintFallback(input),
      cacheFacts: puzzleHintPromptFacts(input),
      signal: input.signal,
      postProcess: (payload) =>
        stripSpoilerFromHint(calmCoachAnswer(payload), input.exercise.solutionSan, input.hintStage),
      verify: (payload) => verifyPuzzleHintAnswer(payload, input),
    });
  }

  /**
   * Live Coach: says why a move against an Opponent Twin was weaker, giving
   * the key reason (the piece and square lost, or the mate) in calm, plain
   * English (`PREFER_ON_DEVICE`, Gemini Nano first). An answer that leaves the
   * reason out or contradicts the checked facts is rejected.
   */
  explainInGameFeedback(
    input: ExplainInGameFeedbackInput,
  ): Promise<CoachResponse> {
    return this.runGroundedTask<LiveTeachingSelection>({
      task: "in_game_feedback",
      labelKind: "default",
      systemInstruction: LIVE_TEACHING_SYSTEM_INSTRUCTION,
      prompt: buildLiveTeachingPrompt(input),
      maxOutputTokens: 80,
      responseSchema: LIVE_TEACHING_SCHEMA,
      responseConstraint: LIVE_TEACHING_JSON_SCHEMA,
      fallbackPayload: defaultLiveTeachingSelection(input),
      parse: parseLiveTeachingSelection,
      postProcess: (selection) => selection,
      verify: (selection) => verifyLiveTeachingSelection(selection, input),
      cacheFacts: liveTeachingCacheFacts(input),
      device: {
        systemInstruction: LIVE_TEACHING_DEVICE_INSTRUCTION,
        prompt: buildLiveTeachingPrompt(input),
        maxOutputTokens: 80,
        responseConstraint: LIVE_TEACHING_DEVICE_JSON_SCHEMA,
        parse: parseLiveTeachingSelection,
      },
      signal: input.signal,
    }).then((selection) => {
      const { focus, approach, ...provenance } = selection;
      const rendered = renderLiveTeachingSelection({ focus, approach }, input);
      return {
        ...rendered,
        ...provenance,
        groundedCheck: {
          ...provenance.groundedCheck,
          checkedFromFactSelection: provenance.groundedCheck.checkedFromFactSelection ?? true,
        },
        liveTeachingDecision: liveTeachingDecisionEvidence({ focus, approach }, input),
      };
    });
  }

  /**
   * Generates a pre-game Opponent Twin scouting report using `PREFER_IN_CLOUD`
   * (`gemini-4-hydrogen` via Remote Config). Opening moves are checked against
   * the opponent's imported games and opening book; when the deep model fails,
   * the fast cloud model answers, then the offline summary.
   */
  generateScoutingReport(
    twin: OpponentTwinProfile,
    signalOrOptions?: AbortSignal | { signal?: AbortSignal },
  ): Promise<OpponentScoutingReport> {
    const signal =
      signalOrOptions && "aborted" in signalOrOptions
        ? signalOrOptions
        : signalOrOptions?.signal;

    return this.runGroundedTask<ScoutingReportStructuredPayload>({
      task: "scouting_report",
      labelKind: "scouting_report",
      systemInstruction: SCOUTING_REPORT_SYSTEM_INSTRUCTION,
      prompt: buildScoutingReportPrompt(twin),
      maxOutputTokens: SCOUTING_REPORT_MAX_OUTPUT_TOKENS,
      responseSchema: SCOUTING_REPORT_SCHEMA,
      responseConstraint: SCOUTING_REPORT_JSON_SCHEMA,
      fallbackPayload: buildDeterministicScoutingFallback(twin),
      parse: parseScoutingReportStructuredOutput,
      postProcess: (payload) => plainScoutingAnswer(payload, twin),
      verify: (payload) => verifyScoutingReportGrounding(payload, twin),
      cacheFacts: scoutingPromptFacts(twin),
      signal,
    });
  }

  /**
   * Generates a full-game post-mortem & study plan using `PREFER_IN_CLOUD` with
   * Remote Config's `cloudDeepReviewModel` (e.g. `gemini-4-hydrogen`) when
   * `totalPlies >= deepReviewMinMoves`. Moves are checked against the game and
   * the engine's review lines.
   */
  generateDeepGameReview(
    reviewReport: GameReviewReport,
    options?: { signal?: AbortSignal },
  ): Promise<DeepGameReviewReport> {
    return this.runGroundedTask<DeepReviewStructuredPayload>({
      task: "deep_review",
      labelKind: "deep_review",
      totalPlies: reviewReport.totalPlies,
      systemInstruction: DEEP_REVIEW_SYSTEM_INSTRUCTION,
      prompt: buildDeepReviewPrompt(reviewReport),
      maxOutputTokens: 700,
      responseSchema: DEEP_REVIEW_SCHEMA,
      responseConstraint: DEEP_REVIEW_JSON_SCHEMA,
      fallbackPayload: buildDeterministicDeepReviewFallback(reviewReport),
      parse: parseDeepReviewStructuredOutput,
      postProcess: plainDeepReviewAnswer,
      verify: (payload) => verifyDeepReviewAnswer(payload, reviewReport),
      cacheFacts: deepReviewPromptFacts(reviewReport),
      signal: options?.signal,
    });
  }
}
