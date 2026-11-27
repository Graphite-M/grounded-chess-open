import {
  answerCheckLabel,
  describeAnswerSource,
  type CoachInferenceSource,
  type GroundedCheckResult,
  type RejectedModelAnswer,
  type SavedAnswerInfo,
} from "@grounded-chess/hybrid-ai";
import { HelpTip } from "./HelpTip";
import { checkLabelHelp, sourceHelp } from "../help/helpText";

/** The provenance fields every coach answer, report and review carries. */
export interface CoachAnswerProvenance {
  inferenceSource: CoachInferenceSource;
  modelId: string | null;
  modelLabel: string;
  /** Set when a saved answer is shown because no model answered now. */
  savedAnswer: SavedAnswerInfo | null;
  latencyMs: number;
  groundedCheck: GroundedCheckResult;
  rejectedModelAnswer?: RejectedModelAnswer;
  fallbackReason?: string;
}

interface CoachBadgeRowProps {
  answer: CoachAnswerProvenance;
  className?: string;
}

/** Semantic CSS colour token for a coach inference source. */
function sourceColorVar(source: CoachInferenceSource): string {
  return source === "on_device"
    ? "var(--on-device)"
    : source === "in_cloud"
      ? "var(--cloud)"
      : "var(--ink-3)";
}

/**
 * Calm inline line: where the shown answer came from (a saved answer says so,
 * with its date), and what the answer check covered, only when a model's
 * answer is shown ("Moves and figures checked" for the study plan and the
 * scouting report). A saved answer was checked again against this request.
 */
export function CoachBadgeRow({ answer, className = "" }: CoachBadgeRowProps) {
  // A saved answer shown after a rejected fresh reply passed the check
  // itself; the rejection is in the route log and the tooltip.
  const checkLabel = answerCheckLabel(answer);
  // The tip says what the source means; the route reason (why the first
  // choice did not answer) follows it, as in the drawer's route log.
  const sourceTip = [sourceHelp(answer), answer.fallbackReason]
    .filter((part): part is string => Boolean(part))
    .join(" ");

  return (
    <div
      className={`inline-flex items-center gap-1.5 text-[12px] text-[var(--ink-2)] whitespace-nowrap ${className}`.trim()}
    >
      <span
        aria-hidden="true"
        className="w-1.5 h-1.5 rounded-full shrink-0"
        style={{ background: sourceColorVar(answer.inferenceSource) }}
      />
      <HelpTip tip={sourceTip}>{describeAnswerSource(answer)}</HelpTip>
      {checkLabel && (
        <>
          <span aria-hidden="true" className="text-[var(--ink-3)]">
            ·
          </span>
          <HelpTip
            tip={checkLabelHelp(checkLabel)}
            className={checkLabel === "AI reply rejected" ? "text-[var(--blunder)]" : "text-[var(--ink-2)]"}
          >
            {checkLabel}
          </HelpTip>
        </>
      )}
    </div>
  );
}
