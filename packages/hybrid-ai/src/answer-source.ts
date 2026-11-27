// Firebase-free on purpose: the extension's content script and service worker
// import this file through "@grounded-chess/hybrid-ai/answer-source" so that no
// Firebase code is bundled into them. Keep it free of value imports.
import type {
  CoachInferenceSource,
  GroundedCheckResult,
  SavedAnswerInfo,
  TelemetrySummary,
  TelemetryTask,
} from "./types.js";

export const ON_DEVICE_SOURCE_LABEL = "On device · Gemini Nano";
export const OFFLINE_COACH_SOURCE_LABEL = "Offline coach (no AI)";

/** What a source label needs: where the answer came from, and whether it is a saved one. */
export interface AnswerSourceView {
  inferenceSource: CoachInferenceSource;
  modelId: string | null;
  /** Required, so every place that names a source also says when the answer is a saved one. */
  savedAnswer: SavedAnswerInfo | null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "25 Nov" in the local calendar, with the year when it is not the current one. */
export function formatSavedAnswerDate(savedAt: number, now: number = Date.now()): string {
  const saved = new Date(savedAt);
  const dayMonth = `${saved.getDate()} ${MONTHS[saved.getMonth()]}`;
  return saved.getFullYear() === new Date(now).getFullYear()
    ? dayMonth
    : `${dayMonth} ${saved.getFullYear()}`;
}

/**
 * The one label for where an answer came from, used by the web app, the
 * extension panel and the popup: "On device · Gemini Nano",
 * "Cloud · <model id>" or "Offline coach (no AI)", and for a saved answer
 * "Cloud · <model id> · saved answer (25 Nov)" or
 * "On device · Gemini Nano · saved answer (25 Nov)".
 */
export function describeAnswerSource(answer: AnswerSourceView, now: number = Date.now()): string {
  const base =
    answer.inferenceSource === "on_device"
      ? ON_DEVICE_SOURCE_LABEL
      : answer.inferenceSource === "in_cloud"
        ? answer.modelId
          ? `Cloud · ${answer.modelId}`
          : "Cloud"
        : OFFLINE_COACH_SOURCE_LABEL;
  if (answer.inferenceSource === "deterministic_fallback" || answer.savedAnswer === null) {
    return base;
  }
  return `${base} · saved answer (${formatSavedAnswerDate(answer.savedAnswer.savedAt, now)})`;
}

/** Label for the last answer actually shown, or null before any answer exists. */
export function describeLastAnswerSource(
  summary: TelemetrySummary,
  now: number = Date.now(),
): string | null {
  return summary.lastSource === null
    ? null
    : describeAnswerSource(
        {
          inferenceSource: summary.lastSource,
          modelId: summary.lastModelId,
          savedAnswer: summary.lastSavedAnswer,
        },
        now,
      );
}

/** Formats a nullable figure, showing "—" until a real run produced it. */
export function formatMeasured(
  value: number | null,
  format: (measured: number) => string,
): string {
  return value === null ? "—" : format(value);
}

export const EMPTY_TELEMETRY_SUMMARY: TelemetrySummary = {
  totalCalls: 0,
  onDeviceCalls: 0,
  inCloudCalls: 0,
  deterministicFallbackCalls: 0,
  rejectedAnswers: 0,
  avgLatencyMs: null,
  moveCheckPassRate: null,
  lastSource: null,
  lastModelId: null,
  lastModelLabel: null,
  lastSavedAnswer: null,
};

/** What the answer check label needs from an answer. */
export interface AnswerCheckView {
  inferenceSource: CoachInferenceSource;
  savedAnswer: SavedAnswerInfo | null;
  groundedCheck: Pick<GroundedCheckResult, "passed" | "checkedFigures" | "checkedFromFactSelection">;
  /** Set (or true) when a fresh model reply was rejected (the shown text is then not that reply). */
  rejectedModelAnswer?: object | boolean;
}

export type AnswerCheckLabel =
  | "AI reply rejected"
  | "Moves checked"
  | "Moves and figures checked"
  | "Engine facts";

/**
 * The one label for what the answer check covered, shown next to the source:
 * "Moves and figures checked" only when the check also covered the answer's
 * counts and numbers (the study plan, the scouting report), "Moves checked"
 * when it covered the moves it names, "AI reply rejected" when a fresh model
 * reply failed and the offline coach answered, and nothing for the offline
 * coach itself. A saved answer shown after a rejected fresh reply passed the
 * check itself, so it gets the check label, not the rejection.
 */
export function answerCheckLabel(answer: AnswerCheckView): AnswerCheckLabel | null {
  if (answer.rejectedModelAnswer && answer.savedAnswer === null) return "AI reply rejected";
  if (answer.inferenceSource === "deterministic_fallback" || !answer.groundedCheck.passed) return null;
  if (answer.groundedCheck.checkedFromFactSelection) return "Engine facts";
  return answer.groundedCheck.checkedFigures ? "Moves and figures checked" : "Moves checked";
}

/** Features whose answer check also covers figures (see `answerCheckLabel`). */
export const FIGURE_CHECKED_TASKS: ReadonlySet<TelemetryTask> = new Set<TelemetryTask>([
  "deep_review",
  "scouting_report",
]);

/** The check label for a route log entry of `task` that passed. */
export function passedCheckLabel(task: TelemetryTask): Exclude<AnswerCheckLabel, "AI reply rejected"> {
  return FIGURE_CHECKED_TASKS.has(task) ? "Moves and figures checked" : "Moves checked";
}
