import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Chess } from "chess.js";
import {
  ArrowLeftRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileInput,
  FlipVertical2,
  Loader2,
  RefreshCw,
  RotateCcw,
  Undo2,
  X,
} from "lucide-react";
import {
  SPEED_PROFILES,
  buildCounterfactualReport,
  buildTriptychSteps,
  describeGame,
  extractGroundedFacts,
  formatScore,
  parseUciMove,
  type AnalysisResult,
  type CandidateLine,
  type CounterfactualReport,
  type EngineScore,
  type GroundedFact,
  type SpeedProfileId,
} from "@grounded-chess/chess-core";
import type { CoachResponse } from "@grounded-chess/hybrid-ai";
import { useApp } from "../context/AppContext";
import { TACTICAL_PRESETS } from "../data/presets";
import { ChessBoard, type BoardArrow } from "../components/ChessBoard";
import { CoachBadgeRow } from "../components/CoachBadgeRow";
import { LoadPositionModal } from "../components/LoadPositionModal";
import { ModeToggle } from "../components/ModeToggle";
import { PlayVsAgentView } from "./PlayVsAgentView";
import { HelpTip } from "../components/HelpTip";
import { depthHelp, scoreHelp } from "../help/helpText";

interface HistoryEntry {
  fen: string;
  lastMove: { from: string; to: string } | null;
  san: string | null;
}

const SPEED_ORDER: SpeedProfileId[] = ["bullet", "blitz", "rapid", "full"];

/** Explicit coach lifecycle: Regenerate keeps the previous answer visible (dimmed) while loading. */
type CoachState =
  | { status: "idle" }
  | { status: "loading"; preview: string; previous: CoachResponse | null }
  | { status: "ready"; response: CoachResponse }
  | { status: "error"; message: string; previous: CoachResponse | null };

/** Explicit counterfactual lifecycle: a non-abort failure lands in a retryable `error`. */
type CounterfactualState =
  | { status: "idle" }
  | {
      status: "computing";
      target: CandidateLine;
      report: CounterfactualReport | null;
    }
  | {
      status: "ready";
      target: CandidateLine;
      report: CounterfactualReport;
      coach: CoachResponse;
    }
  | {
      status: "error";
      target: CandidateLine;
      report: CounterfactualReport | null;
      message: string;
    };

