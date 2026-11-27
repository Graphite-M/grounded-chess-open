import { Loader2, MessageSquareText, RefreshCw, Undo2 } from "lucide-react";
import type { EngineScore, GroundedFact, MoveClassification } from "@grounded-chess/chess-core";
import { inGameEngineLine, type CoachResponse } from "@grounded-chess/hybrid-ai";
import {
  formatMoveCost,
  gradeStyle,
  isSlip,
  mateUnstoppableReason,
} from "../play/playLogic";
import { CoachBadgeRow } from "./CoachBadgeRow";
import { HelpTip } from "./HelpTip";
import { costHelp, gradeHelp } from "../help/helpText";

export interface MoveGrade {
  turnId: number;
  ply: number;
  playedSan: string;
  playedUci: string;
  bestSan: string;
  bestUci: string;
  bestFrom: string;
  bestTo: string;
  classification: MoveClassification;
  cpLoss: number;
  fenBefore: string;
  facts: GroundedFact[];
  /** The engine's best reply to the move the player actually made. */
  replySan?: string;
  /** Engine score of the best move before the player's move (White's point of view). */
  scoreBefore?: EngineScore;
  /** Engine score after the player's move (White's point of view). */
  scoreAfter?: EngineScore;
  /** Every legal move lost to a forced mate: the grade reads "Mate can't be stopped". */
  mateUnstoppable?: boolean;
  /** The engine's line before the move (from the better move) and after it (from the reply). */
  bestLineSan?: string[];
  replyLineSan?: string[];
}

/**
 * The engine's own explanation, shown at once while a model writes the answer.
 * It is computed from the checked facts, never a model answer, and is not
 * counted or labelled as one.
 */
export interface EngineFactsDraft {
  headline: string;
  explanation: string;
}

export type CoachSubState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "drafting"; draft: EngineFactsDraft; writer: string }
  | { status: "ready"; response: CoachResponse }
  | { status: "error"; message: string };

/** Per-move feedback card: explicit union, bound to the human turn that produced it. */
export type MoveFeedbackState =
  | { status: "idle" }
  | { status: "evaluating"; turnId: number; playedSan: string }
  | { status: "graded"; grade: MoveGrade; coach: CoachSubState }
  | { status: "error"; turnId: number; message: string };

