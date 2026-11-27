import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Chess } from "chess.js";
import {
  ArrowRight,
  CheckCircle2,
  Lightbulb,
  Loader2,
  RotateCcw,
  SkipForward,
  XCircle,
} from "lucide-react";
import {
  STARTER_EXERCISES,
  getProgressiveHint,
  gradeExerciseAttempt,
  parseUciMove,
  type ProgressiveHint,
  type TrainingExercise,
} from "@grounded-chess/chess-core";
import type { CoachResponse } from "@grounded-chess/hybrid-ai";
import { useApp } from "../context/AppContext";
import {
  ChessBoard,
  type BoardArrow,
  type SquareHighlightKind,
} from "../components/ChessBoard";
import { CoachBadgeRow } from "../components/CoachBadgeRow";
import { HelpTip } from "../components/HelpTip";
import { trainingAccuracyHelp, trainingFirstTryHelp } from "../help/helpText";
import {
  hadPreexistingTrainingDataAtStartup,
  initializeTrainingEvidence,
  markHistoricalTrainingPositions,
  recordTrainingHint,
  recordTrainingMove,
  trainingPositionKey,
  type TrainingEvidenceSnapshot,
} from "../training/trainingEvidence";

type DrillFilter = "due" | "all" | "games";

interface PendingEvidence {
  hintedBeforeFirstMove: boolean;
  firstMoveOutcome: "correct" | "wrong" | null;
  solvedAfterFirstMiss: boolean;
}

/** Explicit hint-coach lifecycle, bound to the exercise that requested it. */
type HintCoachState =
  | { status: "idle" }
  | { status: "loading"; requestId: number; exerciseId: string }
  | { status: "ready"; exerciseId: string; response: CoachResponse }
  | { status: "error"; exerciseId: string; message: string };

function formatDueBadge(dueAt: number, nowMs: number): string {
  if (dueAt <= nowMs) return "Due";
  const diffHours = Math.ceil((dueAt - nowMs) / 3_600_000);
  if (diffHours < 24) return `${diffHours}h`;
  const days = Math.ceil(diffHours / 24);
  return `${days}d`;
}