function previousCoach(state: CoachState): CoachResponse | null {
  if (state.status === "ready") return state.response;
  if (state.status === "loading" || state.status === "error") {
    return state.previous;
  }
  return null;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

/** Tab 1: `Play Agent` (default) | `Free Board` analysis. */
export function LiveAnalysisTab() {
  const { liveMode } = useApp();
  const toggle = <ModeToggle />;
  return liveMode === "play" ? (
    <PlayVsAgentView modeToggle={toggle} />
  ) : (
    <FreeBoardView modeToggle={toggle} />
  );
}

function FreeBoardView({ modeToggle }: { modeToggle: ReactNode }) {
  const {
    engine,
    queue,
    engineReady,
    engineError,
    coach,
    modeOverride,
    effectiveOnline,
  } = useApp();

  const defaultPreset = TACTICAL_PRESETS[0];
  const [activePresetId, setActivePresetId] = useState<string | null>(
    defaultPreset.id,
  );
  const [history, setHistory] = useState<HistoryEntry[]>([
    { fen: defaultPreset.fen, lastMove: null, san: null },
  ]);
  const [cursor, setCursor] = useState(0);
  const [orientation, setOrientation] = useState<"w" | "b">(
    defaultPreset.orientation,
  );
  const [speedProfile, setSpeedProfile] = useState<SpeedProfileId>("blitz");
  const [loadModalOpen, setLoadModalOpen] = useState(false);

  // Stockfish live analysis state
  const [candidates, setCandidates] = useState<CandidateLine[]>([]);
  const [analysisResult, setAnalysisResult] = useState<AnalysisResult | null>(
    null,
  );
  const [analyzing, setAnalyzing] = useState(false);

  // Grounded AI Coach state (explicit discriminated union)
  const [coachState, setCoachState] = useState<CoachState>({ status: "idle" });
  const [factsExpanded, setFactsExpanded] = useState(false);
  const [coachRefreshNonce, setCoachRefreshNonce] = useState(0);
  const coachLoading = coachState.status === "loading";
  const coachResponse = previousCoach(coachState);
  const streamingPreview =
    coachState.status === "loading" ? coachState.preview : "";

  // Counterfactual state (explicit discriminated union + monotonic requestId)
  const [counterfactual, setCounterfactual] = useState<CounterfactualState>({
    status: "idle",
  });
  const counterfactualSeqRef = useRef(0);
  const counterfactualTargetUci =
    counterfactual.status === "idle" ? null : counterfactual.target.uci;
  const counterfactualReport =
    counterfactual.status === "idle" ? null : counterfactual.report;
  const counterfactualLoading = counterfactual.status === "computing";

  const currentEntry = history[cursor] ?? history[0];
  const currentFen = currentEntry.fen;

  const board = useMemo(() => {
    try {
      return new Chess(currentFen);
    } catch {
      return new Chess();
    }
  }, [currentFen]);

  const terminalLabel = useMemo(() => describeGame(board), [board]);
  const hasLegalMoves = useMemo(() => board.moves().length > 0, [board]);

  // Derived verified facts
  const verifiedFacts = useMemo<GroundedFact[]>(() => {
    if (!analysisResult) return [];
    try {
      return extractGroundedFacts(
        analysisResult.fen,
        analysisResult,
        analysisResult.candidates,
      );
    } catch {
      return [];
    }
  }, [analysisResult]);

  // Derived 3-ply continuation steps
  const triptychSteps = useMemo(() => {
    const top = candidates[0];
    if (!top) return [];
    try {
      return buildTriptychSteps(currentFen, top.pvUci);
    } catch {
      return [];
    }
  }, [currentFen, candidates]);

  // Keyboard arrow navigation
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (loadModalOpen) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        setCursor((c) => Math.max(0, c - 1));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        setCursor((c) => Math.min(history.length - 1, c + 1));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [history.length, loadModalOpen]);

  const counterfactualAbortRef = useRef<AbortController | null>(null);
  useEffect(() => {
    return () => {
      counterfactualSeqRef.current++;
      counterfactualAbortRef.current?.abort();
    };
  }, []);

  /** Cancels any in-flight comparison so a late result can never land on a new position. */
  const resetCounterfactual = useCallback(() => {
    counterfactualSeqRef.current++;
    counterfactualAbortRef.current?.abort();
    counterfactualAbortRef.current = null;
    setCounterfactual({ status: "idle" });
  }, []);

  // Run Stockfish 19 adaptive analysis whenever FEN or speedProfile changes
  useEffect(() => {
    resetCounterfactual();

    if (!engine || !queue || !engineReady || !hasLegalMoves) {
      setCandidates([]);
      setAnalysisResult(null);
      setAnalyzing(false);
      setCoachState({ status: "idle" });
      return;
    }

    const controller = new AbortController();
    setAnalyzing(true);
    setAnalysisResult(null);
    setCandidates([]);
    setCoachState({ status: "idle" });

    void queue
      .enqueue(
        (signal) =>
          engine.runAdaptiveAnalysis(currentFen, {
            profile: speedProfile,
            multiPv: 3,
            signal,
            onProgress: (nextCandidates) => {
              if (!controller.signal.aborted) {
                setCandidates(nextCandidates);
              }
            },
          }),
        { priority: 100, signal: controller.signal },
      )
      .then((res) => {
        if (controller.signal.aborted) return;
        setCandidates(res.candidates);
        setAnalysisResult(res);
        setAnalyzing(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        if (err instanceof Error && err.name === "AbortError") return;
        setAnalyzing(false);
      });

    return () => {
      controller.abort();
    };
  }, [currentFen, speedProfile, engine, queue, engineReady, hasLegalMoves]);

  // Run Grounded AI Coach when Stockfish analysis settles (or on Regenerate)
  useEffect(() => {
    if (!analysisResult) return;

    const controller = new AbortController();
    setCoachState((prev) => ({
      status: "loading",
      preview: "",
      previous: previousCoach(prev),
    }));

    const best = analysisResult.bestMove;
    const second = analysisResult.candidates[1];
    const facts = (() => {
      try {
        return extractGroundedFacts(
          analysisResult.fen,
          analysisResult,
          analysisResult.candidates,
        );
      } catch {
        return [];
      }
    })();

    void coach
      .explainMoveStream(
        {
          fen: analysisResult.fen,
          sideToMove: new Chess(analysisResult.fen).turn(),
          bestMoveSan: best.san,
          bestMoveUci: best.uci,
          evalDisplay: formatScore(best.score),
          bestScore: best.score,
          pvSan: best.pvSan,
          facts,
          secondBestSan: second?.san,
          secondBestScore: second?.score,
          signal: controller.signal,
        },
        (chunk) => {
          if (controller.signal.aborted) return;
          setCoachState((s) =>
            s.status === "loading"
              ? { ...s, preview: chunk.verifiedPreview }
              : s,
          );
        },
      )
      .then((resp) => {
        if (controller.signal.aborted) return;
        setCoachState({ status: "ready", response: resp });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        setCoachState((s) => ({
          status: "error",
          message: "Coach unavailable",
          previous: previousCoach(s),
        }));
      });

    return () => {
      controller.abort();
    };
  }, [analysisResult, coach, modeOverride, effectiveOnline, coachRefreshNonce]);

  const runCounterfactual = useCallback(
    async (altCandidate: CandidateLine) => {
      if (!engine || !queue || !analysisResult) return;
      counterfactualAbortRef.current?.abort();
      const controller = new AbortController();
      counterfactualAbortRef.current = controller;
      const requestId = ++counterfactualSeqRef.current;
      const isCurrent = () =>
        counterfactualSeqRef.current === requestId && !controller.signal.aborted;

      setCounterfactual({ status: "computing", target: altCandidate, report: null });

      let report: CounterfactualReport | null = null;
      try {
        const built = await queue.enqueue(
          (signal) =>
            buildCounterfactualReport(
              engine,
              analysisResult.fen,
              analysisResult.bestMove,
              altCandidate.uci,
              750,
              signal,
            ),
          { priority: 110, signal: controller.signal },
        );
        if (!isCurrent()) return;
        report = built;
        setCounterfactual({ status: "computing", target: altCandidate, report: built });

        const explanation = await coach.explainCounterfactual({
          report: built,
          signal: controller.signal,
        });
        if (!isCurrent()) return;
        setCounterfactual({
          status: "ready",
          target: altCandidate,
          report: built,
          coach: explanation,
        });
      } catch (err: unknown) {
        if (!isCurrent() || isAbortError(err)) return;
        setCounterfactual({
          status: "error",
          target: altCandidate,
          report,
          message: report ? "Couldn't write explanation" : "Comparison failed",
        });
      }
    },
    [engine, queue, analysisResult, coach],
  );

  const handleMove = useCallback(
    (move: { from: string; to: string; promotion?: string }) => {
      const next = new Chess(currentFen);
      try {
        const applied = next.move(move);
        if (!applied) return false;
        const entry: HistoryEntry = {
          fen: next.fen(),
          lastMove: { from: applied.from, to: applied.to },
          san: applied.san,
        };
        setHistory((prev) => [...prev.slice(0, cursor + 1), entry]);
        setCursor((c) => c + 1);
        setActivePresetId(null);
        return true;
      } catch {
        return false;
      }
    },
    [currentFen, cursor],
  );

  const handlePlayUci = useCallback(
    (uci: string) => {
      try {
        const parsed = parseUciMove(uci);
        handleMove(parsed);
      } catch {
        // Ignore invalid UCI
      }
    },
    [handleMove],
  );

  const loadPreset = (presetId: string) => {
    const preset = TACTICAL_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setActivePresetId(preset.id);
    setHistory([{ fen: preset.fen, lastMove: null, san: null }]);
    setCursor(0);
    setOrientation(preset.orientation);
  };

  const handleLoadBoard = (loaded: Chess) => {
    const verbose = loaded.history({ verbose: true });
    if (verbose.length === 0) {
      setHistory([{ fen: loaded.fen(), lastMove: null, san: null }]);
      setCursor(0);
    } else {
      const startFen = verbose[0].before;
      const entries: HistoryEntry[] = [
        { fen: startFen, lastMove: null, san: null },
      ];
      for (const m of verbose) {
        entries.push({
          fen: m.after,
          lastMove: { from: m.from, to: m.to },
          san: m.san,
        });
      }
      setHistory(entries);
      setCursor(entries.length - 1);
    }
    setActivePresetId(null);
    setOrientation(loaded.turn());
  };

  const handleReset = () => {
    if (activePresetId) {
      loadPreset(activePresetId);
      return;
    }
    setHistory([history[0]]);
    setCursor(0);
  };

  const handleUndo = () => {
    if (cursor > 0) {
      setCursor((c) => c - 1);
    }
  };

  // Board arrows: confirmed/provisional best move + optional counterfactual arrow
  const boardArrows = useMemo<BoardArrow[]>(() => {
    const list: BoardArrow[] = [];
    const best = candidates[0];
    if (best) {
      list.push({
        from: best.from,
        to: best.to,
        kind: analysisResult ? "confirmed" : "provisional",
      });
    }
    if (counterfactualTargetUci) {
      try {
        const parsed = parseUciMove(counterfactualTargetUci);
        list.push({
          from: parsed.from,
          to: parsed.to,
          kind: "counterfactual",
        });
      } catch {
        // Ignore
      }
    }
    return list;
  }, [candidates, analysisResult, counterfactualTargetUci]);

  const topScore = candidates[0]?.score ?? null;
  const turnLabel = board.turn() === "w" ? "White to move" : "Black to move";

  /* ─── Preview & position menu state ─── */
  const [previewArrow, setPreviewArrow] = useState<BoardArrow | null>(null);
  const [hoverPreviewStepIdx, setHoverPreviewStepIdx] = useState<number | null>(
    null,
  );
  const [lockedPreviewStepIdx, setLockedPreviewStepIdx] = useState<
    number | null
  >(null);
  const [positionMenuOpen, setPositionMenuOpen] = useState(false);
  const positionMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setPreviewArrow(null);
    setHoverPreviewStepIdx(null);
    setLockedPreviewStepIdx(null);
  }, [currentFen]);

  useEffect(() => {
    if (!positionMenuOpen) return;
    const onPointer = (e: PointerEvent) => {
      if (!positionMenuRef.current?.contains(e.target as Node)) {
        setPositionMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPositionMenuOpen(false);
    };
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [positionMenuOpen]);

  /** Play the first `count` plies of a PV from the current position. */
  const playPvPrefix = useCallback(
    (pvUci: string[], count: number) => {
      const sim = new Chess(currentFen);
      const entries: HistoryEntry[] = [];
      for (const uci of pvUci.slice(0, count)) {
        try {
          const applied = sim.move(parseUciMove(uci));
          if (!applied) break;
          entries.push({
            fen: sim.fen(),
            lastMove: { from: applied.from, to: applied.to },
            san: applied.san,
          });
        } catch {
          break;
        }
      }
      if (entries.length === 0) return;
      setHistory((prev) => [...prev.slice(0, cursor + 1), ...entries]);
      setCursor((c) => c + entries.length);
      setActivePresetId(null);
    },
    [currentFen, cursor],
  );

  const uciArrow = (
    uci: string,
    kind: BoardArrow["kind"],
  ): BoardArrow | null => {
    try {
      const p = parseUciMove(uci);
      return { from: p.from, to: p.to, kind };
    } catch {
      return null;
    }
  };

  const activePreviewIdx = hoverPreviewStepIdx ?? lockedPreviewStepIdx;
  const previewStep =
    activePreviewIdx !== null ? (triptychSteps[activePreviewIdx] ?? null) : null;
  const clearPreview = () => {
    setHoverPreviewStepIdx(null);
    setLockedPreviewStepIdx(null);
  };

  const displayFen = previewStep ? previewStep.fenAfter : currentFen;
  const displayLastMove = previewStep
    ? { from: previewStep.from, to: previewStep.to }
    : currentEntry.lastMove;
  const displayArrows: BoardArrow[] = previewStep
    ? [
        {
          from: previewStep.from,
          to: previewStep.to,
          kind: activePreviewIdx === 0 ? "confirmed" : "provisional",
        },
      ]
    : previewArrow
      ? [...boardArrows, previewArrow]
      : boardArrows;

  const activePreset = TACTICAL_PRESETS.find((p) => p.id === activePresetId);
  const bestLine = analysisResult?.bestMove ?? candidates[0] ?? null;

  const showCoachProsePlan = Boolean(
    coachResponse &&
      coachResponse.tacticalPlan &&
      coachResponse.inferenceSource !== "deterministic_fallback" &&
      !/^(?:Play|Continue with)\s/i.test(coachResponse.tacticalPlan),
  );

  /* ─── Fused board toolbar ─── */
  const boardToolbar = (
    <div className="h-11 flex items-center justify-between gap-2 pl-3 pr-1.5 bg-[var(--surface-1)] border border-[var(--hairline-2)] border-t-[var(--hairline)] rounded-b-[8px]">
      <div className="flex items-center gap-2.5 min-w-0">
        <span
          className="w-2.5 h-2.5 rounded-full shrink-0"
          style={
            board.turn() === "w"
              ? { background: "#EAECEF" }
              : {
                  background: "#18191C",
                  boxShadow: "0 0 0 1px rgba(242, 243, 245, 0.55)",
                }
          }
          title={turnLabel}
          aria-label={turnLabel}
          role="img"
        />

        {/* Position combobox */}
        <div className="relative min-w-0" ref={positionMenuRef}>
          <button
            type="button"
            onClick={() => setPositionMenuOpen((o) => !o)}
            aria-haspopup="listbox"
            aria-expanded={positionMenuOpen}
            className="h-7 max-w-[240px] inline-flex items-center gap-2 pl-2.5 pr-2 rounded-[6px] bg-[var(--surface-2)] border border-[var(--hairline)] hover:border-[var(--hairline-2)] text-[12.5px] font-medium text-[var(--ink)] transition-colors"
          >
            <span className="truncate">
              {activePreset?.label ?? "Custom position"}
            </span>
            <ChevronDown
              className="w-3.5 h-3.5 text-[var(--ink-3)] shrink-0 transition-transform duration-150"
              style={{
                transform: positionMenuOpen ? "rotate(180deg)" : undefined,
              }}
            />
          </button>
          {positionMenuOpen && (
            <div
              role="listbox"
              aria-label="Position"
              className="absolute left-0 bottom-[calc(100%+6px)] z-40 w-[236px] p-1 rounded-[10px] bg-[var(--surface-2)] border border-[var(--hairline-2)] fade-up"
              style={{ boxShadow: "var(--shadow-pop)" }}
            >
              {TACTICAL_PRESETS.map((preset) => {
                const active = preset.id === activePresetId;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    role="option"
                    aria-selected={active}
                    onClick={() => {
                      loadPreset(preset.id);
                      setPositionMenuOpen(false);
                    }}
                    className={`w-full h-8 flex items-center justify-between gap-2 px-2.5 rounded-[7px] text-[12.5px] text-left transition-colors ${
                      active
                        ? "text-[var(--ink)] bg-[var(--surface-3)]"
                        : "text-[var(--ink-2)] hover:bg-[var(--surface-3)] hover:text-[var(--ink)]"
                    }`}
                  >
                    <span className="truncate">{preset.label}</span>
                    {active && (
                      <Check className="w-3.5 h-3.5 text-[var(--ink)]" />
                    )}
                  </button>
                );
              })}
              <div className="h-px my-1 mx-1.5 bg-[var(--hairline)]" />
              <button
                type="button"
                onClick={() => {
                  setPositionMenuOpen(false);
                  setLoadModalOpen(true);
                }}
                className="w-full h-8 flex items-center gap-2 px-2.5 rounded-[7px] text-[12.5px] text-[var(--ink-2)] hover:bg-[var(--surface-3)] hover:text-[var(--ink)] transition-colors"
              >
                <FileInput className="w-3.5 h-3.5 text-[var(--ink-3)]" />
                <span>Import Position…</span>
              </button>
            </div>
          )}
        </div>

        {previewStep !== null && activePreviewIdx !== null ? (
          <div className="inline-flex items-center gap-1.5 h-6 px-2 rounded-[5px] bg-[var(--surface-2)] border border-[var(--hairline-2)] text-[11.5px] text-[var(--ink-2)] whitespace-nowrap">
            <span className="num">Previewing move {activePreviewIdx + 1}</span>
            <span aria-hidden="true" className="text-[var(--ink-3)]">
              ·
            </span>
            <button
              type="button"
              onClick={clearPreview}
              className="font-medium text-[var(--ink)] hover:underline"
            >
              Reset
            </button>
          </div>
        ) : terminalLabel ? (
          <span className="pill tone-blunder truncate">{terminalLabel}</span>
        ) : null}
      </div>

      <div className="flex items-center">
        <button
          type="button"
          onClick={() => setCursor((c) => Math.max(0, c - 1))}
          disabled={cursor === 0}
          className="icon-btn"
          aria-label="Previous move"
          title="Previous move"
        >
          <ChevronLeft className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => setCursor((c) => Math.min(history.length - 1, c + 1))}
          disabled={cursor >= history.length - 1}
          className="icon-btn"
          aria-label="Next move"
          title="Next move"
        >
          <ChevronRight className="w-4 h-4" />
        </button>
        <span className="w-px h-4 bg-[var(--hairline)] mx-1" />
        <button
          type="button"
          onClick={handleUndo}
          disabled={cursor === 0}
          className="icon-btn"
          aria-label="Undo"
          title="Undo"
        >
          <Undo2 className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={handleReset}
          className="icon-btn"
          aria-label="Reset"
          title="Reset"
        >
          <RotateCcw className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => setOrientation((o) => (o === "w" ? "b" : "w"))}
          className="icon-btn"
          aria-label="Flip board"
          title="Flip board"
        >
          <FlipVertical2 className="w-4 h-4" />
        </button>
      </div>
    </div>
  );

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 pt-5">
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_380px] xl:grid-cols-[minmax(0,1fr)_440px] gap-6 items-start">
        {/* ─── LEFT: board stage ─── */}
        <div className="lg:sticky lg:top-[72px]">
          <div
            className="mx-auto"
            style={{ width: "min(100%, calc(100dvh - 150px))" }}
          >
            <ChessBoard
              fen={displayFen}
              orientation={orientation}
              interactive={previewStep === null}
              onMove={handleMove}
              lastMove={displayLastMove}
              arrows={displayArrows}
              evalScore={topScore}
              showEvalBar={true}
              footer={boardToolbar}
            />
          </div>
        </div>

        {/* ─── RIGHT: Engine → Coach → Continuation ─── */}
        <div className="space-y-3.5 min-w-0">
          <div className="flex items-center justify-between gap-3">
            {modeToggle}
          </div>

          {/* Engine card */}
          <section className="card p-4">
            <div className="flex items-center justify-between gap-3 mb-3">
              <div className="flex items-baseline gap-2.5 min-w-0">
                <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-[var(--ink)] whitespace-nowrap">
                  Best Moves
                </h2>
                {engineError ? (
                  <span
                    className="num text-[12px] text-[var(--blunder)] truncate max-w-[180px]"
                    title={engineError}
                  >
                    {engineError}
                  </span>
                ) : !engineReady ? (
                  <span className="inline-flex items-center gap-1 num text-[12px] text-[var(--ink-3)]">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    Loading…
                  </span>
                ) : analyzing ? (
                  <span className="inline-flex items-center gap-1 num text-[12px] text-[var(--ink-2)] whitespace-nowrap">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    <HelpTip tip={depthHelp(candidates[0]?.depth ?? 0)}>
                      Depth {candidates[0]?.depth ?? 0}
                    </HelpTip>
                  </span>
                ) : analysisResult ? (
                  <HelpTip
                    tip={depthHelp(analysisResult.depth)}
                    className="num text-[12px] text-[var(--ink-3)] whitespace-nowrap"
                  >
                    Depth {analysisResult.depth}
                  </HelpTip>
                ) : null}
              </div>

              {/* Speed segmented control */}
              <div
                className="inline-flex shrink-0 h-7 rounded-[7px] bg-[var(--surface-2)] border border-[var(--hairline)] p-0.5"
                role="radiogroup"
                aria-label="Thinking time"
              >
                {SPEED_ORDER.map((id) => {
                  const prof = SPEED_PROFILES[id];
                  const active = speedProfile === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      title={prof.label}
                      onClick={() => setSpeedProfile(id)}
                      className={`num px-2 rounded-[5px] text-[11px] font-medium transition-colors ${
                        active
                          ? "bg-[var(--surface-3)] text-[var(--ink)]"
                          : "text-[var(--ink-3)] hover:text-[var(--ink-2)]"
                      }`}
                    >
                      {(prof.budgetMs / 1000).toFixed(1)}s
                    </button>
                  );
                })}
              </div>
            </div>

            {/* MultiPV rows */}
            <div className="space-y-1">
              {!hasLegalMoves ? (
                <div className="h-11 flex items-center justify-center text-[13px] text-[var(--ink-3)]">
                  {terminalLabel ?? "Game over"}
                </div>
              ) : candidates.length === 0 ? (
                <div className="space-y-1" aria-busy="true">
                  {[0, 1, 2].map((i) => (
                    <div
                      key={i}
                      className="h-11 rounded-[8px] bg-[var(--surface-2)] animate-pulse"
                      style={{ opacity: 1 - i * 0.25 }}
                    />
                  ))}
                </div>
              ) : (
                candidates.slice(0, 3).map((cand, idx) => {
                  const isBest = idx === 0;
                  const isComparing = counterfactualTargetUci === cand.uci;
                  const canCompare = !isBest && Boolean(analysisResult);

                  return (
                    <div
                      key={`${cand.multipv}-${cand.uci}`}
                      onMouseEnter={() => {
                        if (!isBest)
                          setPreviewArrow({
                            from: cand.from,
                            to: cand.to,
                            kind: "hint",
                          });
                      }}
                      onMouseLeave={() => setPreviewArrow(null)}
                      className={`group h-11 grid grid-cols-[20px_78px_60px_minmax(0,1fr)_28px] items-center gap-2.5 pl-2.5 pr-1.5 rounded-[8px] border transition-colors ${
                        isComparing
                          ? "bg-[var(--cloud-bg)] border-[var(--cloud-line)]"
                          : isBest
                            ? "bg-[var(--surface-2)] border-[var(--hairline)]"
                            : "border-transparent hover:bg-[var(--surface-2)]"
                      }`}
                    >
                      <span className="num text-[11px] text-[var(--ink-3)]">
                        #{idx + 1}
                      </span>

                      <EvalPill score={cand.score} />

                      <button
                        type="button"
                        onClick={() => handlePlayUci(cand.uci)}
                        className="san text-[14.5px] leading-none text-left text-[var(--ink)] hover:text-[var(--on-device)] transition-colors truncate"
                        title={`Play ${cand.san}`}
                      >
                        {cand.san}
                      </button>

                      <div className="num text-[11.5px] text-[var(--ink-2)] truncate min-w-0">
                        {cand.pvSan.slice(1, 9).join(" ")}
                      </div>

                      {canCompare ? (
                        <button
                          type="button"
                          disabled={counterfactualLoading}
                          onClick={() => void runCounterfactual(cand)}
                          className={`w-7 h-7 rounded-[6px] inline-flex items-center justify-center transition-all focus-visible:opacity-100 ${
                            isComparing
                              ? "opacity-100 text-[var(--cloud)] bg-[var(--cloud-bg)]"
                              : "opacity-0 group-hover:opacity-100 text-[var(--ink-2)] hover:text-[var(--cloud)] hover:bg-[var(--surface-3)]"
                          } disabled:opacity-30`}
                          aria-label={`Compare ${cand.san} with best move`}
                          title="Compare"
                        >
                          <ArrowLeftRight className="w-3.5 h-3.5" />
                        </button>
                      ) : (
                        <span />
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </section>

          {/* Counterfactual card */}
          {counterfactual.status !== "idle" && (
            <section
              className="card p-4 fade-up"
              data-counterfactual-state={counterfactual.status}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <ArrowLeftRight className="w-3.5 h-3.5 text-[var(--cloud)] shrink-0" />
                  <h3 className="text-[14px] font-semibold text-[var(--ink)] truncate">
                    {counterfactualReport ? (
                      <>
                        <span className="san">
                          {counterfactualReport.referenceMove.san}
                        </span>
                        <span className="text-[var(--ink-3)] font-normal mx-1.5">
                          vs
                        </span>
                        <span className="san text-[var(--cloud)]">
                          {counterfactualReport.alternativeMove.san}
                        </span>
                      </>
                    ) : (
                      "Compare"
                    )}
                  </h3>
                  {counterfactualReport && (
                    <span className="num text-[11.5px] font-semibold text-[var(--blunder)] whitespace-nowrap">
                      {formatEvalDrop(counterfactualReport)}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={resetCounterfactual}
                  className="icon-btn -mr-1"
                  aria-label="Close comparison"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {counterfactualLoading && !counterfactualReport && (
                <div className="mt-3 flex items-center gap-2 text-[13px] text-[var(--ink-3)]">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--cloud)]" />
                  <span>Checking replies…</span>
                </div>
              )}

              {counterfactual.status === "error" && !counterfactualReport && (
                <InlineRetry
                  message={counterfactual.message}
                  onRetry={() => void runCounterfactual(counterfactual.target)}
                />
              )}

              {counterfactualReport && (
                <>
                  {counterfactualReport.opponentReplies.length > 0 && (
                    <div className="mt-3.5">
                      <div className="label mb-2">
                        Replies to{" "}
                        <span className="san normal-case tracking-normal text-[var(--ink-2)]">
                          {counterfactualReport.alternativeMove.san}
                        </span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                        {counterfactualReport.opponentReplies.map((rep, i) => (
                          <div
                            key={`${rep.uci}-${i}`}
                            className="h-9 flex items-center justify-between gap-2 px-2.5 rounded-[7px] bg-[var(--surface-2)] border border-[var(--hairline)]"
                          >
                            <div className="flex items-baseline gap-2 min-w-0">
                              <span className="san text-[13.5px] text-[var(--ink)]">
                                {rep.san}
                              </span>
                              <span className="num text-[11px] text-[var(--ink-3)] truncate">
                                {rep.pvSan.slice(1, 5).join(" ")}
                              </span>
                            </div>
                            <span className="num text-[11.5px] font-semibold text-[var(--ink)] shrink-0">
                              {formatHumanScore(rep.score)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {counterfactual.status === "ready" ? (
                    <div className="mt-3.5 pt-3.5 border-t border-[var(--hairline)] space-y-2">
                      <CoachBadgeRow
                        answer={counterfactual.coach}
                      />
                      <div className="text-[15px] font-semibold leading-snug text-[var(--ink)] fade-up">
                        {humanizeCoachText(counterfactual.coach.headline)}
                      </div>
                      <p className="text-[13.5px] leading-[1.55] text-[var(--ink-2)] max-w-[62ch] fade-up">
                        {humanizeCoachText(counterfactual.coach.explanation)}
                      </p>
                    </div>
                  ) : counterfactual.status === "error" ? (
                    <div className="mt-3.5 pt-3.5 border-t border-[var(--hairline)]">
                      <InlineRetry
                        className=""
                        message={counterfactual.message}
                        onRetry={() => void runCounterfactual(counterfactual.target)}
                      />
                    </div>
                  ) : (
                    <div className="mt-3.5 pt-3.5 border-t border-[var(--hairline)] flex items-center gap-2 text-[13px] text-[var(--ink-3)]">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--cloud)]" />
                      <span>Writing explanation…</span>
                    </div>
                  )}
                </>
              )}
            </section>
          )}

          {/* Coach card */}
          <section className="card p-4" data-coach-state={coachState.status}>
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-[var(--ink)]">
                Coach
              </h2>
              <div className="flex items-center gap-1.5 min-w-0">
                {coachResponse && (
                  <CoachBadgeRow
                    answer={coachResponse}
                    className="justify-end"
                  />
                )}
                <button
                  type="button"
                  disabled={!analysisResult || coachLoading}
                  onClick={() => setCoachRefreshNonce((n) => n + 1)}
                  className="icon-btn w-7 h-7 -mr-1"
                  aria-label="Regenerate coach explanation"
                  title="Regenerate"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${coachLoading ? "animate-spin" : ""}`}
                  />
                </button>
              </div>
            </div>

            {coachLoading && !coachResponse ? (
              <div className="mt-3.5 space-y-2.5" aria-busy="true">
                <div className="h-5 w-2/3 rounded-[5px] bg-[var(--surface-2)] animate-pulse" />
                {streamingPreview ? (
                  <p className="text-[13px] leading-[19px] text-[var(--ink-3)] whitespace-pre-wrap line-clamp-5 fade-up">
                    {streamingPreview}
                  </p>
                ) : (
                  <>
                    <div className="h-3.5 w-full rounded bg-[var(--surface-2)] animate-pulse" />
                    <div className="h-3.5 w-5/6 rounded bg-[var(--surface-2)] animate-pulse" />
                  </>
                )}
              </div>
            ) : coachResponse ? (
              <div
                className={`mt-3.5 transition-opacity duration-150 ${
                  coachLoading ? "opacity-45" : ""
                }`}
                aria-busy={coachLoading || undefined}
              >
                <div className="flex flex-wrap items-center gap-2 fade-up">
                  <h3 className="text-[17px] font-semibold tracking-[-0.015em] leading-[1.3] text-[var(--ink)]">
                    {humanizeCoachText(
                      bestLine
                        ? stripInlineEval(coachResponse.headline)
                        : coachResponse.headline,
                    )}
                  </h3>
                  {bestLine && <EvalPill score={bestLine.score} />}
                </div>

                <p className="mt-2 text-[13.5px] leading-[1.55] text-[var(--ink-2)] max-w-[62ch] fade-up">
                  {humanizeCoachText(
                    coachResponse.inferenceSource === "deterministic_fallback"
                      ? stripFillerParentheticals(coachResponse.explanation)
                      : coachResponse.explanation,
                  )}
                </p>

                {bestLine && bestLine.pvSan.length > 0 && (
                  <div className="mt-3.5 flex flex-wrap items-center gap-1 fade-up">
                    <span className="label mr-1.5">Plan</span>
                    {bestLine.pvSan.slice(0, 6).map((san, i) => (
                      <span
                        key={`${san}-${i}`}
                        className="inline-flex items-center gap-1"
                      >
                        {i > 0 && (
                          <span
                            aria-hidden="true"
                            className="text-[11px] text-[var(--ink-3)] px-0.5"
                          >
                            →
                          </span>
                        )}
                        <button
                          type="button"
                          onMouseEnter={() => {
                            const a = uciArrow(bestLine.pvUci[i] ?? "", "hint");
                            if (a) setPreviewArrow(a);
                          }}
                          onMouseLeave={() => setPreviewArrow(null)}
                          onFocus={() => {
                            const a = uciArrow(bestLine.pvUci[i] ?? "", "hint");
                            if (a) setPreviewArrow(a);
                          }}
                          onBlur={() => setPreviewArrow(null)}
                          onClick={() => playPvPrefix(bestLine.pvUci, i + 1)}
                          className="san px-1.5 py-0.5 rounded-[5px] text-[13px] text-[var(--ink)] hover:bg-[var(--surface-2)] hover:text-[var(--on-device)] transition-colors"
                          title={`Play through ${san}`}
                        >
                          {san}
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                {showCoachProsePlan && (
                  <p className="mt-2 text-[13px] leading-[1.5] text-[var(--ink-3)] max-w-[62ch] fade-up">
                    {humanizeCoachText(coachResponse.tacticalPlan)}
                  </p>
                )}
              </div>
            ) : coachState.status === "error" ? null : (
              <div className="mt-3 text-[13px] text-[var(--ink-3)]">
                {!hasLegalMoves
                  ? (terminalLabel ?? "Position ended")
                  : "Analyzing position…"}
              </div>
            )}

            {coachState.status === "error" && (
              <InlineRetry
                message={coachState.message}
                onRetry={() => setCoachRefreshNonce((n) => n + 1)}
              />
            )}

            {/* Key reasons disclosure */}
            {verifiedFacts.length > 0 && (
              <div className="mt-3.5 pt-1 border-t border-[var(--hairline)]">
                <button
                  type="button"
                  onClick={() => setFactsExpanded((e) => !e)}
                  aria-expanded={factsExpanded}
                  className="w-full h-8 flex items-center justify-between group"
                >
                  <span className="flex items-center gap-2">
                    <span className="label group-hover:text-[var(--ink-2)] transition-colors">
                      Key reasons
                    </span>
                    <span className="num text-[11px] text-[var(--ink-3)]">
                      {verifiedFacts.length}
                    </span>
                  </span>
                  <ChevronDown
                    className="w-4 h-4 text-[var(--ink-3)] group-hover:text-[var(--ink-2)]"
                    style={{
                      transform: factsExpanded ? "rotate(180deg)" : "none",
                      transition: "transform 160ms ease",
                    }}
                  />
                </button>

                {factsExpanded && (
                  <ul className="pb-1 space-y-1 fade-up">
                    {verifiedFacts.map((fact) => (
                      <li
                        key={fact.id}
                        className="py-1 text-[12.5px] leading-[18px] text-[var(--ink-2)]"
                      >
                        {humanizeCoachText(
                          stripFillerParentheticals(fact.statement),
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </section>

          {/* Expected sequence: 3-step interactive preview bar */}
          {triptychSteps.length > 0 && (
            <section className="card p-4">
              <div className="flex items-center justify-between mb-2.5">
                <h3 className="label">Expected sequence</h3>
                {candidates[0] && (
                  <button
                    type="button"
                    onClick={() => handlePlayUci(candidates[0].uci)}
                    className="h-7 inline-flex items-center gap-1.5 px-2 rounded-[6px] text-[12px] font-medium text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--surface-2)] transition-colors"
                  >
                    <span>Play</span>
                    <span className="san text-[13px] text-[var(--ink)]">
                      {candidates[0].san}
                    </span>
                  </button>
                )}
              </div>

              <div
                className="flex items-center gap-1.5"
                role="group"
                aria-label="Expected sequence"
              >
                {triptychSteps.map((step, idx) => {
                  const active = activePreviewIdx === idx;
                  const roleTitle =
                    idx === 0
                      ? "Your move"
                      : idx === 1
                        ? "Expected reply"
                        : "Follow-up";
                  return (
                    <div
                      key={`${step.role}-${step.uci}`}
                      className="flex items-center gap-1.5 min-w-0 flex-1"
                    >
                      {idx > 0 && (
                        <span
                          aria-hidden="true"
                          className="text-[11px] text-[var(--ink-3)] shrink-0"
                        >
                          →
                        </span>
                      )}
                      <button
                        type="button"
                        onMouseEnter={() => setHoverPreviewStepIdx(idx)}
                        onMouseLeave={() => setHoverPreviewStepIdx(null)}
                        onFocus={() => setHoverPreviewStepIdx(idx)}
                        onBlur={() => setHoverPreviewStepIdx(null)}
                        onClick={() =>
                          setLockedPreviewStepIdx((cur) =>
                            cur === idx ? null : idx,
                          )
                        }
                        aria-pressed={lockedPreviewStepIdx === idx}
                        title={`${roleTitle}: ${step.san}`}
                        className={`w-full h-9 px-2.5 rounded-[7px] border flex items-center justify-center gap-1.5 transition-colors ${
                          active
                            ? "bg-[var(--surface-3)] border-[rgba(242,243,245,0.28)] text-[var(--ink)]"
                            : "bg-[var(--surface-2)] border-[var(--hairline)] text-[var(--ink-2)] hover:text-[var(--ink)] hover:border-[var(--hairline-2)]"
                        }`}
                      >
                        <span className="num text-[11px] text-[var(--ink-3)]">
                          {idx + 1}.
                        </span>
                        <span className="san text-[13.5px] truncate">
                          {step.san}
                        </span>
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      </div>

      <LoadPositionModal
        open={loadModalOpen}
        onClose={() => setLoadModalOpen(false)}
        onLoad={handleLoadBoard}
      />
    </div>
  );
}

/* ─── Presentation helpers ─── */

function InlineRetry({
  message,
  onRetry,
  className = "mt-3",
}: {
  message: string;
  onRetry: () => void;
  className?: string;
}) {
  return (
    <div
      className={`${className} flex items-center justify-between gap-3`}
      role="alert"
    >
      <span className="text-[13px] text-[var(--blunder)]">{message}</span>
      <button
        type="button"
        onClick={onRetry}
        className="h-7 px-2.5 shrink-0 inline-flex items-center gap-1.5 rounded-[6px] text-[12px] font-medium text-[var(--ink-2)] border border-[var(--hairline-2)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)] transition-colors"
      >
        <RefreshCw className="w-3 h-3" />
        Retry
      </button>
    </div>
  );
}

function formatHumanScore(score: EngineScore): string {
  if (score.type === "mate") {
    const count = Math.abs(score.value);
    return count === 0 ? "Checkmate" : `Mate in ${count}`;
  }
  const pawns = score.value / 100;
  if (Math.abs(pawns) < 0.05) return "0.0";
  return `${pawns > 0 ? "+" : "−"}${Math.abs(pawns).toFixed(1)}`;
}

function formatEvalDrop(report: CounterfactualReport): string {
  if (
    report.referenceMove.score.type === "mate" ||
    report.alternativeMove.score.type === "mate" ||
    report.cpLoss >= 5000
  ) {
    return "Checkmate";
  }
  if (report.cpLoss <= 0) return "0.0";
  return `−${(report.cpLoss / 100).toFixed(1)}`;
}

function EvalPill({ score }: { score: EngineScore }) {
  const whiteBetter = score.value >= 0;
  return (
    <HelpTip
      tip={scoreHelp(score)}
      className={`eval-pill no-underline ${whiteBetter ? "eval-pill-w" : "eval-pill-b"}`}
    >
      {formatHumanScore(score)}
    </HelpTip>
  );
}

/** Remove a trailing inline eval like " (+0.99)" or " — Mate in 2" — the eval tag shows it. */
function stripInlineEval(headline: string): string {
  return headline
    .replace(
      /\s*(?:—\s*Mate in \d+|\((?:[+\-−]?\d+(?:\.\d+)?|[+\-−]?M\d+|Mate in \d+|Checkmate|#[+\-−]?\d+)\))\s*$/i,
      "",
    )
    .trim();
}

/** Replace engine-shorthand tokens like `M2` or `120 cp` in prose with plain English. */
function humanizeCoachText(text: string): string {
  return text
    .replace(/\b[-+−]?M0\b/g, "Checkmate")
    .replace(/\b[-+−]?M(\d+)\b/g, "Mate in $1")
    .replace(/([+\-−]?\d+)\s*cp\b/gi, (matched: string, raw: string) => {
      const val = Number(raw.replace("−", "-"));
      if (!Number.isFinite(val)) return raw;
      if (Math.abs(val) >= 5000) return "checkmate";
      return `${(Math.abs(val) / 100).toFixed(1)} pawns`;
    });
}

/**
 * Drop verbose filler parentheticals from engine-fact statements
 * ("(White perspective, slight edge)", "(not forced)") while keeping
 * informative ones such as SAN or evals ("(Nxf7)", "(+0.80)", "(120 cp)").
 */
function stripFillerParentheticals(statement: string): string {
  return statement
    .replace(/\s*\(([^()]*)\)/g, (match, inner: string) => {
      const t = inner.trim();
      const isSingleToken = !/\s/.test(t);
      const isNumeric = /^[+\-−]?(\d|M\d|#)/.test(t);
      return isSingleToken || isNumeric ? match : "";
    })
    .replace(/\s+([.,;:])/g, "$1")
    .trim();
}