export function LiveCoachFeedback({
  feedback,
  canTakeBack,
  onTakeBackRetry,
  onExplain,
  hasMoves,
}: {
  feedback: MoveFeedbackState;
  canTakeBack: boolean;
  onTakeBackRetry: () => void;
  onExplain: (grade: MoveGrade) => void;
  hasMoves: boolean;
}) {
  if (feedback.status === "idle") {
    return (
      <div className="mt-3 text-[13px] text-[var(--ink-3)]">
        {hasMoves ? "Waiting for your move" : "No moves yet"}
      </div>
    );
  }
  if (feedback.status === "evaluating") {
    return (
      <div className="mt-3 flex items-center gap-2 text-[13px] text-[var(--ink-3)]">
        <Loader2 className="w-3.5 h-3.5 animate-spin" />
        <span>
          Checking <span className="san text-[var(--ink-2)]">{feedback.playedSan}</span>…
        </span>
      </div>
    );
  }
  if (feedback.status === "error") {
    return (
      <div className="mt-3 text-[13px] text-[var(--blunder)]">{feedback.message}</div>
    );
  }

  const { grade, coach } = feedback;
  const style = gradeStyle(grade.classification, grade.mateUnstoppable);
  const slip = isSlip(grade.classification) && !grade.mateUnstoppable;
  // The engine's own key-reason sentence, shown under a model's answer so the
  // decisive fact is visible even when the model words it badly.
  const engineLine = inGameEngineLine({
    fenBefore: grade.fenBefore,
    playedSan: grade.playedSan,
    bestSan: grade.bestSan,
    replySan: grade.replySan,
    scoreBefore: grade.scoreBefore,
    scoreAfter: grade.scoreAfter,
    classification: grade.classification,
  });
  // No fresh model answer was shown (busy, cut off, rejected or offline, so
  // the offline coach or a saved answer is shown), so the player can ask the
  // models again; a new request and route log entry follow.
  const canAskAgain =
    coach.status === "ready" &&
    (coach.response.inferenceSource === "deterministic_fallback" ||
      coach.response.savedAnswer !== null);

  return (
    <div className="mt-3.5 space-y-3 fade-up">
      <div className="flex flex-wrap items-center gap-2">
        <HelpTip
          tip={gradeHelp(grade.classification, grade.mateUnstoppable)}
          className="inline-flex items-center gap-1.5 h-[22px] px-2 rounded-full text-[11.5px] font-semibold"
          style={{
            color: style.color,
            background: `color-mix(in srgb, ${style.color} 14%, transparent)`,
            border: `1px solid color-mix(in srgb, ${style.color} 30%, transparent)`,
          }}
        >
          {style.label}
        </HelpTip>
        <span className="san text-[14px] text-[var(--ink)]">{grade.playedSan}</span>
        {slip && (
          <>
            <HelpTip
              tip={costHelp(formatMoveCost(grade), grade.playedSan, grade.bestSan, grade.cpLoss)}
              className="num text-[12px] font-semibold text-[var(--blunder)]"
            >
              {formatMoveCost(grade)}
            </HelpTip>
            <span className="text-[12.5px] text-[var(--ink-3)]">·</span>
            <span className="text-[12.5px] text-[var(--ink-2)]">
              Better: <span className="san text-[var(--on-device)]">{grade.bestSan}</span>
            </span>
          </>
        )}
      </div>

      {grade.mateUnstoppable && coach.status !== "ready" && (
        <p className="text-[13.5px] leading-[1.55] text-[var(--ink-2)] max-w-[62ch]">
          {mateUnstoppableReason(grade)}
        </p>
      )}

      {coach.status === "loading" && (
        <div className="space-y-2" aria-busy="true">
          <div className="h-4 w-2/3 rounded-[5px] bg-[var(--surface-2)] animate-pulse" />
          <div className="h-3.5 w-full rounded bg-[var(--surface-2)] animate-pulse" />
        </div>
      )}
      {coach.status === "drafting" && (
        <div className="space-y-1.5" aria-busy="true" data-testid="engine-facts-draft">
          <div className="inline-flex items-center gap-1.5 text-[12px] text-[var(--ink-2)]">
            <span
              aria-hidden="true"
              className="w-1.5 h-1.5 rounded-full shrink-0 bg-[var(--ink-3)] animate-pulse"
            />
            <span>Engine facts · {coach.writer} is choosing a lesson…</span>
          </div>
          <div className="text-[15px] font-semibold leading-snug text-[var(--ink)]">
            {coach.draft.headline}
          </div>
          <p className="text-[13.5px] leading-[1.55] text-[var(--ink-2)] max-w-[62ch]">
            {coach.draft.explanation}
          </p>
        </div>
      )}
      {coach.status === "ready" && (
        <div className="space-y-1.5">
          <CoachBadgeRow
            answer={coach.response}
          />
          <div className="text-[15px] font-semibold leading-snug text-[var(--ink)]">
            {coach.response.headline}
          </div>
          <p className="text-[13.5px] leading-[1.55] text-[var(--ink-2)] max-w-[62ch]">
            {coach.response.explanation}
          </p>
          {engineLine !== null &&
            coach.response.inferenceSource !== "deterministic_fallback" &&
            !coach.response.groundedCheck.checkedFromFactSelection && (
            <p
              data-testid="engine-key-reason"
              className="text-[12.5px] leading-[1.5] text-[var(--ink-3)] max-w-[62ch] pt-0.5"
            >
              <span className="font-semibold text-[var(--ink-2)]">Engine:</span> {engineLine}
            </p>
          )}
        </div>
      )}
      {coach.status === "error" && (
        <div className="text-[12.5px] text-[var(--blunder)]">{coach.message}</div>
      )}

      {(slip || coach.status === "idle" || coach.status === "error" || canAskAgain) && (
        <div className="flex flex-wrap items-center gap-2">
          {slip && (
            <button
              type="button"
              onClick={onTakeBackRetry}
              disabled={!canTakeBack}
              className="h-8 px-3 inline-flex items-center gap-1.5 rounded-[7px] text-[12.5px] font-semibold bg-[#F2F3F5] text-[#111214] hover:bg-white disabled:opacity-40 transition-colors"
            >
              <Undo2 className="w-3.5 h-3.5" />
              Take back &amp; retry
            </button>
          )}
          {(coach.status === "idle" || coach.status === "error") && (
            <button
              type="button"
              onClick={() => onExplain(grade)}
              className="h-8 px-3 inline-flex items-center gap-1.5 rounded-[7px] text-[12.5px] font-medium text-[var(--ink)] bg-[var(--surface-2)] border border-[var(--hairline-2)] hover:bg-[var(--surface-3)] transition-colors"
            >
              <MessageSquareText className="w-3.5 h-3.5 text-[var(--ink-2)]" />
              Explain my move
            </button>
          )}
          {canAskAgain && (
            <button
              type="button"
              onClick={() => onExplain(grade)}
              className="h-8 px-3 inline-flex items-center gap-1.5 rounded-[7px] text-[12.5px] font-medium text-[var(--ink)] bg-[var(--surface-2)] border border-[var(--hairline-2)] hover:bg-[var(--surface-3)] transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5 text-[var(--ink-2)]" />
              Ask again
            </button>
          )}
        </div>
      )}
    </div>
  );
}
