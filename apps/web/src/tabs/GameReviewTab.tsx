import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Chess } from "chess.js";
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Cloud,
  Dumbbell,
  FileText,
  FlipVertical2,
  Loader2,
  Play,
  Square as SquareIcon,
} from "lucide-react";
import {
  SAMPLE_GAMES,
  extractExercisesFromReview,
  isMateUnstoppable,
  parseUciMove,
  reviewGame,
  type GameReviewReport,
  type MoveClassification,
  type ReviewedPly,
} from "@grounded-chess/chess-core";
import type { DeepGameReviewReport } from "@grounded-chess/hybrid-ai";
import { useApp } from "../context/AppContext";
import { ChessBoard, type BoardArrow } from "../components/ChessBoard";
import { CoachBadgeRow } from "../components/CoachBadgeRow";
import { HelpTip } from "../components/HelpTip";
import {
  REVIEW_GLYPH_HELP,
  costHelp,
  gradeHelp,
  reviewAccuracyHelp,
} from "../help/helpText";
import {
  MATE_UNSTOPPABLE_STYLE,
  formatMoveCost,
  mateUnstoppableReason,
} from "../play/playLogic";
import {
  registerFreshTrainingPosition,
  trainingPositionKey,
} from "../training/trainingEvidence";
import { freshReviewDrills } from "../training/reviewDrills";

interface ParsedPly {
  ply: number;
  moveNumber: number;
  color: "w" | "b";
  san: string;
  from: string;
  to: string;
  fenAfter: string;
}

const CLASS_STYLE: Record<
  MoveClassification,
  { label: string; color: string; glyph: string | null }
> = {
  best: { label: "Best", color: "var(--best)", glyph: null },
  good: { label: "Good", color: "var(--ink-3)", glyph: null },
  inaccuracy: { label: "Minor slip", color: "var(--inaccuracy)", glyph: "?!" },
  mistake: { label: "Mistake", color: "var(--mistake)", glyph: "?" },
  blunder: { label: "Big mistake", color: "var(--blunder)", glyph: "??" },
};

function formatPlyDrop(ply: ReviewedPly): string {
  return formatMoveCost({
    fenBefore: ply.fenBefore,
    playedSan: ply.san,
    bestSan: ply.bestSan,
    cpLoss: ply.cpLoss,
    scoreBefore: ply.evalBefore,
    scoreAfter: ply.evalAfter,
  });
}

/** "Mate can't be stopped" replaces the grade when every legal move lost to a forced mate. */
function plyMateUnstoppable(ply: ReviewedPly): boolean {
  return isMateUnstoppable(ply.evalBefore, ply.evalAfter, ply.color, ply.fenBefore);
}

function GlyphChip({ cls }: { cls: MoveClassification }) {
  const style = CLASS_STYLE[cls];
  if (!style.glyph) return null;
  return (
    <span
      className="num inline-flex items-center justify-center h-[18px] min-w-[20px] px-1 rounded-[4px] text-[11px] font-bold leading-none shrink-0"
      style={{
        color: style.color,
        background: `color-mix(in srgb, ${style.color} 15%, transparent)`,
      }}
      title={REVIEW_GLYPH_HELP[cls] ?? style.label}
    >
      {style.glyph}
    </span>
  );
}

/** Map a White-perspective score to [-1, 1] using the same curve as the eval bar. */
function scoreToUnit(score: ReviewedPly["evalAfter"]): number {
  if (score.type === "mate") return score.value >= 0 ? 1 : -1;
  return Math.max(-1, Math.min(1, Math.tanh(score.value / 500)));
}

const GRAPH_W = 1000;
const GRAPH_H = 140;
const GRAPH_PAD = 8;

