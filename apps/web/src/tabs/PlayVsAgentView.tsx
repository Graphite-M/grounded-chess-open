import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Chess, DEFAULT_POSITION } from "chess.js";
import {
  BookOpen,
  Crosshair,
  Cpu,
  Flag,
  FlipVertical2,
  Loader2,
  MessageSquareText,
  Plus,
  RotateCcw,
  Undo2,
} from "lucide-react";
import {
  classifyMove,
  extractGroundedFacts,
  formatScore,
  selectTwinBookMove,
  type AnalysisResult,
  type EngineScore,
  type GroundedFact,
  type OpponentTwinProfile,
  type PlayVsAgentState,
  type TwinMoveDecision,
} from "@grounded-chess/chess-core";
import {
  buildDeterministicInGameFeedbackFallback,
  calmCoachAnswer,
  type CoachResponse,
  type ExplainInGameFeedbackInput,
} from "@grounded-chess/hybrid-ai";
import {
  useApp,
  type PlayGameOverInfo,
  type PlaySessionSnapshot,
  type PlayedMove,
} from "../context/AppContext";
import { ChessBoard, type BoardArrow } from "../components/ChessBoard";
import { ChessPiece, MONOCHROME_PALETTE } from "../components/ChessPiece";
import { OpponentPickerModal } from "../components/OpponentPickerModal";
import {
  LiveCoachFeedback,
  type EngineFactsDraft,
  type MoveFeedbackState,
  type MoveGrade,
} from "../components/LiveCoachFeedback";
import { OpponentProfileCard } from "../components/OpponentProfileCard";
import { HelpTip } from "../components/HelpTip";
import { decisionHelp, twinTraitHelp } from "../help/helpText";
import { isMiddlegame } from "../policy/encoding.mjs";
import { useOpponentImport } from "../play/useOpponentImport";
import {
  R9_THINK_TIME_MS,
  selectR9MoveForDifficulty,
  type R9Difficulty,
} from "../play/r9-difficulty";
import { R9Opponent, type R9ProfileMode } from "../r9/opponent";
import {
  CLASSIFICATION_STYLE,
  gradeStyle,
  buildPlayPgn,
  decisionLabel,
  detectGameOver,
  isSlip,
  matchTitle,
  outcomeHeadline,
  replayMoves,
  resignationOutcome,
  takeBackCount,
  twinDisplayName,
  twinKindLabel,
  twinRatingLabel,
  twinTraitLabel,
  twinShortName,
} from "../play/playLogic";

type PlayState = PlayVsAgentState<CoachResponse>;
type PostMoveCoach = Extract<
  PlayState,
  { status: "awaiting_human_move" }
>["postMoveCoach"];
type StockfishCheck =
  | { fen: string; status: "checking" }
  | { fen: string; status: "unavailable" }
  | { fen: string; status: "ready"; score: EngineScore; depth: number };
interface DemoReturnSnapshot {
  session: PlaySessionSnapshot;
  twin: OpponentTwinProfile;
  feedback: MoveFeedbackState;
  stockfishCheck: StockfishCheck | null;
  agentFault: { turnId: number; message: string } | null;
  retryArrow: BoardArrow | null;
  flipped: boolean;
  restoredGameOver: PlayGameOverInfo | null;
}

const LIVE_COACH_KEY = "grounded-chess:live-coach";
const AGENT_MIN_THINK_MS = 320;
const PRE_MOVE_MOVETIME_MS = 450;
const POST_MOVE_MOVETIME_MS = 350;
const R9_DEMO_FEN = "8/8/2Q5/8/3K4/8/5k2/8 w - - 0 1";

function defaultR9Difficulty(twin: OpponentTwinProfile): R9Difficulty {
  if (twin.id === "preset-beginner") return "beginner";
  if (twin.id === "preset-casual") return "casual";
  if (twin.id === "preset-club") return "club";
  return "strong";
}

function legalMoveForUci(board: Chess, uci: string) {
  return board.moves({ verbose: true }).find((move) => move.lan === uci);
}

function isAbortError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === "AbortError" || /cancel|abort/i.test(err.message))
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function postMoveCoachFrom(
  feedback: MoveFeedbackState,
  turnId: number,
): PostMoveCoach {
  if (feedback.status !== "graded" || feedback.grade.turnId !== turnId) {
    return { status: "idle" };
  }
  switch (feedback.coach.status) {
    case "loading":
    case "drafting":
      return { status: "streaming", preview: "" };
    case "ready":
      return {
        status: "ready",
        response: feedback.coach.response,
        cpLoss: feedback.grade.cpLoss,
        classification: feedback.grade.classification,
      };
    case "error":
      return { status: "error", message: feedback.coach.message };
    default:
      return { status: "idle" };
  }
}

function feedbackForRestoredTurn(
  feedback: MoveFeedbackState,
  turnId: number,
): { feedback: MoveFeedbackState; retryCoach: boolean } {
  if (feedback.status === "evaluating" || feedback.status === "error") {
    return { feedback: { ...feedback, turnId }, retryCoach: false };
  }
  if (feedback.status !== "graded") {
    return { feedback, retryCoach: false };
  }
  const retryCoach =
    feedback.coach.status === "loading" || feedback.coach.status === "drafting";
  return {
    feedback: {
      status: "graded",
      grade: { ...feedback.grade, turnId },
      coach: retryCoach ? { status: "idle" } : feedback.coach,
    },
    retryCoach,
  };
}

/** The engine's explanation of the move, from the checked facts only; null when it cannot be built. */
function engineFactsDraft(input: ExplainInGameFeedbackInput): EngineFactsDraft | null {
  try {
    const { headline, explanation } = calmCoachAnswer(
      buildDeterministicInGameFeedbackFallback(input),
    );
    return { headline, explanation };
  } catch {
    return null;
  }
}

function readLiveCoachPref(): boolean {
  try {
    return localStorage.getItem(LIVE_COACH_KEY) !== "off";
  } catch {
    return true;
  }
}