export function TrainingTab() {
  const { coach, syncedExercises, saveExerciseDoc, trainingEvidenceReady } = useApp();

  const [filter, setFilter] = useState<DrillFilter>("due");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // Per-puzzle interactive attempt state
  const [displayFen, setDisplayFen] = useState<string | null>(null);
  const [attemptMove, setAttemptMove] = useState<{
    from: string;
    to: string;
  } | null>(null);
  const [attemptOutcome, setAttemptOutcome] = useState<{
    correct: boolean;
    feedback: string;
  } | null>(null);

  // Progressive Hints + Offline-Ready Hybrid Coach
  const [hintStage, setHintStage] = useState<0 | 1 | 2 | 3>(0);
  const [hintCoachState, setHintCoachState] = useState<HintCoachState>({
    status: "idle",
  });
  const hintAbortRef = useRef<AbortController | null>(null);
  const hintSeqRef = useRef(0);
  const hintCoachLoading = hintCoachState.status === "loading";
  const hintCoach =
    hintCoachState.status === "ready" ? hintCoachState.response : null;

  // Frame flash + session streak meter
  const [flash, setFlash] = useState<"correct" | "wrong" | null>(null);
  const [flashTick, setFlashTick] = useState(0);
  const [streak, setStreak] = useState(0);
  const [trainingEvidence, setTrainingEvidence] = useState<TrainingEvidenceSnapshot>({
    available: false,
    uniqueFreshPositions: 0,
    unhintedCorrect: 0,
    unhintedFirstMoves: 0,
    hintedBeforeFirstMove: 0,
    solvedAfterFirstMiss: 0,
  });
  const pendingEvidenceRef = useRef(new Map<string, PendingEvidence>());

  useEffect(() => {
    if (!flash) return;
    const t = window.setTimeout(() => setFlash(null), 800);
    return () => window.clearTimeout(t);
  }, [flash, flashTick]);

  // Merge STARTER_EXERCISES with Firestore / local synced exercises
  const allExercises = useMemo<TrainingExercise[]>(() => {
    const byId = new Map<string, TrainingExercise>();
    for (const starter of STARTER_EXERCISES) {
      byId.set(starter.id, starter);
    }
    for (const synced of syncedExercises) {
      byId.set(synced.id, {
        id: synced.id,
        fen: synced.fen,
        sideToMove: synced.sideToMove,
        solutionUci: synced.solutionUci,
        solutionSan: synced.solutionSan,
        altSolutionsUci: synced.altSolutionsUci ?? [],
        theme: synced.theme,
        source: synced.source,
        gameTitle: synced.gameTitle,
        evalGainCp: synced.evalGainCp,
        dueAt: synced.dueAt,
        intervalIndex: synced.intervalIndex,
        attempts: synced.attempts,
        solved: synced.solved,
        lastResult: synced.lastResult,
      });
    }
    return Array.from(byId.values()).sort((a, b) => a.dueAt - b.dueAt);
  }, [syncedExercises]);

  const nowMs = Date.now();
  const filteredExercises = useMemo(() => {
    if (filter === "due") {
      return allExercises.filter((ex) => ex.dueAt <= nowMs);
    }
    if (filter === "games") {
      return allExercises.filter((ex) => ex.source === "game_mistake");
    }
    return allExercises;
  }, [allExercises, filter, nowMs]);

  const activeExercise = useMemo<TrainingExercise | null>(() => {
    if (selectedId) {
      const found = allExercises.find((e) => e.id === selectedId);
      if (found) return found;
    }
    return filteredExercises[0] ?? allExercises[0] ?? null;
  }, [selectedId, allExercises, filteredExercises]);

  useEffect(() => {
    if (!trainingEvidenceReady) return;
    let snapshot = initializeTrainingEvidence(
      [
        ...syncedExercises.map((exercise) => trainingPositionKey(exercise.fen)),
        ...(hadPreexistingTrainingDataAtStartup()
          ? STARTER_EXERCISES.map((exercise) => trainingPositionKey(exercise.fen))
          : []),
      ],
    );
    snapshot = markHistoricalTrainingPositions(
      syncedExercises
        .filter((exercise) => exercise.attempts > 0 || exercise.solved > 0)
        .map((exercise) => trainingPositionKey(exercise.fen)),
    );
    for (const [key, pending] of pendingEvidenceRef.current) {
      if (pending.hintedBeforeFirstMove) snapshot = recordTrainingHint(key);
      if (pending.firstMoveOutcome) {
        snapshot = recordTrainingMove(key, pending.firstMoveOutcome === "correct");
      }
      if (pending.solvedAfterFirstMiss) snapshot = recordTrainingMove(key, true);
    }
    pendingEvidenceRef.current.clear();
    setTrainingEvidence(snapshot);
  }, [allExercises, syncedExercises, trainingEvidenceReady]);

  const recordHintBeforeFirstMove = useCallback(
    (exercise: TrainingExercise) => {
      const key = trainingPositionKey(exercise.fen);
      if (trainingEvidenceReady) {
        setTrainingEvidence(recordTrainingHint(key));
        return;
      }
      const pending = pendingEvidenceRef.current.get(key) ?? {
        hintedBeforeFirstMove: false,
        firstMoveOutcome: null,
        solvedAfterFirstMiss: false,
      };
      if (pending.firstMoveOutcome === null) pending.hintedBeforeFirstMove = true;
      pendingEvidenceRef.current.set(key, pending);
    },
    [trainingEvidenceReady],
  );

  const recordFirstLegalMove = useCallback(
    (exercise: TrainingExercise, correct: boolean) => {
      const key = trainingPositionKey(exercise.fen);
      if (trainingEvidenceReady) {
        setTrainingEvidence(recordTrainingMove(key, correct));
        return;
      }
      const pending = pendingEvidenceRef.current.get(key) ?? {
        hintedBeforeFirstMove: false,
        firstMoveOutcome: null,
        solvedAfterFirstMiss: false,
      };
      if (pending.firstMoveOutcome === null) pending.firstMoveOutcome = correct ? "correct" : "wrong";
      else if (pending.firstMoveOutcome === "wrong" && correct) pending.solvedAfterFirstMiss = true;
      pendingEvidenceRef.current.set(key, pending);
    },
    [trainingEvidenceReady],
  );

  // Reset attempt/hint UI whenever active exercise ID changes
  const activeExerciseId = activeExercise?.id ?? null;
  useEffect(() => {
    setDisplayFen(null);
    setAttemptMove(null);
    setAttemptOutcome(null);
    setHintStage(0);
    // Cancel any in-flight coach hint so it never leaks onto the next puzzle.
    hintSeqRef.current++;
    hintAbortRef.current?.abort();
    hintAbortRef.current = null;
    setHintCoachState({ status: "idle" });
  }, [activeExerciseId]);

  useEffect(() => {
    return () => {
      hintSeqRef.current++;
      hintAbortRef.current?.abort();
    };
  }, []);

  const currentHint = useMemo<ProgressiveHint | null>(() => {
    if (!activeExercise || hintStage === 0) return null;
    try {
      return getProgressiveHint(activeExercise, hintStage);
    } catch {
      return null;
    }
  }, [activeExercise, hintStage]);

  const handlePuzzleMove = useCallback(
    (move: { from: string; to: string; promotion?: string }) => {
      if (!activeExercise || attemptOutcome?.correct) return false;

      const uci = `${move.from}${move.to}${move.promotion ?? ""}`;
      const graded = gradeExerciseAttempt(activeExercise, uci);

      const board = new Chess(activeExercise.fen);
      try {
        board.move(move);
      } catch {
        return false;
      }

      recordFirstLegalMove(activeExercise, graded.correct);

      setAttemptMove({ from: move.from, to: move.to });
      setAttemptOutcome({
        correct: graded.correct,
        feedback: graded.feedback,
      });
      setFlash(graded.correct ? "correct" : "wrong");
      setFlashTick((n) => n + 1);
      setStreak((s) => (graded.correct ? s + 1 : 0));

      if (graded.correct) {
        setDisplayFen(board.fen());
      } else {
        setDisplayFen(activeExercise.fen);
      }

      void saveExerciseDoc(graded.exercise).catch(() => undefined);
      return true;
    },
    [activeExercise, attemptOutcome?.correct, recordFirstLegalMove, saveExerciseDoc],
  );

  const handleAskHintCoach = async () => {
    if (!activeExercise || hintCoachLoading) return;
    recordHintBeforeFirstMove(activeExercise);
    const effectiveStage: 1 | 2 | 3 = hintStage === 0 ? 1 : hintStage;
    if (hintStage === 0) setHintStage(1);
    const detHint = getProgressiveHint(activeExercise, effectiveStage);

    hintAbortRef.current?.abort();
    const controller = new AbortController();
    hintAbortRef.current = controller;
    const requestId = ++hintSeqRef.current;
    const exerciseId = activeExercise.id;
    const isCurrent = () =>
      hintSeqRef.current === requestId && !controller.signal.aborted;

    setHintCoachState({ status: "loading", requestId, exerciseId });
    try {
      const resp = await coach.explainPuzzleHint({
        exercise: activeExercise,
        hintStage: effectiveStage,
        deterministicHint: detHint.text,
        signal: controller.signal,
      });
      if (!isCurrent()) return;
      setHintCoachState({ status: "ready", exerciseId, response: resp });
    } catch (err: unknown) {
      if (!isCurrent()) return;
      if (err instanceof Error && err.name === "AbortError") return;
      setHintCoachState({
        status: "error",
        exerciseId,
        message: "Coach unavailable",
      });
    }
  };

  const handleNextDrill = () => {
    const pool = filteredExercises.length > 0 ? filteredExercises : allExercises;
    if (pool.length === 0) return;
    const idx = pool.findIndex((e) => e.id === activeExercise?.id);
    const next = pool[(idx + 1) % pool.length];
    setSelectedId(next.id);
  };

  const handleRetry = () => {
    setDisplayFen(null);
    setAttemptMove(null);
    setAttemptOutcome(null);
  };

  // Board highlights & arrows for hints / attempt result
  const highlightSquares = useMemo<Record<string, SquareHighlightKind>>(() => {
    const map: Record<string, SquareHighlightKind> = {};
    if (currentHint?.fromSquare && !attemptOutcome?.correct) {
      map[currentHint.fromSquare] = "hint";
    }
    if (attemptMove && attemptOutcome) {
      const kind = attemptOutcome.correct ? "correct" : "wrong";
      map[attemptMove.from] = kind;
      map[attemptMove.to] = kind;
    }
    return map;
  }, [currentHint, attemptMove, attemptOutcome]);

  const boardArrows = useMemo<BoardArrow[]>(() => {
    if (
      currentHint?.stage === 3 &&
      currentHint.moveUci &&
      !attemptOutcome?.correct
    ) {
      try {
        const parsed = parseUciMove(currentHint.moveUci);
        return [{ from: parsed.from, to: parsed.to, kind: "hint" }];
      } catch {
        return [];
      }
    }
    return [];
  }, [currentHint, attemptOutcome?.correct]);

  // Summary metrics
  const stats = useMemo(() => {
    const dueCount = allExercises.filter((e) => e.dueAt <= nowMs).length;
    const totalAttempts = allExercises.reduce((s, e) => s + e.attempts, 0);
    const totalSolved = allExercises.reduce((s, e) => s + e.solved, 0);
    // No attempts yet means no accuracy figure, not 100%.
    const accuracy =
      totalAttempts > 0 ? Math.round((totalSolved / totalAttempts) * 100) : null;
    return {
      dueCount,
      totalSolved,
      accuracy,
      totalDrills: allExercises.length,
    };
  }, [allExercises, nowMs]);

  const firstTryAccuracy =
    trainingEvidence.available && trainingEvidence.unhintedFirstMoves > 0
      ? Math.round((trainingEvidence.unhintedCorrect / trainingEvidence.unhintedFirstMoves) * 100)
      : null;

  const streakPips = Math.min(streak, 10);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_360px] gap-6 items-start max-w-[1440px] mx-auto px-5 sm:px-6 pt-5 pb-10">
      {/* Hero: centred puzzle board */}
      <div className="min-w-0 flex justify-center lg:sticky lg:top-[72px]">
        {activeExercise ? (
          <div className="w-full max-w-[min(680px,calc(100dvh-150px))] space-y-2.5">
            {/* Puzzle header */}
            <div className="flex items-center justify-between gap-3 px-0.5">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                    activeExercise.sideToMove === "w"
                      ? "bg-[#EAECEF]"
                      : "bg-[#18191C] ring-1 ring-[var(--ink-2)]"
                  }`}
                />
                <span className="text-[13px] font-medium text-[var(--ink)]">
                  {activeExercise.sideToMove === "w"
                    ? "White to move"
                    : "Black to move"}
                </span>
              </div>
              <span className="text-[12px] text-[var(--ink-3)] truncate">
                {activeExercise.source === "game_mistake"
                  ? activeExercise.gameTitle || "Game Mistake"
                  : "Starter Drill"}
              </span>
            </div>

            <ChessBoard
              fen={displayFen ?? activeExercise.fen}
              orientation={activeExercise.sideToMove}
              interactive={!attemptOutcome?.correct}
              onMove={handlePuzzleMove}
              lastMove={attemptMove}
              highlightSquares={highlightSquares}
              arrows={boardArrows}
              bezelFlash={flash}
            />

            {/* Attempt feedback bar */}
            {attemptOutcome && (
              <div
                key={flashTick}
                className={`card fade-up px-4 py-3 flex items-center justify-between gap-3 ${
                  attemptOutcome.correct
                    ? "border-[var(--on-device-line)]"
                    : "border-[var(--blunder-line)]"
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  {attemptOutcome.correct ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0 text-[var(--best)]" />
                  ) : (
                    <XCircle className="w-4 h-4 shrink-0 text-[var(--blunder)]" />
                  )}
                  <span className="text-[13px] text-[var(--ink)] leading-snug">
                    {attemptOutcome.feedback}
                  </span>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {!attemptOutcome.correct && (
                    <button
                      type="button"
                      onClick={handleRetry}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-[7px] text-[12.5px] font-medium text-[var(--ink-2)] bg-[var(--surface-2)] border border-[var(--hairline-2)] hover:bg-[var(--surface-3)] hover:text-[var(--ink)] transition-colors"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Retry</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleNextDrill}
                    className="inline-flex items-center gap-1.5 h-8 px-3 rounded-[7px] text-[12.5px] font-semibold bg-[#F2F3F5] text-[#111214] hover:bg-white transition-colors"
                  >
                    <span>Next</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="card w-full max-w-[min(680px,calc(100dvh-150px))] p-10 text-center text-[13px] text-[var(--ink-3)]">
            No drills available
          </div>
        )}
      </div>

      {/* Right panel */}
      <div className="space-y-3.5 min-w-0">
        {/* Figures + streak */}
        <div className="card p-4 space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <div className="label">
                {stats.accuracy === null ? (
                  "Accuracy"
                ) : (
                  <HelpTip tip={trainingAccuracyHelp(stats.accuracy, stats.totalSolved)}>
                    Accuracy
                  </HelpTip>
                )}
              </div>
              <div className="figure text-[36px] leading-none text-[var(--ink)]">
                {stats.accuracy === null ? (
                  "—"
                ) : (
                  <>
                    {stats.accuracy}
                    <span className="text-[20px] text-[var(--ink-3)]">%</span>
                  </>
                )}
              </div>
            </div>
            <div className="space-y-1.5">
              <div className="label">Solved</div>
              <div className="figure text-[36px] leading-none text-[var(--ink)]">
                {stats.totalSolved}
              </div>
            </div>
          </div>

          <div className="pt-3.5 border-t border-[var(--hairline)]">
            <div className="flex items-end justify-between gap-4">
              <div>
                <div className="label">
                  <HelpTip tip={trainingFirstTryHelp}>First try</HelpTip>
                </div>
                <div className="figure text-[30px] leading-none text-[var(--ink)] mt-1.5">
                  {firstTryAccuracy === null ? (
                    "—"
                  ) : (
                    <>
                      {firstTryAccuracy}
                      <span className="text-[18px] text-[var(--ink-3)]">%</span>
                    </>
                  )}
                </div>
              </div>
              <div className="max-w-[230px] text-right text-[11px] leading-[17px] text-[var(--ink-3)]">
                {trainingEvidence.available
                  ? `${trainingEvidence.unhintedCorrect}/${trainingEvidence.unhintedFirstMoves} unhinted first moves · ${trainingEvidence.hintedBeforeFirstMove} hinted first · ${trainingEvidence.solvedAfterFirstMiss} solved after a miss`
                  : trainingEvidenceReady
                    ? "First-try tracking unavailable in this browser"
                    : "Waiting for saved positions"}
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <div className="label">Streak</div>
              <span className="num text-[12px] text-[var(--ink)]">{streak}</span>
            </div>
            <div
              className="flex items-center gap-[5px]"
              aria-label={`Streak ${streak}`}
            >
              {Array.from({ length: 10 }, (slot, i) => (
                <span
                  key={i}
                  className="w-[6px] h-[12px] rounded-[2px] transition-colors duration-200"
                  style={{
                    background:
                      i < streakPips ? "var(--on-device)" : "var(--surface-3)",
                  }}
                />
              ))}
            </div>
          </div>

          <div className="pt-3.5 border-t border-[var(--hairline)] grid grid-cols-2 gap-4">
            <div className="flex items-center justify-between">
              <span className="label">Due</span>
              <span className="num text-[13px] font-semibold text-[var(--ink)]">
                {stats.dueCount}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="label">Drills</span>
              <span className="num text-[13px] font-semibold text-[var(--ink)]">
                {stats.totalDrills}
              </span>
            </div>
          </div>
        </div>

        {/* Hints + hybrid coach */}
        {activeExercise && (
          <div className="card p-4 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[14px] font-semibold tracking-[-0.01em] text-[var(--ink)] truncate">
                Hints
              </h3>

              <div className="inline-flex h-7 rounded-[7px] bg-[var(--surface-2)] border border-[var(--hairline)] p-0.5">
                {([1, 2, 3] as const).map((stage) => (
                  <button
                    key={stage}
                    type="button"
                    aria-label={`Hint stage ${stage}`}
                    onClick={() => {
                      recordHintBeforeFirstMove(activeExercise);
                      setHintStage(stage);
                      hintSeqRef.current++;
                      hintAbortRef.current?.abort();
                      hintAbortRef.current = null;
                      setHintCoachState({ status: "idle" });
                    }}
                    className={`num w-8 rounded-[5px] text-[11.5px] font-medium transition-colors ${
                      hintStage === stage
                        ? "bg-[var(--surface-3)] text-[var(--ink)]"
                        : "text-[var(--ink-3)] hover:text-[var(--ink-2)]"
                    }`}
                  >
                    {stage}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5 text-[12px] text-[var(--ink-2)]">
              <span className="inline-flex items-center h-6 px-2 rounded-[5px] bg-[var(--surface-2)] border border-[var(--hairline)]">
                {activeExercise.theme}
              </span>
              <span className="inline-flex items-center h-6 px-2 rounded-[5px] bg-[var(--surface-2)] border border-[var(--hairline)]">
                {activeExercise.source === "game_mistake"
                  ? "From game"
                  : "Starter"}
              </span>
              {typeof activeExercise.evalGainCp === "number" && (
                <span className="num inline-flex items-center h-6 px-2 rounded-[5px] bg-[var(--surface-2)] border border-[var(--hairline)]">
                  {activeExercise.evalGainCp >= 900
                    ? "Checkmate"
                    : `+${(activeExercise.evalGainCp / 100).toFixed(1)}`}
                </span>
              )}
            </div>

            {currentHint && (
              <div
                key={`${activeExercise.id}-${hintStage}`}
                className="fade-up px-3 py-2.5 rounded-[7px] bg-[var(--surface-2)] border border-[var(--hairline)] text-[13.5px] leading-[21px] text-[var(--ink-2)]"
              >
                {currentHint.text}
              </div>
            )}

            <button
              type="button"
              disabled={hintCoachLoading}
              onClick={() => void handleAskHintCoach()}
              className="w-full inline-flex items-center justify-center gap-2 h-8 rounded-[7px] border border-[var(--hairline-2)] bg-[var(--surface-2)] text-[var(--ink)] text-[12.5px] font-medium hover:bg-[var(--surface-3)] disabled:opacity-60 transition-colors"
            >
              {hintCoachLoading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Lightbulb className="w-3.5 h-3.5 text-[var(--ink-2)]" />
              )}
              <span>Hint</span>
            </button>

            {hintCoachState.status === "error" && (
              <div role="alert" className="text-[12px] text-[var(--blunder)]">
                {hintCoachState.message}
              </div>
            )}

            {hintCoach && (
              <div className="fade-up pt-3.5 border-t border-[var(--hairline)] space-y-2">
                <CoachBadgeRow
                  answer={hintCoach}
                />
                <div className="text-[15px] font-semibold leading-snug text-[var(--ink)]">
                  {hintCoach.headline}
                </div>
                <p className="text-[13.5px] leading-[1.55] text-[var(--ink-2)]">
                  {hintCoach.explanation}
                </p>
                <p className="text-[12.5px] leading-[19px] text-[var(--ink-3)]">
                  {hintCoach.tacticalPlan}
                </p>
              </div>
            )}
          </div>
        )}

        {/* Drill queue */}
        <div className="card overflow-hidden">
          <div className="px-4 pt-3.5 pb-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="label">Queue</span>
                <span className="num text-[11px] text-[var(--ink-3)]">
                  {filteredExercises.length}
                </span>
              </div>
              <button
                type="button"
                onClick={handleNextDrill}
                className="icon-btn"
                aria-label="Next drill"
                title="Next drill"
              >
                <SkipForward className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-3 h-8 rounded-[7px] bg-[var(--surface-2)] border border-[var(--hairline)] p-0.5">
              {(
                [
                  ["due", "Due"],
                  ["all", "All"],
                  ["games", "My Games"],
                ] as Array<[DrillFilter, string]>
              ).map(([id, label]) => {
                const active = filter === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setFilter(id)}
                    className={`rounded-[5px] text-[12px] font-medium transition-colors ${
                      active
                        ? "bg-[var(--surface-3)] text-[var(--ink)]"
                        : "text-[var(--ink-3)] hover:text-[var(--ink-2)]"
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="max-h-[360px] overflow-y-auto border-t border-[var(--hairline)] p-1.5 space-y-0.5">
            {filteredExercises.length === 0 ? (
              <div className="p-6 text-center text-[13px] text-[var(--ink-3)]">
                {filter === "games"
                  ? "No drills from games yet"
                  : "All caught up"}
              </div>
            ) : (
              filteredExercises.map((ex) => {
                const active = activeExercise?.id === ex.id;
                const dueLabel = formatDueBadge(ex.dueAt, nowMs);
                const isDue = dueLabel === "Due";
                return (
                  <button
                    key={ex.id}
                    type="button"
                    onClick={() => setSelectedId(ex.id)}
                    className={`w-full h-12 px-3 rounded-[7px] border flex items-center justify-between gap-2 text-left transition-colors ${
                      active
                        ? "bg-[var(--surface-3)] border-[var(--hairline-2)]"
                        : "border-transparent hover:bg-[var(--surface-2)]"
                    }`}
                  >
                    <div className="min-w-0">
                      <div
                        className={`text-[13px] font-medium truncate ${
                          active ? "text-[var(--ink)]" : "text-[var(--ink-2)]"
                        }`}
                      >
                        {ex.theme}
                      </div>
                      <div className="text-[11.5px] text-[var(--ink-3)] truncate">
                        {ex.source === "game_mistake"
                          ? ex.gameTitle || "Game Mistake"
                          : "Starter"}{" "}
                        ·{" "}
                        <span className="num">
                          {ex.solved}/{ex.attempts}
                        </span>
                      </div>
                    </div>
                    <span
                      className={`num inline-flex items-center h-[20px] px-1.5 rounded-[5px] text-[11px] font-semibold shrink-0 border ${
                        isDue
                          ? "bg-[var(--surface-3)] text-[var(--ink)] border-[var(--hairline-2)]"
                          : "bg-[var(--surface-2)] text-[var(--ink-3)] border-[var(--hairline)]"
                      }`}
                    >
                      {dueLabel}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