function EvalGraph({
  plies,
  selectedPly,
  onSeek,
}: {
  plies: ReviewedPly[];
  selectedPly: number;
  onSeek: (ply: number) => void;
}) {
  const total = plies.length;

  const geometry = useMemo(() => {
    if (total === 0) return null;
    const values = [
      scoreToUnit(plies[0].evalBefore),
      ...plies.map((p) => scoreToUnit(p.evalAfter)),
    ];
    const pts = values.map((v, i) => ({
      x: (i / total) * GRAPH_W,
      y: GRAPH_H / 2 - v * (GRAPH_H / 2 - GRAPH_PAD),
    }));
    const line = pts
      .map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(2)} ${p.y.toFixed(2)}`)
      .join(" ");
    const area = `M0 ${GRAPH_H} ${pts
      .map((p) => `L${p.x.toFixed(2)} ${p.y.toFixed(2)}`)
      .join(" ")} L${GRAPH_W} ${GRAPH_H} Z`;
    return { pts, line, area };
  }, [plies, total]);

  if (!geometry) return null;

  const seekFromEvent = (e: ReactPointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    onSeek(Math.round(frac * total));
  };

  const cursor = Math.min(Math.max(selectedPly, 0), total);

  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label="Evaluation graph"
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={cursor}
      className="relative h-[132px] w-full rounded-[7px] border border-[var(--hairline)] overflow-hidden cursor-crosshair touch-none select-none"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        seekFromEvent(e);
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) seekFromEvent(e);
      }}
      onPointerUp={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      }}
    >
      <svg
        className="absolute inset-0 w-full h-full"
        viewBox={`0 0 ${GRAPH_W} ${GRAPH_H}`}
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <rect x="0" y="0" width={GRAPH_W} height={GRAPH_H} fill="#141518" />
        <path d={geometry.area} fill="#EAECEF" fillOpacity={0.88} />
        <line
          x1="0"
          x2={GRAPH_W}
          y1={GRAPH_H / 2}
          y2={GRAPH_H / 2}
          stroke="rgba(128, 128, 128, 0.35)"
          strokeWidth={1}
          vectorEffect="non-scaling-stroke"
        />
        <path
          d={geometry.line}
          fill="none"
          stroke="rgba(155, 161, 166, 0.6)"
          strokeWidth={1.25}
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>

      {/* Current ply */}
      <span
        aria-hidden="true"
        className="absolute top-0 bottom-0 w-[1.5px] bg-[var(--cloud)] pointer-events-none"
        style={{
          left: `${(cursor / total) * 100}%`,
          transform: "translateX(-50%)",
        }}
      />

      {/* Classification dots */}
      {plies.map((p, idx) => {
        const style = CLASS_STYLE[p.classification];
        if (!style.glyph) return null;
        const pt = geometry.pts[idx + 1];
        return (
          <span
            key={p.ply}
            aria-hidden="true"
            className="absolute w-[6px] h-[6px] rounded-full pointer-events-none"
            style={{
              left: `${(pt.x / GRAPH_W) * 100}%`,
              top: `${(pt.y / GRAPH_H) * 100}%`,
              transform: "translate(-50%, -50%)",
              background: style.color,
              boxShadow: "0 0 0 1.5px var(--surface-1)",
            }}
          />
        );
      })}
    </div>
  );
}

/** Explicit Deep Study Plan lifecycle bound to a monotonic requestId. */
type DeepReviewState =
  | { status: "idle" }
  | { status: "loading"; requestId: number; gameId: string }
  | { status: "ready"; gameId: string; report: DeepGameReviewReport }
  | { status: "error"; gameId: string; message: string };

export function GameReviewTab() {
  const {
    engine,
    queue,
    engineReady,
    coach,
    savedGames,
    syncedExercises,
    trainingEvidenceReady,
    saveGameDoc,
    addReviewExercises,
    setActiveTab,
    reviewHandoff,
    clearReviewHandoff,
  } = useApp();

  const [selectedId, setSelectedId] = useState<string>(SAMPLE_GAMES[0].id);
  const [title, setTitle] = useState<string>(SAMPLE_GAMES[0].title);
  const [pgn, setPgn] = useState<string>(SAMPLE_GAMES[0].pgn);
  const [showPgnInput, setShowPgnInput] = useState(false);
  const [pgnDraft, setPgnDraft] = useState("");
  const [pgnError, setPgnError] = useState<string | null>(null);

  const [orientation, setOrientation] = useState<"w" | "b">("w");
  const [selectedPly, setSelectedPly] = useState<number>(0);

  // Review state
  const [reviewing, setReviewing] = useState(false);
  const [progress, setProgress] = useState<{ current: number; total: number }>({
    current: 0,
    total: 0,
  });
  const [report, setReport] = useState<GameReviewReport | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const reviewAbortRef = useRef<AbortController | null>(null);

  // Extracted drills feedback
  const [addedDrillsCount, setAddedDrillsCount] = useState<number | null>(null);
  const [alreadyInTraining, setAlreadyInTraining] = useState(false);
  const [addDrillsError, setAddDrillsError] = useState(false);
  const [savingDrills, setSavingDrills] = useState(false);
  const addingDrillsRef = useRef(false);

  // Deep Study Plan (Cloud Escalation) — AbortController + monotonic requestId
  const [deepState, setDeepState] = useState<DeepReviewState>({
    status: "idle",
  });
  const deepAbortRef = useRef<AbortController | null>(null);
  const deepSeqRef = useRef(0);
  const deepLoading = deepState.status === "loading";
  const deepReview = deepState.status === "ready" ? deepState.report : null;

  // Play vs Agent handoff → auto-load + auto-analyze
  const pendingAutoAnalyzeIdRef = useRef<string | null>(null);
  const [autoAnalyzeTick, setAutoAnalyzeTick] = useState(0);

  /** Cancels any in-flight Deep Study Plan so it can never land on another game. */
  const cancelDeepReview = () => {
    deepSeqRef.current++;
    deepAbortRef.current?.abort();
    deepAbortRef.current = null;
    setDeepState({ status: "idle" });
  };

  // Parse active PGN into replay frames
  const parsedGame = useMemo(() => {
    try {
      const chess = new Chess();
      chess.loadPgn(pgn);
      const verbose = chess.history({ verbose: true });
      const rootFen = verbose[0]?.before ?? chess.fen();
      const plies: ParsedPly[] = verbose.map((m, idx) => ({
        ply: idx + 1,
        moveNumber: Math.floor(idx / 2) + 1,
        color: m.color,
        san: m.san,
        from: m.from,
        to: m.to,
        fenAfter: m.after,
      }));
      return { rootFen, plies, error: null as string | null };
    } catch (err: unknown) {
      return {
        rootFen: new Chess().fen(),
        plies: [] as ParsedPly[],
        error: err instanceof Error ? err.message : "Invalid PGN",
      };
    }
  }, [pgn]);

  // Keyboard ArrowLeft / ArrowRight navigation
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        setSelectedPly((p) => Math.max(0, p - 1));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        setSelectedPly((p) => Math.min(parsedGame.plies.length, p + 1));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [parsedGame.plies.length]);

  useEffect(() => {
    return () => {
      reviewAbortRef.current?.abort();
      deepSeqRef.current++;
      deepAbortRef.current?.abort();
    };
  }, []);

  const selectGame = (nextId: string, nextTitle: string, nextPgn: string) => {
    reviewAbortRef.current?.abort();
    cancelDeepReview();
    pendingAutoAnalyzeIdRef.current = null;
    setReviewing(false);
    setSelectedId(nextId);
    setTitle(nextTitle);
    setPgn(nextPgn);
    setSelectedPly(0);
    setReport(null);
    setAddedDrillsCount(null);
    setAddDrillsError(false);
    setReviewError(null);
  };

  // Accept a finished Play vs Agent game handed off from Tab 1.
  useEffect(() => {
    if (!reviewHandoff) return;
    const game = reviewHandoff;
    clearReviewHandoff();
    setShowPgnInput(false);
    selectGame(game.id, game.title, game.pgn);
    setOrientation(/\[Black "You"\]/.test(game.pgn) ? "b" : "w");
    pendingAutoAnalyzeIdRef.current = game.id;
    setAutoAnalyzeTick((n) => n + 1);
  }, [reviewHandoff]);

  const handleLoadCustomPgn = () => {
    const trimmed = pgnDraft.trim();
    if (!trimmed) {
      setPgnError("Paste valid game moves");
      return;
    }
    try {
      const probe = new Chess();
      probe.loadPgn(trimmed);
      const headers = probe.getHeaders();
      const customTitle =
        headers.White && headers.Black
          ? `${headers.White} vs. ${headers.Black}`
          : "Imported Game";
      setPgnError(null);
      setShowPgnInput(false);
      selectGame(`custom-${Date.now()}`, customTitle, trimmed);
    } catch (err: unknown) {
      setPgnError(err instanceof Error ? err.message : "Could not read game moves");
    }
  };

  const handleAnalyzeGame = async () => {
    if (!engine || !queue || !engineReady) return;
    reviewAbortRef.current?.abort();
    const controller = new AbortController();
    reviewAbortRef.current = controller;

    setReviewing(true);
    setReviewError(null);
    setReport(null);
    cancelDeepReview();
    setAddedDrillsCount(null);
    setAddDrillsError(false);
    setProgress({ current: 0, total: parsedGame.plies.length });

    try {
      const result = await queue.enqueue(
        (signal) =>
          reviewGame(engine, pgn, {
            id: selectedId,
            title,
            budgetMs: 200,
            signal,
            onProgress: (p) => {
              if (!controller.signal.aborted) {
                setProgress({ current: p.current, total: p.total });
              }
            },
          }),
        { priority: 10, signal: controller.signal },
      );

      if (controller.signal.aborted) return;
      setReport(result);
      if (result.criticalMoments.length > 0) {
        setSelectedPly(result.criticalMoments[0].ply);
      } else {
        setSelectedPly(result.totalPlies);
      }

      void saveGameDoc({
        id: result.id,
        title: result.title,
        pgn: result.pgn,
        accuracyWhite: result.accuracyWhite,
        accuracyBlack: result.accuracyBlack,
        criticalCount: result.criticalMoments.length,
      }).catch(() => undefined);
    } catch (err: unknown) {
      if (controller.signal.aborted) return;
      if (err instanceof Error && err.name === "AbortError") return;
      setReviewError(
        err instanceof Error ? err.message : "Game analysis failed",
      );
    } finally {
      if (!controller.signal.aborted) {
        setReviewing(false);
      }
    }
  };

  // Start analysis automatically once a handed-off game is loaded and Stockfish is ready.
  useEffect(() => {
    if (
      pendingAutoAnalyzeIdRef.current !== selectedId ||
      !engine ||
      !queue ||
      !engineReady
    ) {
      return;
    }
    pendingAutoAnalyzeIdRef.current = null;
    void handleAnalyzeGame();
  }, [selectedId, pgn, engine, queue, engineReady, autoAnalyzeTick]);

  const handleCancelReview = () => {
    reviewAbortRef.current?.abort();
    setReviewing(false);
  };

  const handleAddMistakesToTraining = async () => {
    if (!report || !trainingEvidenceReady || addingDrillsRef.current) return;
    addingDrillsRef.current = true;
    setSavingDrills(true);
    setAddedDrillsCount(null);
    setAlreadyInTraining(false);
    setAddDrillsError(false);
    try {
      const extracted = extractExercisesFromReview(report);
      if (extracted.length === 0) {
        setAddedDrillsCount(0);
        return;
      }
      const fresh = freshReviewDrills(extracted, syncedExercises);
      if (fresh.length === 0) {
        setAddedDrillsCount(0);
        setAlreadyInTraining(true);
        return;
      }
      const added = await addReviewExercises(fresh);
      for (const exercise of added) {
        registerFreshTrainingPosition(trainingPositionKey(exercise.fen));
      }
      setAddedDrillsCount(added.length);
      setAlreadyInTraining(added.length === 0);
    } catch {
      setAddDrillsError(true);
    } finally {
      addingDrillsRef.current = false;
      setSavingDrills(false);
    }
  };

  const handleGenerateDeepStudyPlan = async () => {
    if (!report || deepLoading) return;
    deepAbortRef.current?.abort();
    const controller = new AbortController();
    deepAbortRef.current = controller;
    const requestId = ++deepSeqRef.current;
    const gameId = report.id;
    const isCurrent = () =>
      deepSeqRef.current === requestId && !controller.signal.aborted;

    setDeepState({ status: "loading", requestId, gameId });
    try {
      const res = await coach.generateDeepGameReview(report, {
        signal: controller.signal,
      });
      if (!isCurrent()) return;
      setDeepState({ status: "ready", gameId, report: res });
      void saveGameDoc({
        id: report.id,
        title: report.title,
        pgn: report.pgn,
        accuracyWhite: report.accuracyWhite,
        accuracyBlack: report.accuracyBlack,
        criticalCount: report.criticalMoments.length,
        deepReviewSummary: res.executiveSummary,
      }).catch(() => undefined);
    } catch (err: unknown) {
      if (!isCurrent()) return;
      if (err instanceof Error && err.name === "AbortError") return;
      setDeepState({
        status: "error",
        gameId,
        message: "Study plan unavailable",
      });
    }
  };

  const currentPlyObj =
    selectedPly > 0 ? parsedGame.plies[selectedPly - 1] : null;
  const reviewedPlyMap = useMemo(() => {
    const map = new Map<number, ReviewedPly>();
    if (report) {
      for (const p of report.plies) map.set(p.ply, p);
    }
    return map;
  }, [report]);

  const currentReviewedPly =
    selectedPly > 0 ? reviewedPlyMap.get(selectedPly) ?? null : null;

  const currentFen = currentPlyObj
    ? currentPlyObj.fenAfter
    : parsedGame.rootFen;

  const boardArrows = useMemo<BoardArrow[]>(() => {
    if (!currentReviewedPly) return [];
    if (
      currentReviewedPly.classification === "inaccuracy" ||
      currentReviewedPly.classification === "mistake" ||
      currentReviewedPly.classification === "blunder"
    ) {
      try {
        const parsed = parseUciMove(currentReviewedPly.bestUci);
        return [{ from: parsed.from, to: parsed.to, kind: "confirmed" }];
      } catch {
        return [];
      }
    }
    return [];
  }, [currentReviewedPly]);

  // Group plies into full-move rows for crisp chess score sheet
  const moveRows = useMemo(() => {
    const rows: Array<{
      moveNumber: number;
      white?: ParsedPly;
      black?: ParsedPly;
    }> = [];
    for (const p of parsedGame.plies) {
      let row = rows[rows.length - 1];
      if (!row || row.moveNumber !== p.moveNumber) {
        row = { moveNumber: p.moveNumber };
        rows.push(row);
      }
      if (p.color === "w") row.white = p;
      else row.black = p;
    }
    return rows;
  }, [parsedGame.plies]);

  const progressPct =
    progress.total > 0
      ? Math.round((progress.current / progress.total) * 100)
      : 0;

  const criticalPlies = new Set(report?.criticalMoments.map((m) => m.ply) ?? []);
  const totalPlies = parsedGame.plies.length;

  const toolbar = (
    <div className="h-11 flex items-center justify-between gap-2 px-2.5 bg-[var(--surface-1)] border border-[var(--hairline-2)] border-t-[var(--hairline)] rounded-b-[8px]">
      <div className="flex items-center gap-0.5 shrink-0">
        <button
          type="button"
          onClick={() => setSelectedPly(0)}
          disabled={selectedPly === 0}
          className="icon-btn"
          aria-label="First move"
          title="First move"
        >
          <ChevronsLeft className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => setSelectedPly((p) => Math.max(0, p - 1))}
          disabled={selectedPly === 0}
          className="icon-btn"
          aria-label="Previous move"
          title="Previous move"
        >
          <ChevronLeft className="w-4 h-4" />
        </button>
        <span className="num min-w-[52px] px-1 text-center text-[12px] text-[var(--ink-3)]">
          {selectedPly}/{totalPlies}
        </span>
        <button
          type="button"
          onClick={() =>
            setSelectedPly((p) => Math.min(parsedGame.plies.length, p + 1))
          }
          disabled={selectedPly >= totalPlies}
          className="icon-btn"
          aria-label="Next move"
          title="Next move"
        >
          <ChevronRight className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => setSelectedPly(parsedGame.plies.length)}
          disabled={selectedPly >= totalPlies}
          className="icon-btn"
          aria-label="Last move"
          title="Last move"
        >
          <ChevronsRight className="w-4 h-4" />
        </button>
      </div>

      <div className="min-w-0 flex-1 flex items-center justify-center gap-2 overflow-hidden">
        {currentReviewedPly && (
          <>
            <span className="san text-[13.5px] text-[var(--ink)] whitespace-nowrap">
              {currentReviewedPly.moveNumber}
              {currentReviewedPly.color === "w" ? "." : "…"}
              {currentReviewedPly.san}
            </span>
            {plyMateUnstoppable(currentReviewedPly) ? (
              <HelpTip
                tip={mateUnstoppableReason({
                  fenBefore: currentReviewedPly.fenBefore,
                  playedSan: currentReviewedPly.san,
                  bestSan: currentReviewedPly.bestSan,
                  replySan: currentReviewedPly.replySan,
                  cpLoss: currentReviewedPly.cpLoss,
                  scoreBefore: currentReviewedPly.evalBefore,
                  scoreAfter: currentReviewedPly.evalAfter,
                })}
                className="text-[12px] font-medium whitespace-nowrap"
                style={{ color: MATE_UNSTOPPABLE_STYLE.color }}
              >
                {MATE_UNSTOPPABLE_STYLE.label}
              </HelpTip>
            ) : CLASS_STYLE[currentReviewedPly.classification].glyph ? (
              <HelpTip
                tip={
                  REVIEW_GLYPH_HELP[currentReviewedPly.classification] ??
                  gradeHelp(currentReviewedPly.classification)
                }
                className="no-underline"
              >
                <GlyphChip cls={currentReviewedPly.classification} />
              </HelpTip>
            ) : (
              <HelpTip
                tip={gradeHelp(currentReviewedPly.classification)}
                className="text-[12px] font-medium whitespace-nowrap"
                style={{
                  color: CLASS_STYLE[currentReviewedPly.classification].color,
                }}
              >
                {CLASS_STYLE[currentReviewedPly.classification].label}
              </HelpTip>
            )}
            {currentReviewedPly.cpLoss > 0 && (
              <HelpTip
                tip={costHelp(
                  formatPlyDrop(currentReviewedPly),
                  currentReviewedPly.san,
                  currentReviewedPly.bestSan,
                  currentReviewedPly.cpLoss,
                )}
                className="num text-[11px] text-[var(--ink-3)] whitespace-nowrap"
              >
                {formatPlyDrop(currentReviewedPly)}
              </HelpTip>
            )}
            {currentReviewedPly.bestSan !== currentReviewedPly.san && (
              <span className="hidden sm:inline-flex items-center gap-1.5 pl-2 ml-0.5 border-l border-[var(--hairline-2)] text-[12px] text-[var(--ink-3)] whitespace-nowrap">
                Best
                <span className="san text-[13px] text-[var(--best)]">
                  {currentReviewedPly.bestSan}
                </span>
              </span>
            )}
          </>
        )}
      </div>

      <button
        type="button"
        onClick={() => setOrientation((o) => (o === "w" ? "b" : "w"))}
        className="icon-btn shrink-0"
        aria-label="Flip board"
        title="Flip board"
      >
        <FlipVertical2 className="w-4 h-4" />
      </button>
    </div>
  );

  return (
    <div className="max-w-[1440px] mx-auto px-5 sm:px-6 pt-5 pb-10">
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_380px] xl:grid-cols-[minmax(0,1fr)_440px] gap-6 items-start">
        {/* LEFT: sticky replay board */}
        <div className="lg:sticky lg:top-[72px] min-w-0">
          <div
            className="mx-auto"
            style={{ width: "min(100%, calc(100dvh - 150px))" }}
          >
            <ChessBoard
              fen={currentFen}
              orientation={orientation}
              interactive={false}
              lastMove={
                currentPlyObj
                  ? { from: currentPlyObj.from, to: currentPlyObj.to }
                  : null
              }
              arrows={boardArrows}
              evalScore={currentReviewedPly?.evalAfter ?? null}
              showEvalBar={Boolean(report)}
              footer={toolbar}
            />
          </div>
        </div>

        {/* RIGHT: game · accuracy · graph · moves · study plan */}
        <div className="min-w-0 space-y-3.5">
          {/* Game picker + analysis */}
          <section className="card p-4 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0 flex items-baseline gap-2.5">
                <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-[var(--ink)] truncate">
                  {title}
                </h2>
                <span className="num text-[12px] text-[var(--ink-3)] shrink-0">
                  {Math.ceil(totalPlies / 2) === 1
                    ? "1 move"
                    : `${Math.ceil(totalPlies / 2)} moves`}
                </span>
              </div>

              {reviewing ? (
                <button
                  type="button"
                  onClick={handleCancelReview}
                  className="h-8 px-3 shrink-0 inline-flex items-center gap-1.5 rounded-[7px] text-[12.5px] font-medium bg-[var(--blunder-bg)] text-[var(--blunder)] border border-[var(--blunder-line)] hover:brightness-110 transition"
                >
                  <SquareIcon className="w-3 h-3" />
                  <span>Stop</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!engineReady || parsedGame.plies.length === 0}
                  onClick={() => void handleAnalyzeGame()}
                  className="h-8 px-3.5 shrink-0 inline-flex items-center gap-1.5 rounded-[7px] text-[12.5px] font-semibold bg-[#F2F3F5] text-[#111214] hover:bg-white disabled:opacity-40 transition-colors"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>{report ? "Re-analyze" : "Analyze"}</span>
                </button>
              )}
            </div>

            {reviewing && (
              <div className="flex items-center gap-3">
                <div className="flex-1 h-1 rounded-full bg-[var(--surface-3)] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[var(--ink)] transition-all duration-150"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
                <span className="num text-[12px] text-[var(--ink-2)] shrink-0">
                  {progress.current}/{progress.total}
                </span>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-1.5">
              {SAMPLE_GAMES.map((sample) => {
                const active = selectedId === sample.id;
                return (
                  <button
                    key={sample.id}
                    type="button"
                    onClick={() =>
                      selectGame(sample.id, sample.title, sample.pgn)
                    }
                    className={`h-7 px-2.5 rounded-[6px] text-[12px] font-medium border transition-colors ${
                      active
                        ? "bg-[var(--surface-3)] text-[var(--ink)] border-[var(--hairline-2)]"
                        : "bg-transparent text-[var(--ink-2)] border-[var(--hairline)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)]"
                    }`}
                  >
                    {sample.title}
                  </button>
                );
              })}

              <div className="ml-auto flex items-center gap-1">
                {savedGames.length > 0 && (
                  <select
                    aria-label="Saved Games"
                    value={
                      savedGames.some((g) => g.id === selectedId)
                        ? selectedId
                        : ""
                    }
                    onChange={(e) => {
                      const found = savedGames.find(
                        (g) => g.id === e.target.value,
                      );
                      if (found) selectGame(found.id, found.title, found.pgn);
                    }}
                    className="h-8 max-w-[200px] truncate whitespace-nowrap appearance-none pl-2.5 pr-6 rounded-[7px] text-[12px] font-medium bg-[var(--surface-2)] text-[var(--ink-2)] border border-[var(--hairline-2)] focus:outline-none focus:border-[rgba(242,243,245,0.35)]"
                  >
                    <option value="">Saved ({savedGames.length})</option>
                    {savedGames.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.title} ({g.accuracyWhite.toFixed(0)}% /{" "}
                        {g.accuracyBlack.toFixed(0)}%)
                      </option>
                    ))}
                  </select>
                )}

                <button
                  type="button"
                  onClick={() => setShowPgnInput((v) => !v)}
                  className={`icon-btn ${showPgnInput ? "bg-[var(--surface-3)] text-[var(--ink)]" : ""}`}
                  aria-label="Import Game"
                  aria-pressed={showPgnInput}
                  title="Import Game"
                >
                  <FileText className="w-4 h-4" />
                </button>
              </div>
            </div>

            {showPgnInput && (
              <div className="space-y-2.5 pt-3 border-t border-[var(--hairline)] fade-up">
                <textarea
                  value={pgnDraft}
                  onChange={(e) => {
                    setPgnDraft(e.target.value);
                    if (pgnError) setPgnError(null);
                  }}
                  rows={4}
                  placeholder="Paste game moves"
                  className="num w-full rounded-[8px] border border-[var(--hairline-2)] bg-[var(--surface-2)] px-3 py-2 text-[12px] text-[var(--ink)] placeholder:text-[var(--ink-3)] focus:outline-none focus:border-[rgba(242,243,245,0.35)] resize-y"
                />
                {pgnError && (
                  <div className="text-[12px] text-[var(--blunder)]">
                    {pgnError}
                  </div>
                )}
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowPgnInput(false)}
                    className="h-8 px-3 rounded-[7px] text-[12.5px] font-medium text-[var(--ink-2)] border border-[var(--hairline-2)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)] transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleLoadCustomPgn}
                    className="h-8 px-3.5 rounded-[7px] text-[12.5px] font-semibold bg-[#F2F3F5] text-[#111214] hover:bg-white transition-colors"
                  >
                    Import Game
                  </button>
                </div>
              </div>
            )}

            {reviewError && (
              <div className="text-[12px] text-[var(--blunder)]">
                {reviewError}
              </div>
            )}
          </section>

          {/* Accuracy duo */}
          {report && (
            <section className="card p-4 fade-up">
              <div className="grid grid-cols-2">
                {(
                  [
                    {
                      side: "White",
                      value: report.accuracyWhite,
                      disc: "#EAECEF",
                    },
                    {
                      side: "Black",
                      value: report.accuracyBlack,
                      disc: "#18191C",
                    },
                  ] as const
                ).map((s, idx) => (
                  <div
                    key={s.side}
                    className={`flex flex-col gap-2.5 ${
                      idx === 1 ? "pl-4 border-l border-[var(--hairline)]" : ""
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <span
                        aria-hidden="true"
                        className="w-2.5 h-2.5 rounded-full"
                        style={{
                          background: s.disc,
                          boxShadow: "0 0 0 1px var(--hairline-2)",
                        }}
                      />
                      <span className="label">{s.side}</span>
                    </div>
                    <HelpTip
                      tip={reviewAccuracyHelp(s.side, s.value)}
                      className="figure text-[36px] leading-none text-[var(--ink)] self-start"
                    >
                      {s.value.toFixed(1)}
                      <span className="text-[18px] text-[var(--ink-3)] ml-0.5">
                        %
                      </span>
                    </HelpTip>
                  </div>
                ))}
              </div>

              <div className="mt-4 pt-3.5 border-t border-[var(--hairline)] grid grid-cols-5 gap-1">
                {(
                  [
                    "best",
                    "good",
                    "inaccuracy",
                    "mistake",
                    "blunder",
                  ] as MoveClassification[]
                ).map((cls) => (
                  <div key={cls} className="flex flex-col items-center gap-1">
                    <span
                      className="num text-[14px] font-semibold leading-none"
                      style={{
                        color:
                          report.counts[cls] > 0
                            ? CLASS_STYLE[cls].color
                            : "var(--ink-3)",
                      }}
                    >
                      {report.counts[cls]}
                    </span>
                    <HelpTip
                      tip={gradeHelp(cls)}
                      className="text-[11px] text-[var(--ink-3)] whitespace-nowrap"
                    >
                      {CLASS_STYLE[cls].label}
                    </HelpTip>
                  </div>
                ))}
              </div>

              <div className="mt-3.5 pt-3.5 border-t border-[var(--hairline)] flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={!trainingEvidenceReady || savingDrills}
                  onClick={() => void handleAddMistakesToTraining()}
                  className="h-8 px-3 inline-flex items-center gap-1.5 rounded-[7px] text-[12.5px] font-medium bg-[var(--surface-2)] text-[var(--ink)] border border-[var(--hairline-2)] hover:bg-[var(--surface-3)] disabled:opacity-40 transition-colors"
                >
                  <Dumbbell className="w-3.5 h-3.5 text-[var(--ink-2)]" />
                  <span>{trainingEvidenceReady ? "Add to Training" : "Waiting for drill sync"}</span>
                </button>

                <button
                  type="button"
                  disabled={deepLoading}
                  onClick={() => void handleGenerateDeepStudyPlan()}
                  className="h-8 px-3 inline-flex items-center gap-1.5 rounded-[7px] text-[12.5px] font-medium bg-[var(--cloud-bg)] text-[var(--cloud)] border border-[var(--cloud-line)] hover:brightness-110 disabled:opacity-60 transition"
                >
                  {deepLoading ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Cloud className="w-3.5 h-3.5" />
                  )}
                  <span>Deep Study Plan</span>
                </button>

                {deepState.status === "error" && (
                  <span
                    role="alert"
                    className="text-[12px] text-[var(--blunder)]"
                  >
                    {deepState.message}
                  </span>
                )}

                {addDrillsError && <span role="alert">Couldn’t save drills. Reconnect and try again.</span>}
                {addedDrillsCount !== null && (
                  <button
                    type="button"
                    onClick={() => setActiveTab("training")}
                    className="pill tone-device fade-up"
                  >
                    <CheckCircle2 className="w-3 h-3" />
                    <span>
                      {addedDrillsCount > 0
                        ? `${addedDrillsCount} saved · Open Training`
                        : alreadyInTraining
                          ? "Already in Training"
                          : "No mistakes to add"}
                    </span>
                  </button>
                )}
              </div>
            </section>
          )}

          {/* Eval graph + key moments */}
          {report && report.plies.length > 0 && (
            <section className="card p-4 space-y-3 fade-up">
              <div className="label">Evaluation</div>
              <EvalGraph
                plies={report.plies}
                selectedPly={selectedPly}
                onSeek={setSelectedPly}
              />

              {report.criticalMoments.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  <span className="label mr-1">Key moments</span>
                  {report.criticalMoments.map((m) => {
                    const active = selectedPly === m.ply;
                    const color = CLASS_STYLE[m.classification].color;
                    return (
                      <button
                        key={m.ply}
                        type="button"
                        onClick={() => setSelectedPly(m.ply)}
                        className={`h-7 px-2 inline-flex items-center gap-1.5 rounded-[6px] border transition-colors ${
                          active
                            ? "bg-[var(--surface-3)] border-[var(--hairline-2)]"
                            : "bg-[var(--surface-2)] border-[var(--hairline)] hover:bg-[var(--surface-3)]"
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className="w-1.5 h-1.5 rounded-full shrink-0"
                          style={{ background: color }}
                        />
                        <span className="san text-[12.5px] text-[var(--ink)]">
                          {m.moveNumber}
                          {m.color === "w" ? "." : "…"}
                          {m.san}
                        </span>
                        <span className="num text-[11px] text-[var(--ink-3)]">
                          {formatPlyDrop(m)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* Move list */}
          <section className="card overflow-hidden">
            <div className="h-10 px-4 flex items-center border-b border-[var(--hairline)]">
              <h3 className="label">Moves</h3>
            </div>
            <div className="max-h-[420px] overflow-y-auto p-1.5 space-y-px">
              {moveRows.map((row) => (
                <div
                  key={row.moveNumber}
                  className="grid grid-cols-[36px_1fr_1fr] items-center gap-1"
                >
                  <div className="num text-[12px] text-[var(--ink-3)] pl-2">
                    {row.moveNumber}
                  </div>

                  {[row.white, row.black].map((plyObj, sideIdx) => {
                    if (!plyObj) {
                      return <div key={sideIdx} className="h-8" />;
                    }
                    const rev = reviewedPlyMap.get(plyObj.ply);
                    const active = selectedPly === plyObj.ply;
                    const isKey = criticalPlies.has(plyObj.ply);
                    return (
                      <button
                        key={plyObj.ply}
                        type="button"
                        onClick={() => setSelectedPly(plyObj.ply)}
                        aria-current={active ? "step" : undefined}
                        className={`h-8 px-2.5 rounded-[6px] border flex items-center justify-between gap-2 text-left transition-colors ${
                          active
                            ? "bg-[var(--surface-3)] border-[var(--hairline-2)]"
                            : "border-transparent hover:bg-[var(--surface-2)]"
                        }`}
                      >
                        <span
                          className={`san text-[13.5px] truncate flex items-center gap-1.5 ${
                            active ? "text-[var(--ink)]" : "text-[var(--ink-2)]"
                          }`}
                        >
                          {isKey && rev && (
                            <span
                              aria-hidden="true"
                              className="w-1.5 h-1.5 rounded-full shrink-0"
                              style={{
                                background:
                                  CLASS_STYLE[rev.classification].color,
                              }}
                            />
                          )}
                          {plyObj.san}
                        </span>
                        {rev && (
                          <span className="inline-flex items-center gap-1.5 shrink-0">
                            {rev.cpLoss > 0 &&
                              CLASS_STYLE[rev.classification].glyph && (
                                <span className="num text-[10.5px] text-[var(--ink-3)]">
                                  {formatPlyDrop(rev)}
                                </span>
                              )}
                            <GlyphChip cls={rev.classification} />
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          </section>

          {/* Deep Study Plan */}
          {deepReview && (
            <section className="card p-4 space-y-3.5 fade-up">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[14px] font-semibold tracking-[-0.01em] text-[var(--ink)]">
                  Deep Study Plan
                </h3>
                <CoachBadgeRow
                  answer={deepReview}
                />
              </div>

              <p className="text-[13.5px] leading-[1.55] text-[var(--ink-2)] max-w-[62ch]">
                {deepReview.executiveSummary}
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {(
                  [
                    {
                      key: "weakness",
                      label: "Top Weakness",
                      color: "var(--blunder)",
                      text: deepReview.topWeakness,
                    },
                    {
                      key: "strength",
                      label: "Strength",
                      color: "var(--best)",
                      text: deepReview.strength,
                    },
                  ] as const
                ).map((item) => (
                  <div
                    key={item.key}
                    className="p-3 rounded-[8px] bg-[var(--surface-2)] border border-[var(--hairline)] space-y-1.5"
                  >
                    <div className="label" style={{ color: item.color }}>
                      {item.label}
                    </div>
                    <div className="text-[13px] leading-snug text-[var(--ink)]">
                      {item.text}
                    </div>
                  </div>
                ))}
              </div>

              <div className="space-y-2">
                <div className="label">Study Plan</div>
                <ol className="space-y-1.5">
                  {deepReview.studyPlan.map((item, idx) => (
                    <li
                      key={idx}
                      className="flex items-start gap-2.5 text-[13px] leading-snug text-[var(--ink-2)]"
                    >
                      <span className="num text-[12px] text-[var(--ink-3)] pt-px">
                        {idx + 1}.
                      </span>
                      <span>{item}</span>
                    </li>
                  ))}
                </ol>
              </div>

              <div className="pt-3 border-t border-[var(--hairline)] flex items-center justify-between gap-3">
                <span className="label shrink-0">Drill Focus</span>
                <span className="text-[13px] font-medium text-[var(--ink)] text-right">
                  {deepReview.drillFocus}
                </span>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