export function PlayVsAgentView({ modeToggle }: { modeToggle: ReactNode }) {
  const {
    engine,
    queue,
    engineError,
    coach,
    activeOpponent: twin,
    setActiveOpponent,
    savedOpponentTwins,
    saveOpponentTwin,
    playSession,
    setPlaySession,
    handoffGameToReview,
  } = useApp();

  // Restore the in-progress match when returning from another tab.
  const restoredRef = useRef<PlaySessionSnapshot | null | undefined>(undefined);
  if (restoredRef.current === undefined) {
    restoredRef.current =
      playSession && playSession.twinId === twin.id ? playSession : null;
  }
  const restored = restoredRef.current;
  const restoredGameOverRef = useRef<PlayGameOverInfo | null>(
    restored?.gameOver ?? null,
  );

  const [playerColor, setPlayerColor] = useState<"w" | "b">(
    restored?.playerColor ?? "w",
  );
  const [moves, setMoves] = useState<PlayedMove[]>(restored?.moves ?? []);
  const [startFen, setStartFen] = useState(restored?.startFen ?? DEFAULT_POSITION);
  const [demoMode, setDemoMode] = useState(restored?.demoMode ?? false);
  const [r9Profile, setR9Profile] = useState<"A" | "B">(
    restored?.r9Profile ?? "A",
  );
  const [r9Difficulty, setR9Difficulty] = useState<R9Difficulty>(
    restored?.r9Difficulty ?? defaultR9Difficulty(twin),
  );
  const [startedAt, setStartedAt] = useState<number>(
    () => restored?.startedAt ?? Date.now(),
  );
  const [playState, setPlayState] = useState<PlayState>(() => ({
    status: "setup",
    selectedTwin: twin,
    playerColor: restored?.playerColor ?? "w",
  }));
  const [feedback, setFeedback] = useState<MoveFeedbackState>({
    status: "idle",
  });
  const [stockfishCheck, setStockfishCheck] =
    useState<StockfishCheck | null>(null);
  const [agentFault, setAgentFault] = useState<{
    turnId: number;
    message: string;
  } | null>(null);
  const [retryArrow, setRetryArrow] = useState<BoardArrow | null>(null);
  const [flipped, setFlipped] = useState(false);
  const [liveCoach, setLiveCoach] = useState<boolean>(readLiveCoachPref);
  const [pickerOpen, setPickerOpen] = useState(false);

  // Monotonic turn token + AbortControllers: every cancel / undo / reset / switch
  // bumps the token and aborts, so stale async completions never mutate state.
  const turnSeqRef = useRef(0);
  const agentAbortRef = useRef<AbortController | null>(null);
  const evalAbortRef = useRef<AbortController | null>(null);
  const coachAbortRef = useRef<AbortController | null>(null);
  const precomputeAbortRef = useRef<AbortController | null>(null);
  const preCacheRef = useRef(new Map<string, Promise<AnalysisResult>>());
  const r9OpponentRef = useRef<R9Opponent | null>(null);
  const demoReturnRef = useRef<DemoReturnSnapshot | null>(null);
  const skipTwinRestartRef = useRef<string | null>(null);
  const coachCardRef = useRef<HTMLElement | null>(null);
  const coachHeadingRef = useRef<HTMLHeadingElement | null>(null);

  const movesRef = useRef<PlayedMove[]>(moves);
  const startFenRef = useRef(startFen);
  startFenRef.current = startFen;
  const demoModeRef = useRef(demoMode);
  demoModeRef.current = demoMode;
  const r9ProfileRef = useRef(r9Profile);
  r9ProfileRef.current = r9Profile;
  const r9DifficultyRef = useRef(r9Difficulty);
  r9DifficultyRef.current = r9Difficulty;
  const playerColorRef = useRef(playerColor);
  playerColorRef.current = playerColor;
  const twinRef = useRef(twin);
  twinRef.current = twin;
  const startedAtRef = useRef(startedAt);
  startedAtRef.current = startedAt;
  const liveCoachRef = useRef(liveCoach);
  liveCoachRef.current = liveCoach;
  const feedbackRef = useRef(feedback);
  feedbackRef.current = feedback;

  const snapshotRef = useRef<PlaySessionSnapshot | null>(null);
  snapshotRef.current = {
    twinId: twin.id,
    playerColor,
    startedAt,
    moves,
    startFen,
    demoMode,
    r9Profile,
    r9Difficulty,
    gameOver:
      playState.status === "game_over"
        ? {
            result: playState.result,
            reason: playState.reason,
            winner: playState.winner,
          }
        : null,
  };

  const commitMoves = useCallback(
    (updater: (prev: PlayedMove[]) => PlayedMove[]) => {
      movesRef.current = updater(movesRef.current);
      setMoves(movesRef.current);
    },
    [],
  );

  const abortAll = useCallback(() => {
    agentAbortRef.current?.abort();
    evalAbortRef.current?.abort();
    coachAbortRef.current?.abort();
    precomputeAbortRef.current?.abort();
    agentAbortRef.current = null;
    evalAbortRef.current = null;
    coachAbortRef.current = null;
    precomputeAbortRef.current = null;
    preCacheRef.current.clear();
  }, []);

  const analyzeFen = useCallback(
    (
      fen: string,
      opts: {
        movetimeMs: number;
        multiPv: number;
        priority: number;
        signal: AbortSignal;
      },
    ): Promise<AnalysisResult> => {
      if (!engine || !queue || engineError || engine.failed) {
        return Promise.reject(new Error("Stockfish analysis unavailable"));
      }
      return queue.enqueue(
        (signal) =>
          engine.analyze({
            fen,
            movetimeMs: opts.movetimeMs,
            multiPv: opts.multiPv,
            signal,
          }),
        { priority: opts.priority, signal: opts.signal },
      );
    },
    [engine, queue, engineError],
  );

  const getPreMoveAnalysis = useCallback(
    async (fen: string, signal: AbortSignal): Promise<AnalysisResult> => {
      const cached = preCacheRef.current.get(fen);
      if (cached) {
        try {
          return await cached;
        } catch {
          // Pre-computation was cancelled — run a fresh search below.
        }
      }
      return analyzeFen(fen, {
        movetimeMs: PRE_MOVE_MOVETIME_MS,
        multiPv: 2,
        priority: 105,
        signal,
      });
    },
    [analyzeFen],
  );

  const finishGame = useCallback(
    (info: PlayGameOverInfo, finalMoves: PlayedMove[]) => {
      agentAbortRef.current?.abort();
      agentAbortRef.current = null;
      setAgentFault(null);
      const board = replayMoves(finalMoves, startFenRef.current);
      setPlayState({
        status: "game_over",
        fen: board.fen(),
        result: info.result,
        reason: info.reason,
        winner: info.winner,
        reviewHandOffPgn: buildPlayPgn({
          moves: finalMoves,
          playerColor: playerColorRef.current,
          twin: twinRef.current,
          result: info.result,
          startedAt: startedAtRef.current,
          startFen: startFenRef.current,
        }),
      });
    },
    [],
  );

  const enterAwaiting = useCallback(
    (turnId: number, fen: string, decision: TwinMoveDecision | null) => {
      setPlayState({
        status: "awaiting_human_move",
        turnId,
        fen,
        playerColor: playerColorRef.current,
        lastTwinDecision: decision,
        postMoveCoach: postMoveCoachFrom(feedbackRef.current, turnId),
      });
    },
    [],
  );

  const runAgentTurn = useCallback(
    async (turnId: number) => {
      agentAbortRef.current?.abort();
      const controller = new AbortController();
      agentAbortRef.current = controller;
      const isCurrent = () =>
        turnSeqRef.current === turnId && !controller.signal.aborted;

      const base = movesRef.current;
      const originFen = startFenRef.current;
      const board = replayMoves(base, originFen);
      const fen = board.fen();
      setAgentFault(null);
      setPlayState({
        status: "agent_thinking",
        turnId,
        fen,
        phase: "checking_opening_book",
        provisionalCandidates: [],
      });

      const minThink = sleep(AGENT_MIN_THINK_MS);
      try {
        const activeTwin = twinRef.current;
        const demo = demoModeRef.current;
        let decision = demo
          ? null
          : selectTwinBookMove(activeTwin, fen, base.length + 1);

        if (!decision) {
          setPlayState((s) =>
            s.status === "agent_thinking" && s.turnId === turnId
              ? { ...s, phase: "running_r9_search" }
              : s,
          );
          const r9 =
            r9OpponentRef.current ??
            (r9OpponentRef.current = new R9Opponent());
          const mode: R9ProfileMode = demo
            ? r9ProfileRef.current
            : activeTwin.r9Style
              ? "Personal"
              : "General";
          const difficulty = r9DifficultyRef.current;
          const profile = activeTwin.movePolicy;
          const policy = !demo && (profile?.version === 1 || profile?.version === 2) && isMiddlegame(fen)
            ? { fen, vector: profile.vector, rating: activeTwin.style.targetElo, traits: profile.version === 2 ? profile.traits : undefined }
            : undefined;
          const result = await r9.search({
            ...(originFen === DEFAULT_POSITION ? {} : { fen: originFen }),
            moves: base.map((move) => move.uci),
            mode,
            ...(mode === "Personal" && activeTwin.r9Style
              ? { weights: activeTwin.r9Style.weights }
              : {}),
            policy,
            timeMs: R9_THINK_TIME_MS,
            signal: controller.signal,
          });
          if (!isCurrent()) return;

          const uci = result.proof?.selected ?? (policy
            ? result.policy?.uci ?? result.uci
            : selectR9MoveForDifficulty({
                fen,
                candidates: result.completedCandidates,
                bestmove: result.uci,
                difficulty,
              }));
          const selectedMove = legalMoveForUci(board, uci);
          if (!selectedMove) {
            throw new Error("R9 returned a move that is not legal in this position.");
          }
          decision = {
            uci,
            san: selectedMove.san,
            from: selectedMove.from,
            to: selectedMove.to,
            ...(selectedMove.promotion ? { promotion: selectedMove.promotion } : {}),
            source: "r9",
            r9Difficulty: difficulty,
            r9Profile: mode,
            ...(result.policy ? {policyCandidates: result.policy.candidates, styleExamples: result.policy.styleExamples} : {}),
            ...(result.proof
              ? {
                  r9Proof: {
                    winningSide: result.proof.strong,
                    plies: result.proof.plies,
                    terminal: result.proof.terminal,
                  },
                }
              : {}),
            rationale: result.proof
              ? `R9 selected from ${result.proof.choices.length} exact endgame candidates.`
              : "Selected by R9.",
            probabilities: [{ uci, san: selectedMove.san, probability: 1 }],
          };
        }
        await minThink;
        if (!isCurrent()) return;

        const applied = board.move({
          from: decision.from,
          to: decision.to,
          promotion: decision.promotion,
        });
        const played: PlayedMove = {
          uci: decision.uci,
          san: applied.san,
          from: applied.from,
          to: applied.to,
          ...(applied.promotion ? { promotion: applied.promotion } : {}),
          color: applied.color,
          by: "agent",
          decision,
        };
        commitMoves((prev) => [...prev, played]);
        const over = detectGameOver(board, playerColorRef.current);
        if (over) {
          finishGame(over, movesRef.current);
          return;
        }
        enterAwaiting(turnId, board.fen(), decision);
      } catch (err: unknown) {
        if (!isCurrent() || isAbortError(err)) return;
        setAgentFault({
          turnId,
          message: err instanceof Error ? err.message : "Agent could not move",
        });
      }
    },
    [commitMoves, finishGame, enterAwaiting],
  );

  const requestCoach = useCallback(
    (grade: MoveGrade) => {
      coachAbortRef.current?.abort();
      const controller = new AbortController();
      coachAbortRef.current = controller;
      const isCurrent = () =>
        turnSeqRef.current === grade.turnId && !controller.signal.aborted;
      const sameTurn = (f: MoveFeedbackState) =>
        f.status === "graded" && f.grade.turnId === grade.turnId;

      setFeedback((f) =>
        sameTurn(f) && f.status === "graded"
          ? { ...f, coach: { status: "loading" } }
          : f,
      );

      const t = twinRef.current;
      const input: ExplainInGameFeedbackInput = {
        fenBefore: grade.fenBefore,
        playedSan: grade.playedSan,
        bestSan: grade.bestSan,
        pawnLoss: grade.cpLoss / 100,
        classification: grade.classification,
        twinName: twinShortName(t),
        twinStyleLabel: t.style.styleLabel,
        facts: grade.facts,
        replySan: grade.replySan,
        scoreBefore: grade.scoreBefore,
        scoreAfter: grade.scoreAfter,
        bestLineSan: grade.bestLineSan,
        replyLineSan: grade.replyLineSan,
        signal: controller.signal,
      };

      // The fact-built engine cue appears at once and names which model is
      // selecting the lesson. A valid selection changes the cue; otherwise the
      // deterministic lesson stays with its fallback label.
      const draft = engineFactsDraft(input);
      coach
        .expectedAnswerer("in_game_feedback")
        .catch(() => null)
        .then((writer) => {
          if (writer === null || draft === null || !isCurrent()) return;
          setFeedback((f) =>
            sameTurn(f) && f.status === "graded" && f.coach.status === "loading"
              ? {
                  ...f,
                  coach: {
                    status: "drafting",
                    writer,
                    draft,
                  },
                }
              : f,
          );
        });
      coach
        .explainInGameFeedback(input)
        .then((response) => {
          if (!isCurrent()) return;
          setFeedback((f) =>
            sameTurn(f) && f.status === "graded"
              ? { ...f, coach: { status: "ready", response } }
              : f,
          );
        })
        .catch((err: unknown) => {
          if (!isCurrent() || isAbortError(err)) return;
          setFeedback((f) =>
            sameTurn(f) && f.status === "graded"
              ? {
                  ...f,
                  coach: {
                    status: "error",
                    message: "Coach unavailable",
                  },
                }
              : f,
          );
        });
    },
    [coach],
  );

  const gradeHumanMove = useCallback(
    async (input: {
      turnId: number;
      fenBefore: string;
      fenAfter: string;
      played: PlayedMove;
      ply: number;
      afterCheckmate: boolean;
      afterDraw: boolean;
    }) => {
      evalAbortRef.current?.abort();
      const controller = new AbortController();
      evalAbortRef.current = controller;
      const isCurrent = () =>
        turnSeqRef.current === input.turnId && !controller.signal.aborted;

      setFeedback({
        status: "evaluating",
        turnId: input.turnId,
        playedSan: input.played.san,
      });

      try {
        const pre = await getPreMoveAnalysis(input.fenBefore, controller.signal);
        if (!isCurrent()) return;
        const best = pre.bestMove;
        const sameMove = best.uci === input.played.uci || input.afterCheckmate;

        let afterScore: EngineScore = best.score;
        // The engine's best answer to the move actually played (the best line's
        // second move when the player found the best move).
        let replySan: string | undefined = sameMove ? best.pvSan[1] : undefined;
        let replyLineSan: string[] = sameMove ? best.pvSan.slice(1) : [];
        if (!sameMove) {
          if (input.afterDraw) {
            afterScore = { type: "cp", value: 0 };
          } else {
            const post = await analyzeFen(input.fenAfter, {
              movetimeMs: POST_MOVE_MOVETIME_MS,
              multiPv: 1,
              priority: 105,
              signal: controller.signal,
            });
            if (!isCurrent()) return;
            afterScore = post.bestMove.score;
            replySan = post.bestMove.san || undefined;
            replyLineSan = [...post.bestMove.pvSan];
          }
        }

        const graded = classifyMove(
          best.score,
          afterScore,
          input.played.color,
          sameMove,
          input.fenBefore,
        );

        let facts: GroundedFact[] = [];
        try {
          facts = extractGroundedFacts(input.fenBefore, pre, pre.candidates);
        } catch {
          facts = [];
        }

        const grade: MoveGrade = {
          turnId: input.turnId,
          ply: input.ply,
          playedSan: input.played.san,
          playedUci: input.played.uci,
          bestSan: best.san,
          bestUci: best.uci,
          bestFrom: best.from,
          bestTo: best.to,
          classification: graded.classification,
          cpLoss: graded.cpLoss,
          fenBefore: input.fenBefore,
          facts,
          replySan,
          scoreBefore: best.score,
          scoreAfter: afterScore,
          mateUnstoppable: graded.mateUnstoppable,
          bestLineSan: [...best.pvSan],
          replyLineSan,
        };

        commitMoves((prev) =>
          prev.map((m, i) =>
            i === input.ply - 1 && m.uci === input.played.uci
              ? {
                  ...m,
                  classification: graded.classification,
                  cpLoss: graded.cpLoss,
                  mateUnstoppable: graded.mateUnstoppable,
                }
              : m,
          ),
        );
        setFeedback({ status: "graded", grade, coach: { status: "idle" } });

        if (liveCoachRef.current && isSlip(graded.classification) && !graded.mateUnstoppable) {
          requestCoach(grade);
        }
      } catch (err: unknown) {
        if (!isCurrent() || isAbortError(err)) return;
        setFeedback({
          status: "error",
          turnId: input.turnId,
          message:
            !engine || !queue || Boolean(engineError) || Boolean(engine?.failed)
              ? "Stockfish analysis unavailable"
              : "Couldn't check this move",
        });
      }
    },
    [engine, queue, engineError, getPreMoveAnalysis, analyzeFen, commitMoves, requestCoach],
  );

  /** Derives the right state from the current move list and resumes play. */
  const resume = useCallback((resumeTurnId?: number) => {
    const turnId = resumeTurnId ?? ++turnSeqRef.current;
    const base = movesRef.current;
    const pc = playerColorRef.current;

    // Kept until New Game / Take back so StrictMode re-mounts stay consistent.
    const restoredOver = restoredGameOverRef.current;
    if (restoredOver) {
      finishGame(restoredOver, base);
      return;
    }

    const board = replayMoves(base, startFenRef.current);
    const over = detectGameOver(board, pc);
    if (over) {
      finishGame(over, base);
      return;
    }
    if (board.turn() === pc) {
      const last = base[base.length - 1];
      enterAwaiting(
        turnId,
        board.fen(),
        last?.by === "agent" ? (last.decision ?? null) : null,
      );
    } else {
      void runAgentTurn(turnId);
    }
  }, [finishGame, enterAwaiting, runAgentTurn]);

  const resumeRef = useRef(resume);
  resumeRef.current = resume;

  // (Re)mount: resume interrupted work. Unmount: cancel everything + persist session.
  useEffect(() => {
    resumeRef.current();
    return () => {
      turnSeqRef.current++;
      abortAll();
      r9OpponentRef.current?.dispose();
      r9OpponentRef.current = null;
      const gameToPersist = demoReturnRef.current?.session ?? snapshotRef.current;
      setPlaySession(
        gameToPersist
          ? { ...gameToPersist, moves: [...gameToPersist.moves] }
          : null,
      );
    };
  }, [abortAll, setPlaySession]);

  const startNewGame = useCallback(
    (
      color: "w" | "b",
      options: {
        startFen?: string;
        demoMode?: boolean;
        r9Profile?: "A" | "B";
        r9Difficulty?: R9Difficulty;
      } = {},
    ) => {
      abortAll();
      turnSeqRef.current++;
      restoredGameOverRef.current = null;
      playerColorRef.current = color;
      setPlayerColor(color);
      const nextStartFen = options.startFen ?? DEFAULT_POSITION;
      startFenRef.current = nextStartFen;
      setStartFen(nextStartFen);
      const nextDemoMode = options.demoMode ?? false;
      demoModeRef.current = nextDemoMode;
      setDemoMode(nextDemoMode);
      if (options.r9Profile) {
        r9ProfileRef.current = options.r9Profile;
        setR9Profile(options.r9Profile);
      }
      if (options.r9Difficulty) {
        r9DifficultyRef.current = options.r9Difficulty;
        setR9Difficulty(options.r9Difficulty);
      }
      setFlipped(false);
      commitMoves(() => []);
      const now = Date.now();
      startedAtRef.current = now;
      setStartedAt(now);
      setFeedback({ status: "idle" });
      setRetryArrow(null);
      setAgentFault(null);
      resumeRef.current();
    },
    [abortAll, commitMoves],
  );

  const startR9Demo = useCallback(
    (profile: "A" | "B" = r9ProfileRef.current) => {
      if (!demoReturnRef.current && !demoModeRef.current) {
        const session = snapshotRef.current;
        if (session) {
          demoReturnRef.current = {
            session: { ...session, moves: [...session.moves] },
            twin: twinRef.current,
            feedback,
            stockfishCheck,
            agentFault,
            retryArrow,
            flipped,
            restoredGameOver:
              playState.status === "game_over"
                ? {
                    result: playState.result,
                    reason: playState.reason,
                    winner: playState.winner,
                  }
                : restoredGameOverRef.current,
          };
        }
      }
      setPickerOpen(false);
      startNewGame("b", {
        startFen: R9_DEMO_FEN,
        demoMode: true,
        r9Profile: profile,
      });
    },
    [startNewGame, feedback, stockfishCheck, agentFault, retryArrow, flipped, playState],
  );

  const restoreMyGame = useCallback(() => {
    const saved = demoReturnRef.current;
    if (!saved) {
      startNewGame(playerColorRef.current);
      return;
    }
    demoReturnRef.current = null;
    abortAll();
    const turnId = ++turnSeqRef.current;
    const session = {
      ...saved.session,
      startFen: saved.session.startFen ?? DEFAULT_POSITION,
      demoMode: saved.session.demoMode ?? false,
      r9Profile: saved.session.r9Profile ?? "A",
      r9Difficulty:
        saved.session.r9Difficulty ?? defaultR9Difficulty(saved.twin),
    };
    const gameOver =
      saved.restoredGameOver ??
      (session.gameOver ? { ...session.gameOver } : null);
    restoredGameOverRef.current = gameOver;

    if (twinRef.current.id !== saved.twin.id) {
      skipTwinRestartRef.current = saved.twin.id;
      twinRef.current = saved.twin;
      setActiveOpponent(saved.twin);
    }

    playerColorRef.current = session.playerColor;
    setPlayerColor(session.playerColor);
    startFenRef.current = session.startFen;
    setStartFen(session.startFen);
    demoModeRef.current = session.demoMode;
    setDemoMode(session.demoMode);
    r9ProfileRef.current = session.r9Profile;
    setR9Profile(session.r9Profile);
    r9DifficultyRef.current = session.r9Difficulty;
    setR9Difficulty(session.r9Difficulty);
    startedAtRef.current = session.startedAt;
    setStartedAt(session.startedAt);
    setFlipped(saved.flipped);
    commitMoves(() => [...session.moves]);
    setStockfishCheck(saved.stockfishCheck);
    setAgentFault(
      saved.agentFault ? { ...saved.agentFault, turnId } : null,
    );
    setRetryArrow(saved.retryArrow);
    setPickerOpen(false);

    const restoredFeedback = feedbackForRestoredTurn(saved.feedback, turnId);
    feedbackRef.current = restoredFeedback.feedback;
    setFeedback(restoredFeedback.feedback);
    resumeRef.current(turnId);

    if (saved.feedback.status === "evaluating") {
      let humanMoveIndex = -1;
      for (let index = session.moves.length - 1; index >= 0; index--) {
        if (session.moves[index].by === "human") {
          humanMoveIndex = index;
          break;
        }
      }
      const played = session.moves[humanMoveIndex];
      if (humanMoveIndex >= 0 && played) {
        const before = replayMoves(
          session.moves.slice(0, humanMoveIndex),
          session.startFen,
        );
        const after = replayMoves(
          session.moves.slice(0, humanMoveIndex + 1),
          session.startFen,
        );
        const over = detectGameOver(after, session.playerColor);
        void gradeHumanMove({
          turnId,
          fenBefore: before.fen(),
          fenAfter: after.fen(),
          played,
          ply: humanMoveIndex + 1,
          afterCheckmate: after.isCheckmate(),
          afterDraw: Boolean(over && over.winner === "draw"),
        });
      } else {
        feedbackRef.current = { status: "idle" };
        setFeedback(feedbackRef.current);
      }
    }
    if (
      restoredFeedback.retryCoach &&
      restoredFeedback.feedback.status === "graded"
    ) {
      requestCoach(restoredFeedback.feedback.grade);
    }
  }, [
    abortAll,
    commitMoves,
    gradeHumanMove,
    requestCoach,
    setActiveOpponent,
    startNewGame,
  ]);

  // Switching opponents aborts in-flight work and starts a fresh game.
  const prevTwinIdRef = useRef(twin.id);
  useEffect(() => {
    if (prevTwinIdRef.current === twin.id) return;
    prevTwinIdRef.current = twin.id;
    if (skipTwinRestartRef.current === twin.id) {
      skipTwinRestartRef.current = null;
      return;
    }
    startNewGame(playerColorRef.current, {
      r9Difficulty: defaultR9Difficulty(twin),
    });
  }, [twin.id, startNewGame]);

  // Pre-compute the pre-move evaluation while the human is thinking.
  const awaitingFen =
    playState.status === "awaiting_human_move" ? playState.fen : null;
  useEffect(() => {
    if (!awaitingFen) {
      setStockfishCheck(null);
      return;
    }
    if (!engine || !queue || engineError || engine.failed) {
      setStockfishCheck({ fen: awaitingFen, status: "unavailable" });
      return;
    }
    let current = true;
    setStockfishCheck({ fen: awaitingFen, status: "checking" });
    const cache = preCacheRef.current;
    let promise = cache.get(awaitingFen);
    if (!promise) {
      if (!precomputeAbortRef.current) {
        precomputeAbortRef.current = new AbortController();
      }
      promise = analyzeFen(awaitingFen, {
        movetimeMs: PRE_MOVE_MOVETIME_MS,
        multiPv: 2,
        priority: 100,
        signal: precomputeAbortRef.current.signal,
      });
      cache.set(awaitingFen, promise);
      if (cache.size > 24) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
    }
    const currentPromise = promise;
    void currentPromise.then((analysis) => {
      if (!current) return;
      setStockfishCheck({
        fen: awaitingFen,
        status: "ready",
        score: analysis.bestMove.score,
        depth: analysis.depth,
      });
    }).catch(() => {
      if (cache.get(awaitingFen) === currentPromise) cache.delete(awaitingFen);
      if (current) setStockfishCheck({ fen: awaitingFen, status: "unavailable" });
    });
    return () => {
      current = false;
    };
  }, [awaitingFen, engine, queue, engineError, analyzeFen]);

  // Mirror coach feedback into `PlayVsAgentState.postMoveCoach` for AX inspection.
  useEffect(() => {
    setPlayState((s) => {
      if (s.status !== "awaiting_human_move") return s;
      const next = postMoveCoachFrom(feedback, s.turnId);
      return next.status === s.postMoveCoach.status &&
        (next.status !== "ready" ||
          (s.postMoveCoach.status === "ready" &&
            s.postMoveCoach.response === next.response))
        ? s
        : { ...s, postMoveCoach: next };
    });
  }, [feedback]);

  const handleHumanMove = useCallback(
    (move: { from: string; to: string; promotion?: string }) => {
      if (playState.status !== "awaiting_human_move") return false;
      const pc = playerColorRef.current;
      const board = replayMoves(movesRef.current, startFenRef.current);
      if (board.turn() !== pc) return false;
      const fenBefore = board.fen();
      let applied;
      try {
        applied = board.move(move);
      } catch {
        return false;
      }
      if (!applied) return false;

      const turnId = ++turnSeqRef.current;
      evalAbortRef.current?.abort();
      coachAbortRef.current?.abort();
      setRetryArrow(null);

      const played: PlayedMove = {
        uci: `${applied.from}${applied.to}${applied.promotion ?? ""}`,
        san: applied.san,
        from: applied.from,
        to: applied.to,
        ...(applied.promotion ? { promotion: applied.promotion } : {}),
        color: applied.color,
        by: "human",
      };
      commitMoves((prev) => [...prev, played]);
      const over = detectGameOver(board, pc);

      void gradeHumanMove({
        turnId,
        fenBefore,
        fenAfter: board.fen(),
        played,
        ply: movesRef.current.length,
        afterCheckmate: board.isCheckmate(),
        afterDraw: Boolean(over && over.winner === "draw"),
      });

      if (over) {
        finishGame(over, movesRef.current);
      } else {
        void runAgentTurn(turnId);
      }
      return true;
    },
    [playState.status, commitMoves, gradeHumanMove, finishGame, runAgentTurn],
  );

  const handleTakeBack = useCallback(
    (withRetryArrow: boolean) => {
      const pc = playerColorRef.current;
      const n = takeBackCount(movesRef.current, pc);
      if (n === 0) return;
      const card = feedbackRef.current;
      abortAll();
      const turnId = ++turnSeqRef.current;
      restoredGameOverRef.current = null;
      commitMoves((prev) => prev.slice(0, prev.length - n));
      const base = movesRef.current;
      const board = replayMoves(base, startFenRef.current);
      setFeedback({ status: "idle" });
      setAgentFault(null);
      setRetryArrow(
        withRetryArrow &&
          card.status === "graded" &&
          card.grade.fenBefore === board.fen()
          ? { from: card.grade.bestFrom, to: card.grade.bestTo, kind: "confirmed" }
          : null,
      );
      const last = base[base.length - 1];
      setPlayState({
        status: "awaiting_human_move",
        turnId,
        fen: board.fen(),
        playerColor: pc,
        lastTwinDecision: last?.by === "agent" ? (last.decision ?? null) : null,
        postMoveCoach: { status: "idle" },
      });
    },
    [abortAll, commitMoves],
  );

  const handleResign = () => {
    if (playState.status === "game_over" || moves.length === 0) return;
    abortAll();
    turnSeqRef.current++;
    finishGame(resignationOutcome(playerColorRef.current), movesRef.current);
  };

  const handleFinishAndReview = () => {
    const finalMoves = movesRef.current;
    if (finalMoves.length === 0) return;
    const pgn =
      playState.status === "game_over"
        ? playState.reviewHandOffPgn
        : buildPlayPgn({
            moves: finalMoves,
            playerColor,
            twin,
            result: "*",
            startedAt,
            startFen: startFenRef.current,
          });
    abortAll();
    turnSeqRef.current++;
    handoffGameToReview({
      id: `play-${startedAt}`,
      title: matchTitle(twin, playerColor),
      pgn,
    });
  };

  const toggleLiveCoach = () => {
    setLiveCoach((on) => {
      const next = !on;
      try {
        localStorage.setItem(LIVE_COACH_KEY, next ? "on" : "off");
      } catch {
        // ignore
      }
      return next;
    });
  };

  const jumpToCoach = useCallback(() => {
    const target = coachCardRef.current;
    if (!target) return;
    const reduceMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    target.scrollIntoView({
      behavior: reduceMotion ? "auto" : "smooth",
      block: "start",
    });
    requestAnimationFrame(() => coachHeadingRef.current?.focus({ preventScroll: true }));
  }, []);

  // Opponent cloning (explicit OpponentImportState machine)
  const {
    importState,
    clonePlayer,
    createTwinFromGames,
    clonePgn,
    cancel: cancelImport,
  } =
    useOpponentImport({
      saveTwin: saveOpponentTwin,
      onTwinReady: setActiveOpponent,
    });

  const openPicker = () => {
    if (importState.status === "ready" || importState.status === "error") {
      cancelImport();
    }
    setPickerOpen(true);
  };

  /* ─── Derived view data ─── */
  const board = useMemo(() => replayMoves(moves, startFen), [moves, startFen]);
  const fen = board.fen();
  const sideToMove = board.turn();
  const lastMove = moves[moves.length - 1] ?? null;
  const hasHumanMove = moves.some((move) => move.by === "human");
  const hasDemoReturn = demoReturnRef.current !== null;
  const orientation: "w" | "b" = flipped
    ? playerColor === "w"
      ? "b"
      : "w"
    : playerColor;
  const humanToMove =
    playState.status === "awaiting_human_move" && sideToMove === playerColor;
  const canTakeBack =
    playState.status !== "setup" && takeBackCount(moves, playerColor) > 0;
  const opponentName = twinShortName(twin);

  const moveRows = useMemo(() => {
    const rows: Array<{ n: number; w?: PlayedMove; b?: PlayedMove }> = [];
    moves.forEach((m, i) => {
      const n = Math.floor(i / 2) + 1;
      if (m.color === "w") rows.push({ n, w: m });
      else if (rows.length && rows[rows.length - 1].n === n && !rows[rows.length - 1].b)
        rows[rows.length - 1].b = m;
      else rows.push({ n, b: m });
    });
    return rows;
  }, [moves]);

  const movesScrollRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = movesScrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [moves.length]);

  const statusText =
    playState.status === "setup"
      ? engineError
        ? "Engine unavailable"
        : "Loading engine…"
      : playState.status === "agent_thinking"
        ? `${opponentName} is thinking…`
        : playState.status === "game_over"
          ? `${outcomeHeadline(playState)} · ${playState.reason}`
          : humanToMove
            ? demoMode
              ? "Defend as Black"
              : "Your move"
            : "";

  /* ─── Board toolbar ─── */
  const boardToolbar = (
    <div className="h-11 flex items-center justify-between gap-2 pl-3 pr-1.5 bg-[var(--surface-1)] border border-[var(--hairline-2)] border-t-[var(--hairline)] rounded-b-[8px]">
      <div className="flex items-center gap-2.5 min-w-0">
        <span
          className="w-2.5 h-2.5 rounded-full shrink-0"
          style={
            sideToMove === "w"
              ? { background: "#EAECEF" }
              : {
                  background: "#18191C",
                  boxShadow: "0 0 0 1px rgba(242, 243, 245, 0.55)",
                }
          }
          role="img"
          aria-label={sideToMove === "w" ? "White to move" : "Black to move"}
        />
        <span className="text-[12.5px] font-medium text-[var(--ink-2)] truncate">
          {statusText}
        </span>
        {playState.status === "agent_thinking" && (
          <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--ink-3)] shrink-0" />
        )}
      </div>
      <div className="flex items-center">
        {(hasHumanMove || feedback.status !== "idle") && (
          <button
            type="button"
            onClick={jumpToCoach}
            className="mobile-coach-jump lg:hidden h-7 px-2 inline-flex items-center gap-1.5 rounded-[6px] text-[11.5px] font-medium text-[var(--ink-2)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)] transition-colors"
            data-mobile-coach-jump
            aria-controls="play-coach-card"
            aria-label="Jump to Coach"
            title="Jump to Coach"
          >
            <MessageSquareText className="w-3.5 h-3.5" aria-hidden="true" />
            Coach
          </button>
        )}
        <button
          type="button"
          onClick={() => handleTakeBack(false)}
          disabled={!canTakeBack}
          className="icon-btn"
          aria-label="Take back"
          title="Take back"
        >
          <Undo2 className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={handleResign}
          disabled={playState.status === "game_over" || moves.length === 0}
          className="icon-btn"
          aria-label="Resign"
          title="Resign"
        >
          <Flag className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => setFlipped((f) => !f)}
          className="icon-btn"
          aria-label="Flip board"
          title="Flip board"
        >
          <FlipVertical2 className="w-4 h-4" />
        </button>
      </div>
    </div>
  );

  const lastDecision =
    playState.status === "awaiting_human_move"
      ? playState.lastTwinDecision
      : null;
  const lastAgentMove =
    lastMove && lastMove.by === "agent" && lastMove.decision ? lastMove : null;
  const lastAgentDecision = lastAgentMove?.decision;
  const proofPositionFen = lastAgentDecision?.r9Proof
    ? replayMoves(moves.slice(0, -1), startFen).fen()
    : undefined;
  const previousMoveSan = moves.length > 1 ? moves[moves.length - 2].san : undefined;
  const proofFromDemoStart =
    demoMode && moves.length === 1 && proofPositionFen === R9_DEMO_FEN;

  return (
    <div
      className="max-w-[1440px] mx-auto px-4 sm:px-6 pt-5"
      data-play-state={playState.status}
      data-import-state={importState.status}
      data-coach-state={
        playState.status === "awaiting_human_move"
          ? playState.postMoveCoach.status
          : feedback.status
      }
    >
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_380px] xl:grid-cols-[minmax(0,1fr)_440px] gap-6 items-start">
        {/* ─── LEFT: board ─── */}
        <div className="lg:sticky lg:top-[72px]">
          <div
            className="mx-auto"
            style={{ width: "min(100%, calc(100dvh - 150px))" }}
          >
            <ChessBoard
              fen={fen}
              orientation={orientation}
              interactive={humanToMove}
              onMove={handleHumanMove}
              lastMove={lastMove ? { from: lastMove.from, to: lastMove.to } : null}
              arrows={retryArrow && humanToMove ? [retryArrow] : []}
              showEvalBar={false}
              footer={boardToolbar}
            />
          </div>
        </div>

        {/* ─── RIGHT: Opponent → Match → Coach → Profile ─── */}
        <div className="space-y-3.5 min-w-0">
          <div className="flex items-center justify-between gap-3">
            {modeToggle}
          </div>

          {/* Opponent selector bar */}
          <section className="card px-3.5 py-2.5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <span className="w-9 h-9 shrink-0 rounded-[8px] bg-[var(--surface-2)] border border-[var(--hairline)] inline-flex items-center justify-center">
                <ChessPiece
                  type="n"
                  color={playerColor === "w" ? "b" : "w"}
                  palette={MONOCHROME_PALETTE}
                  flat
                  className="w-[20px] h-[20px]"
                />
              </span>
              <div className="min-w-0 space-y-1">
                <div
                  className="text-[14px] font-semibold tracking-[-0.01em] text-[var(--ink)] truncate"
                  title={`${twinKindLabel(twin)} · ${twinDisplayName(twin)}`}
                >
                  {twinDisplayName(twin)}
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {twinRatingLabel(twin) && (
                    <span className="pill shrink-0">{twinRatingLabel(twin)}</span>
                  )}
                  <span className="pill shrink-0">
                    <HelpTip tip={twinTraitHelp(twin)}>{twinTraitLabel(twin)}</HelpTip>
                  </span>
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={openPicker}
              disabled={hasDemoReturn}
              className="h-8 px-3 shrink-0 rounded-[7px] text-[12.5px] font-medium text-[var(--ink)] bg-[var(--surface-2)] border border-[var(--hairline-2)] hover:bg-[var(--surface-3)] transition-colors"
            >
              Change / Clone
            </button>
          </section>

          {/* Match card */}
          <section className="card p-4">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-[var(--ink)]">
                Match
              </h2>
              {demoMode ? (
                <span className="pill">Black</span>
              ) : (
                <div
                  role="radiogroup"
                  aria-label="Play as"
                  className="inline-flex h-7 rounded-[7px] bg-[var(--surface-2)] border border-[var(--hairline)] p-0.5"
                >
                  {(
                    [
                      { id: "w", label: "White" },
                      { id: "b", label: "Black" },
                    ] as const
                  ).map((opt) => {
                    const active = playerColor === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        onClick={() => {
                          if (!active) startNewGame(opt.id);
                        }}
                        className={`inline-flex items-center gap-1.5 px-2.5 rounded-[5px] text-[12px] font-medium transition-colors ${
                          active
                            ? "bg-[var(--surface-3)] text-[var(--ink)]"
                            : "text-[var(--ink-3)] hover:text-[var(--ink-2)]"
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className="w-2 h-2 rounded-full"
                          style={
                            opt.id === "w"
                              ? { background: "#EAECEF" }
                              : {
                                  background: "#18191C",
                                  boxShadow: "0 0 0 1px rgba(242, 243, 245, 0.55)",
                                }
                          }
                        />
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              {demoMode ? (
                <div
                  role="radiogroup"
                  aria-label="R9 endgame profile"
                  className="inline-flex h-8 rounded-[7px] bg-[var(--surface-2)] border border-[var(--hairline)] p-0.5"
                >
                  {(["A", "B"] as const).map((profile) => (
                    <button
                      key={profile}
                      type="button"
                      role="radio"
                      aria-checked={r9Profile === profile}
                      onClick={() => startR9Demo(profile)}
                      className={`px-3 rounded-[5px] text-[12px] font-medium transition-colors ${
                        r9Profile === profile
                          ? "bg-[var(--surface-3)] text-[var(--ink)]"
                          : "text-[var(--ink-3)] hover:text-[var(--ink-2)]"
                      }`}
                    >
                      Profile {profile}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <label
                    htmlFor="r9-difficulty"
                    className="text-[12px] font-medium text-[var(--ink-2)]"
                  >
                    R9 level
                  </label>
                  <select
                    id="r9-difficulty"
                    aria-label="R9 level"
                    value={r9Difficulty}
                    onChange={(event) => {
                      const next = event.target.value as R9Difficulty;
                      r9DifficultyRef.current = next;
                      setR9Difficulty(next);
                    }}
                    className="h-8 appearance-none pl-2.5 pr-6 rounded-[7px] text-[12px] font-medium bg-[var(--surface-2)] text-[var(--ink-2)] border border-[var(--hairline-2)] focus:outline-none focus:border-[rgba(242,243,245,0.35)]"
                  >
                    <option value="beginner">Beginner</option>
                    <option value="casual">Casual</option>
                    <option value="club">Club</option>
                    <option value="strong">Strong</option>
                  </select>
                </div>
              )}
              {hasDemoReturn ? (
                <button
                  type="button"
                  onClick={restoreMyGame}
                  className="h-8 px-3 rounded-[7px] text-[12px] font-semibold bg-[#F2F3F5] text-[#111214] hover:bg-white transition-colors"
                >
                  Back to my game
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => startR9Demo("A")}
                  aria-pressed={false}
                  className="h-8 px-3 rounded-[7px] text-[12px] font-medium border border-[var(--hairline-2)] text-[var(--ink-2)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)] transition-colors"
                >
                  Compare R9 styles
                </button>
              )}
            </div>

            {/* Status / decision / outcome */}
            {playState.status === "game_over" ? (
              <div
                className={`mt-3.5 p-3 rounded-[8px] border fade-up ${
                  playState.winner === "human"
                    ? "bg-[var(--on-device-bg)] border-[var(--on-device-line)]"
                    : playState.winner === "twin"
                      ? "bg-[var(--blunder-bg)] border-[var(--blunder-line)]"
                      : "bg-[var(--surface-2)] border-[var(--hairline-2)]"
                }`}
                role="status"
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-baseline gap-2 min-w-0">
                    <span className="text-[16px] font-semibold tracking-[-0.015em] text-[var(--ink)]">
                      {outcomeHeadline(playState)}
                    </span>
                    <span className="num text-[12px] text-[var(--ink-2)] truncate">
                      {playState.reason} · {playState.result.replace("1/2-1/2", "½–½")}
                    </span>
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleFinishAndReview}
                    className="h-8 px-3.5 rounded-[7px] text-[12.5px] font-semibold bg-[#F2F3F5] text-[#111214] hover:bg-white transition-colors"
                  >
                    Review Game
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      demoMode ? startR9Demo(r9Profile) : startNewGame(playerColor)
                    }
                    className="h-8 px-3 inline-flex items-center gap-1.5 rounded-[7px] text-[12.5px] font-medium text-[var(--ink)] bg-[var(--surface-2)] border border-[var(--hairline-2)] hover:bg-[var(--surface-3)] transition-colors"
                  >
                    <RotateCcw className="w-3.5 h-3.5 text-[var(--ink-2)]" />
                    {demoMode ? "Restart comparison" : "Rematch"}
                  </button>
                </div>
              </div>
            ) : (
              <div className="mt-3 min-h-[28px] flex flex-wrap items-center gap-2">
                {playState.status === "setup" ? (
                  <span
                    className={`inline-flex items-center gap-1.5 text-[12.5px] ${
                      engineError ? "text-[var(--blunder)]" : "text-[var(--ink-3)]"
                    }`}
                    title={engineError ?? undefined}
                  >
                    {!engineError && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    {engineError ? "Engine unavailable" : "Loading engine…"}
                  </span>
                ) : playState.status === "agent_thinking" ? (
                  agentFault && agentFault.turnId === playState.turnId ? (
                    <>
                      <span className="text-[12.5px] text-[var(--blunder)]">
                        {opponentName} couldn't move
                      </span>
                      <button
                        type="button"
                        onClick={() => void runAgentTurn(playState.turnId)}
                        className="h-7 px-2.5 rounded-[6px] text-[12px] font-medium text-[var(--ink-2)] border border-[var(--hairline-2)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)] transition-colors"
                      >
                        Retry
                      </button>
                    </>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-[12.5px] text-[var(--ink-2)]">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      {playState.phase === "checking_opening_book"
                        ? "Checking opening book…"
                        : playState.phase === "running_r9_search"
                          ? "R9 is choosing a move…"
                          : "Choosing a move…"}
                    </span>
                  )
                ) : lastDecision && lastAgentMove ? (
                  <AgentDecisionPill
                    san={lastAgentMove.san}
                    decision={lastDecision}
                    label={decisionLabel(lastDecision, twin)}
                    tip={decisionHelp(lastDecision, twin, lastAgentMove.san)}
                    stockfishCheck={stockfishCheck?.fen === fen ? stockfishCheck : null}
                    proofFen={proofPositionFen}
                    previousSan={previousMoveSan}
                    proofFromDemoStart={proofFromDemoStart}
                  />
                ) : (
                  <span className="text-[12.5px] text-[var(--ink-2)]">
                    {demoMode && humanToMove ? "Defend as Black" : "Your move"}
                  </span>
                )}
              </div>
            )}

            {/* Move list */}
            {moveRows.length > 0 && (
              <div
                ref={movesScrollRef}
                className="mt-3 max-h-[132px] overflow-y-auto rounded-[8px] border border-[var(--hairline)] bg-[var(--surface-2)] p-1"
                aria-label="Moves"
              >
                {moveRows.map((row) => (
                  <div
                    key={row.n}
                    className="grid grid-cols-[32px_1fr_1fr] items-center h-7"
                  >
                    <span className="num text-[11.5px] text-[var(--ink-3)] pl-1.5">
                      {row.n}
                    </span>
                    {[row.w, row.b].map((m, idx) => (
                      <MoveCell key={idx} move={m} />
                    ))}
                  </div>
                ))}
              </div>
            )}

            <div className="mt-3.5 pt-3.5 border-t border-[var(--hairline)] flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  demoMode ? startR9Demo(r9Profile) : startNewGame(playerColor)
                }
                className="h-8 px-3 inline-flex items-center gap-1.5 rounded-[7px] text-[12.5px] font-medium text-[var(--ink)] bg-[var(--surface-2)] border border-[var(--hairline-2)] hover:bg-[var(--surface-3)] transition-colors"
              >
                <Plus className="w-3.5 h-3.5 text-[var(--ink-2)]" />
                {demoMode ? "Restart comparison" : "New Game"}
              </button>
              <button
                type="button"
                onClick={() => handleTakeBack(false)}
                disabled={!canTakeBack}
                className="h-8 px-3 inline-flex items-center gap-1.5 rounded-[7px] text-[12.5px] font-medium text-[var(--ink)] bg-[var(--surface-2)] border border-[var(--hairline-2)] hover:bg-[var(--surface-3)] disabled:opacity-40 transition-colors"
              >
                <Undo2 className="w-3.5 h-3.5 text-[var(--ink-2)]" />
                Take back
              </button>
              <button
                type="button"
                onClick={handleFinishAndReview}
                disabled={moves.length === 0}
                className="ml-auto h-8 px-3.5 rounded-[7px] text-[12.5px] font-semibold bg-[#F2F3F5] text-[#111214] hover:bg-white disabled:opacity-40 transition-colors"
              >
                Finish &amp; Review
              </button>
            </div>
          </section>

          {/* Coach card */}
          <section
            id="play-coach-card"
            ref={coachCardRef}
            className="card p-4"
            data-feedback-state={feedback.status}
          >
            <div className="flex items-center justify-between gap-3">
              <h2
                ref={coachHeadingRef}
                tabIndex={-1}
                className="text-[14px] font-semibold tracking-[-0.01em] text-[var(--ink)]"
              >
                Coach
              </h2>
              <button
                type="button"
                role="switch"
                aria-checked={liveCoach}
                onClick={toggleLiveCoach}
                className="inline-flex items-center gap-2 h-7 pl-2 pr-1 rounded-[7px] text-[12px] font-medium text-[var(--ink-2)] hover:text-[var(--ink)] transition-colors"
              >
                <span>Live Coach</span>
                <span
                  aria-hidden="true"
                  className={`relative w-7 h-4 rounded-full transition-colors ${
                    liveCoach ? "bg-[var(--on-device)]" : "bg-[var(--surface-3)]"
                  }`}
                >
                  <span
                    className="absolute top-0.5 w-3 h-3 rounded-full bg-[#F2F3F5] transition-[left] duration-150"
                    style={{ left: liveCoach ? 14 : 2 }}
                  />
                </span>
              </button>
            </div>

            <LiveCoachFeedback
              feedback={feedback}
              canTakeBack={canTakeBack}
              onTakeBackRetry={() => handleTakeBack(true)}
              onExplain={(grade) => requestCoach(grade)}
              hasMoves={moves.length > 0}
            />
          </section>

          <OpponentProfileCard twin={twin} />
        </div>
      </div>

      <OpponentPickerModal
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        activeTwinId={twin.id}
        savedTwins={savedOpponentTwins}
        onSelectTwin={(next) => {
          if (next.id !== twin.id) setActiveOpponent(next);
        }}
        importState={importState}
        onClonePlayer={(platform, username, maxGames) =>
          void clonePlayer(platform, username, maxGames)
        }
        onCreateTwinFromGames={(gameIds) => void createTwinFromGames(gameIds)}
        onClonePgn={(text, name) => void clonePgn(text, name)}
        onCancelImport={cancelImport}
      />
    </div>
  );
}

/* ─── Presentation ─── */

function AgentDecisionPill({
  san,
  decision,
  label,
  tip,
  stockfishCheck,
  proofFen,
  previousSan,
  proofFromDemoStart,
}: {
  san: string;
  decision: TwinMoveDecision;
  label: string;
  tip: string;
  stockfishCheck: StockfishCheck | null;
  proofFen?: string;
  previousSan?: string;
  proofFromDemoStart: boolean;
}) {
  const Icon =
    decision.source === "opening_book"
      ? BookOpen
      : decision.source === "r9"
        ? Cpu
        : Crosshair;
  const proof = decision.source === "r9" ? decision.r9Proof : undefined;
  const proofMoves =
    proof && proof.plies !== null && proof.plies > 0 && !proof.terminal
      ? Math.ceil(proof.plies / 2)
      : null;
  const proofAnchor = proofFromDemoStart
    ? "from the start"
    : previousSan
      ? `after ${previousSan}`
      : "from this position";
  const proofLabel =
    proof && proofMoves !== null
      ? proofFromDemoStart
        ? `R9 · Mate in ${proofMoves} from the start`
        : `R9 · After ${previousSan ?? "this position"} · ${proofMoves} ${proofMoves === 1 ? "move" : "moves"} left`
      : null;
  const proofTip =
    proof && proofMoves !== null
      ? `R9's exact endgame table says ${proof.winningSide === "w" ? "White" : "Black"} can force checkmate in ${proofMoves} moves ${proofAnchor}. It chose ${san}. Root FEN: ${proofFen ?? "unavailable"}. The distance from the position before ${san} is ${proof.plies} plies (half-moves).`
      : null;
  const stockfishLabel = stockfishCheckLabel(stockfishCheck, san);
  return (
    <span
      className="inline-flex flex-wrap items-center gap-2 min-w-0 fade-up"
      data-decision-source={decision.source}
    >
      <span className="san text-[13.5px] text-[var(--ink)] shrink-0">{san}</span>
      <span className="pill min-w-0">
        <Icon className="w-3 h-3 shrink-0" aria-hidden="true" />
        <HelpTip tip={tip} className="truncate">
          {label}
        </HelpTip>
      </span>
      {proofLabel && proofTip && (
        <HelpTip
          tip={proofTip}
          className="pill shrink-0 text-[11.5px]"
        >
          {proofLabel}
        </HelpTip>
      )}
      <HelpTip
        tip={stockfishCheckTip(stockfishCheck, san)}
        className={`pill shrink-0 text-[11.5px] ${
          stockfishCheck?.status === "unavailable" ? "text-[var(--blunder)]" : ""
        }`}
      >
        {stockfishLabel}
      </HelpTip>
    </span>
  );
}

function stockfishCheckLabel(check: StockfishCheck | null, san: string): string {
  if (!check || check.status === "checking") {
    return `Stockfish · checking after ${san}…`;
  }
  if (check.status === "unavailable") {
    return `Stockfish · unavailable after ${san}`;
  }
  if (check.score.type === "mate") {
    const moves = Math.abs(check.score.value);
    if (moves === 0) return `Stockfish · checkmate after ${san}`;
    const side = check.score.value > 0 ? "White" : "Black";
    return `Stockfish · after ${san} · ${side} mates in ${moves}`;
  }
  return `Stockfish · after ${san} · ${formatScore(check.score)}`;
}

function stockfishCheckTip(check: StockfishCheck | null, san: string): string {
  if (!check || check.status === "checking") {
    return `Stockfish is independently evaluating the position after ${san}.`;
  }
  if (check.status === "unavailable") {
    return `Independent Stockfish analysis is unavailable for the position after ${san}. R9 still chose the move locally.`;
  }
  return `Independent Stockfish evaluation after ${san} at FEN ${check.fen}: ${formatScore(check.score)} from White's perspective at depth ${check.depth}.`;
}

function MoveCell({ move }: { move?: PlayedMove }) {
  if (!move) return <span />;
  const cls = move.classification;
  const showDot = move.by === "human" && cls && isSlip(cls);
  return (
    <span
      className={`san text-[12.5px] px-1.5 truncate inline-flex items-center gap-1.5 ${
        move.by === "human" ? "text-[var(--ink)]" : "text-[var(--ink-2)]"
      }`}
      title={cls ? gradeStyle(cls, move.mateUnstoppable).label : undefined}
    >
      {showDot && (
        <span
          aria-hidden="true"
          className="w-1.5 h-1.5 rounded-full shrink-0"
          style={{ background: CLASSIFICATION_STYLE[cls].color }}
        />
      )}
      {move.san}
    </span>
  );
}
