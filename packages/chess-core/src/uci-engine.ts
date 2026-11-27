import { Chess } from "chess.js";
import {
  describePV,
  hashPosition,
  parseUciMove,
  pvContext,
  uciOf,
  validateBoard,
} from "./position.js";
import {
  SPEED_PROFILES,
  type AnalysisResult,
  type CandidateLine,
  type EngineScore,
  type SpeedProfileId,
} from "./types.js";

export interface WorkerLike {
  postMessage(message: string): void;
  onmessage: ((event: { data: unknown } | MessageEvent) => void) | null;
  onerror?: ((event: unknown) => void) | null;
  terminate(): void;
}

export interface AnalyzeOptions {
  fen: string;
  moves?: string[];
  movetimeMs?: number;
  depth?: number;
  multiPv?: number;
  searchMoves?: string[];
  /**
   * Convert at most this many moves of each line into moves (default: the whole line).
   * Callers that only need each line's first move and score, such as the twin scoring
   * every legal move, save a board replay per line.
   */
  pvLength?: number;
  onProgress?: (candidates: CandidateLine[]) => void;
  signal?: AbortSignal;
}

export interface AdaptiveAnalysisOptions {
  profile?: SpeedProfileId;
  budgetMs?: number;
  multiPv?: number;
  moves?: string[];
  onProgress?: (candidates: CandidateLine[], pass: number) => void;
  signal?: AbortSignal;
}

export interface ParsedUciInfo {
  depth: number;
  multipv: number;
  score: EngineScore;
  nodes?: number;
  pv: string[];
  bound?: "lowerbound" | "upperbound";
}

function createAbortError(message = "Analysis cancelled"): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

/**
 * Normalizes a UCI score (always from side-to-move perspective) to White's perspective.
 */
export function normalizeScoreToWhite(
  score: EngineScore,
  turn: "w" | "b",
): EngineScore {
  const sign = turn === "w" ? 1 : -1;
  const value = score.value * sign;
  return {
    type: score.type,
    value: Object.is(value, -0) ? 0 : value,
  };
}

export function parseUciInfoLine(
  line: string,
  turn: "w" | "b",
): ParsedUciInfo | null {
  if (!line.startsWith("info ")) return null;
  const tokens = line.trim().split(/\s+/);
  let depth = 0;
  let multipv = 1;
  let score: EngineScore | null = null;
  let nodes: number | undefined;
  let bound: "lowerbound" | "upperbound" | undefined;
  let pv: string[] = [];

  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === "depth" && i + 1 < tokens.length) {
      const parsed = Number.parseInt(tokens[++i], 10);
      if (Number.isFinite(parsed)) depth = parsed;
    } else if (token === "multipv" && i + 1 < tokens.length) {
      const parsed = Number.parseInt(tokens[++i], 10);
      if (Number.isFinite(parsed) && parsed >= 1) multipv = parsed;
    } else if (token === "nodes" && i + 1 < tokens.length) {
      const parsed = Number.parseInt(tokens[++i], 10);
      if (Number.isFinite(parsed)) nodes = parsed;
    } else if (token === "score" && i + 2 < tokens.length) {
      const kind = tokens[++i];
      const rawVal = Number.parseInt(tokens[++i], 10);
      if ((kind === "cp" || kind === "mate") && Number.isFinite(rawVal)) {
        score = normalizeScoreToWhite({ type: kind, value: rawVal }, turn);
      }
      if (
        tokens[i + 1] === "lowerbound" ||
        tokens[i + 1] === "upperbound"
      ) {
        bound = tokens[++i] as "lowerbound" | "upperbound";
      }
    } else if (token === "pv") {
      pv = tokens.slice(i + 1);
      break;
    }
  }

  if (!score || pv.length === 0) return null;
  return { depth, multipv, score, nodes, pv, bound };
}

function scoreToComparableCp(score: EngineScore): number {
  if (score.type === "cp") return score.value;
  const sign = score.value >= 0 ? 1 : -1;
  return sign * (100000 - Math.min(999, Math.abs(score.value)) * 100);
}

interface ActiveSearch {
  fen: string;
  turn: "w" | "b";
  context: ReturnType<typeof pvContext>;
  startedAt: number;
  candidatesByPv: Map<number, CandidateLine>;
  /** Latest parsed info line per MultiPV slot; turned into moves only when needed. */
  rawByPv: Map<number, ParsedUciInfo>;
  /** The raw line each `candidatesByPv` entry was built from. */
  describedFrom: Map<number, ParsedUciInfo>;
  pvLength: number | undefined;
  bestDepth: number;
  onProgress?: (candidates: CandidateLine[]) => void;
  resolve: (result: AnalysisResult) => void;
  reject: (error: Error) => void;
  cleanup: () => void;
  cancelled: boolean;
}

export class UciEngineController {
  private readonly worker: WorkerLike;
  private isReady = false;
  private isTerminated = false;
  private failure: Error | null = null;
  private initPromise: Promise<void> | null = null;
  private currentMultiPv: number | null = null;
  private activeSearch: ActiveSearch | null = null;
  private waitToken: {
    match: (line: string) => boolean;
    label: string;
    resolve: () => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
  private syncPromise: Promise<void> | null = null;

  constructor(worker: WorkerLike) {
    this.worker = worker;
    this.worker.onmessage = (event) => {
      const raw =
        typeof event === "string"
          ? event
          : typeof event?.data === "string"
            ? event.data
            : String(event?.data ?? "");
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed) this.handleLine(trimmed);
      }
    };
    if ("onerror" in this.worker) {
      this.worker.onerror = (err) => {
        const error =
          err instanceof Error
            ? err
            : new Error(`UCI worker error: ${String(err)}`);
        this.failEngine(error);
      };
    }
  }

  get ready(): boolean {
    return this.isReady && !this.isTerminated;
  }

  get failed(): Error | null {
    return this.failure;
  }

  async init(timeoutMs = 15000): Promise<void> {
    if (this.failure) throw this.failure;
    if (this.isTerminated) {
      throw new Error("UCI engine has been terminated.");
    }
    if (this.isReady) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      await this.sendAndWait("uci", "uciok", timeoutMs);
      await this.sendAndWait("isready", "readyok", timeoutMs);
      this.isReady = true;
    })();

    try {
      await this.initPromise;
    } catch (error) {
      this.failEngine(error instanceof Error ? error : new Error(String(error)));
      this.initPromise = null;
      throw this.failure;
    }
  }

  setOption(name: string, value: string | number): void {
    if (this.isTerminated) return;
    if (name.toLowerCase() === "multipv") {
      this.currentMultiPv = Number(value);
    }
    this.worker.postMessage(`setoption name ${name} value ${value}`);
  }

  stop(): void {
    if (this.isTerminated) return;
    if (this.activeSearch && !this.activeSearch.cancelled) {
      const search = this.activeSearch;
      search.cancelled = true;
      search.cleanup();
      this.activeSearch = null;
      this.worker.postMessage("stop");
      // Wait for bestmove (draining the cancelled search) and then isready -> readyok
      // so stale bestmove output from the stopped search can never be attributed to the next search.
      this.syncPromise = this.drainCancelledSearch(2500).catch(() => undefined);
      search.reject(createAbortError("Analysis cancelled"));
    }
  }

  terminate(): void {
    if (this.isTerminated) return;
    this.isTerminated = true;
    this.isReady = false;
    this.failPending(createAbortError("UCI engine terminated"));
    this.worker.onmessage = null;
    if ("onerror" in this.worker) this.worker.onerror = null;
    this.worker.terminate();
  }

  async analyze(options: AnalyzeOptions): Promise<AnalysisResult> {
    if (this.failure) throw this.failure;
    if (this.isTerminated) {
      throw new Error("UCI engine has been terminated.");
    }
    if (options.signal?.aborted) {
      throw createAbortError("Analysis cancelled");
    }

    await this.init();
    while (this.syncPromise) {
      const pendingSync = this.syncPromise;
      await pendingSync;
      if (this.syncPromise === pendingSync) {
        this.syncPromise = null;
      }
    }
    if (options.signal?.aborted) {
      throw createAbortError("Analysis cancelled");
    }

    // Preempt any in-flight search cleanly before starting a new one.
    if (this.activeSearch) {
      this.stop();
      while (this.syncPromise) {
        const pendingSync = this.syncPromise;
        await pendingSync;
        if (this.syncPromise === pendingSync) {
          this.syncPromise = null;
        }
      }
    }

    const board = validateBoard(new Chess(options.fen));
    if (options.moves?.length) {
      for (const uci of options.moves) {
        board.move(parseUciMove(uci));
      }
    }
    const targetFen = board.fen();
    const legalMoves = board.moves({ verbose: true });
    if (legalMoves.length === 0) {
      throw new Error("Cannot analyze a terminal position with no legal moves.");
    }

    const requestedMultiPv = Math.max(
      1,
      Math.min(options.multiPv ?? 1, legalMoves.length),
    );
    if (this.currentMultiPv !== requestedMultiPv) {
      this.setOption("MultiPV", requestedMultiPv);
    }

    const context = pvContext(board);
    const turn = board.turn();
    const startedAt = Date.now();

    return new Promise<AnalysisResult>((resolve, reject) => {
      const onAbort = () => {
        if (this.activeSearch === search) {
          this.stop();
        }
      };

      const search: ActiveSearch = {
        fen: targetFen,
        turn,
        context,
        startedAt,
        candidatesByPv: new Map(),
        rawByPv: new Map(),
        describedFrom: new Map(),
        pvLength:
          typeof options.pvLength === "number" && options.pvLength >= 1
            ? Math.floor(options.pvLength)
            : undefined,
        bestDepth: 0,
        onProgress: options.onProgress,
        resolve,
        reject,
        cancelled: false,
        cleanup: () => {
          options.signal?.removeEventListener("abort", onAbort);
        },
      };

      options.signal?.addEventListener("abort", onAbort, { once: true });
      this.activeSearch = search;

      const posCmd = options.moves?.length
        ? `position fen ${options.fen} moves ${options.moves.join(" ")}`
        : `position fen ${targetFen}`;
      this.worker.postMessage(posCmd);

      const goParts = ["go"];
      const movetime =
        typeof options.depth === "number" && options.depth > 0
          ? 12000
          : Math.max(50, Math.floor(options.movetimeMs ?? 800));
      if (typeof options.depth === "number" && options.depth > 0) {
        goParts.push("depth", String(Math.floor(options.depth)));
      } else {
        goParts.push("movetime", String(movetime));
      }
      if (options.searchMoves?.length) {
        goParts.push("searchmoves", ...options.searchMoves);
      }

      // Hard watchdog timer so a stalled worker can never hang UI analysis forever.
      let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
      const watchdog = setTimeout(() => {
        if (!this.isTerminated && this.activeSearch === search && !search.cancelled) {
          this.worker.postMessage("stop");
          fallbackTimer = setTimeout(() => {
            fallbackTimer = null;
            if (!this.isTerminated && this.activeSearch === search && !search.cancelled) {
              search.cancelled = true;
              this.activeSearch = null;
              search.cleanup();
              // Drain any delayed bestmove/readyok so a stalled worker cannot leak into the next search.
              this.syncPromise = this.drainCancelledSearch(2500).catch(() => undefined);
              const fallbackCands = this.materializeCandidates(search);
              if (fallbackCands.length > 0) {
                search.resolve({
                  fen: search.fen,
                  positionHash: hashPosition(search.fen),
                  bestMove: fallbackCands[0],
                  candidates: fallbackCands,
                  depth: Math.max(search.bestDepth, fallbackCands[0].depth),
                  elapsedMs: Date.now() - search.startedAt,
                  stable: false,
                  passes: 1,
                });
              } else {
                search.reject(new Error("Stockfish search timed out."));
              }
            }
          }, 1200);
        }
      }, movetime + 3500);

      const prevCleanup = search.cleanup;
      search.cleanup = () => {
        clearTimeout(watchdog);
        if (fallbackTimer) {
          clearTimeout(fallbackTimer);
          fallbackTimer = null;
        }
        prevCleanup();
      };

      this.worker.postMessage(goParts.join(" "));
    });
  }

  async runAdaptiveAnalysis(
    fen: string,
    options: AdaptiveAnalysisOptions = {},
  ): Promise<AnalysisResult> {
    const profile = SPEED_PROFILES[options.profile ?? "blitz"];
    const totalBudgetMs = Math.max(200, options.budgetMs ?? profile.budgetMs);
    const multiPv = Math.max(1, options.multiPv ?? profile.multiPv);
    const startedAt = Date.now();

    const board = validateBoard(new Chess(fen));
    if (options.moves?.length) {
      for (const uci of options.moves) {
        board.move(parseUciMove(uci));
      }
    }
    const legalCount = board.moves().length;
    if (legalCount === 0) {
      throw new Error("Cannot analyze a terminal position with no legal moves.");
    }

    const quickBudgetMs = Math.max(
      120,
      Math.min(
        Math.round(totalBudgetMs * 0.38),
        profile.quickPassMs,
        totalBudgetMs,
      ),
    );

    const pass1 = await this.analyze({
      fen,
      moves: options.moves,
      movetimeMs: legalCount === 1 ? Math.min(200, quickBudgetMs) : quickBudgetMs,
      multiPv: Math.min(multiPv, legalCount),
      signal: options.signal,
      onProgress: (candidates) => options.onProgress?.(candidates, 1),
    });

    const elapsedAfterPass1 = Date.now() - startedAt;
    const remainingMs = totalBudgetMs - elapsedAfterPass1;
    const isTrivialMate =
      pass1.bestMove.score.type === "mate" &&
      Math.abs(pass1.bestMove.score.value) <= 2;

    if (legalCount === 1 || isTrivialMate || remainingMs < 150) {
      return {
        ...pass1,
        elapsedMs: Date.now() - startedAt,
        stable: true,
        passes: 1,
      };
    }

    const pass2 = await this.analyze({
      fen,
      moves: options.moves,
      movetimeMs: remainingMs,
      multiPv: Math.min(multiPv, legalCount),
      signal: options.signal,
      onProgress: (candidates) => {
        const merged = mergeCandidates(candidates, pass1.candidates);
        options.onProgress?.(merged, 2);
      },
    });

    const sameBest = pass2.bestMove.uci === pass1.bestMove.uci;
    const cpDelta = Math.abs(
      scoreToComparableCp(pass2.bestMove.score) -
        scoreToComparableCp(pass1.bestMove.score),
    );
    const stable = sameBest && cpDelta <= 25;
    const mergedCandidates = mergeCandidates(pass2.candidates, pass1.candidates);

    return {
      fen: pass2.fen,
      positionHash: pass2.positionHash,
      bestMove: mergedCandidates[0],
      candidates: mergedCandidates,
      depth: Math.max(pass1.depth, pass2.depth),
      elapsedMs: Date.now() - startedAt,
      stable,
      passes: 2,
    };
  }

  private async drainCancelledSearch(timeoutMs: number): Promise<void> {
    // Send `isready` immediately (never wait silently before sending it) and wait
    // until BOTH `readyok` AND (if still pending) the cancelled search's `bestmove` have arrived.
    // Wait: if the engine sends `bestmove` then `readyok` (standard UCI), a single `readyok` suffices;
    // if Stockfish WASM sends `readyok` before `bestmove`, track `bestmove` seen during the drain
    // and only block briefly if needed. Cleanest deterministic solution: ignore any `bestmove` whose
    // move is illegal for the active search's FEN and wait for `isready -> readyok` plus a second
    // `isready -> readyok` barrier if `bestmove` wasn't seen yet!
    let sawBestmove = false;
    await new Promise<void>((resolve, reject) => {
      if (this.waitToken) {
        clearTimeout(this.waitToken.timer);
        this.waitToken.resolve();
        this.waitToken = null;
      }
      const token: NonNullable<UciEngineController["waitToken"]> = {
        match: (line) => {
          if (line.startsWith("bestmove ")) {
            sawBestmove = true;
            return false;
          }
          return line === "readyok";
        },
        label: "readyok",
        resolve,
        reject,
        timer: setTimeout(() => {
          if (this.waitToken === token) {
            this.waitToken = null;
            reject(new Error(`UCI engine timed out waiting for "readyok".`));
          }
        }, timeoutMs),
      };
      this.waitToken = token;
      this.worker.postMessage("isready");
    });

    if (!sawBestmove) {
      // One extra fast synchronization round-trip guarantees Stockfish WASM's event queue
      // has flushed any late `bestmove` emitted right after the first `readyok`.
      await this.sendAndWait("isready", "readyok", Math.min(timeoutMs, 1000)).catch(
        () => undefined,
      );
    }
  }

  private waitForLine(
    match: (line: string) => boolean,
    label: string,
    timeoutMs: number,
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (this.waitToken) {
        clearTimeout(this.waitToken.timer);
        this.waitToken.resolve();
        this.waitToken = null;
      }
      const token: NonNullable<UciEngineController["waitToken"]> = {
        match,
        label,
        resolve,
        reject,
        timer: setTimeout(() => {
          if (this.waitToken === token) {
            this.waitToken = null;
            reject(new Error(`UCI engine timed out waiting for "${label}".`));
          }
        }, timeoutMs),
      };
      this.waitToken = token;
    });
  }

  private sendAndWait(
    command: string,
    expect: string,
    timeoutMs: number,
  ): Promise<void> {
    const promise = this.waitForLine((line) => line === expect, expect, timeoutMs);
    this.worker.postMessage(command);
    return promise;
  }

  private handleLine(line: string): void {
    if (this.waitToken && this.waitToken.match(line)) {
      const token = this.waitToken;
      this.waitToken = null;
      clearTimeout(token.timer);
      token.resolve();
      return;
    }

    const search = this.activeSearch;
    if (!search || search.cancelled) return;

    if (line.startsWith("info ")) {
      const parsed = parseUciInfoLine(line, search.turn);
      if (!parsed) return;

      const existing = search.rawByPv.get(parsed.multipv);
      // Do not overwrite an exact evaluation at the same depth with a bound line.
      if (
        parsed.bound &&
        existing &&
        existing.depth >= parsed.depth
      ) {
        return;
      }

      search.rawByPv.set(parsed.multipv, parsed);
      if (parsed.depth > search.bestDepth) {
        search.bestDepth = parsed.depth;
      }

      // Converting a PV to moves replays it on a board, which is costly at high MultiPV;
      // do it per line only for live listeners, otherwise once when the search ends.
      if (search.onProgress && this.describeSlot(search, parsed.multipv)) {
        search.onProgress(sortCandidates(search.candidatesByPv));
      }
      return;
    }

    if (line.startsWith("bestmove ")) {
      const bestUci = line.split(/\s+/)[1] ?? "";
      let candidates = this.materializeCandidates(search);

      // Guard against a stale `bestmove` leaking from an earlier cancelled search on a different position:
      // if no info lines have arrived yet AND `bestUci` is illegal in `search.fen`, ignore this stale line
      // and keep waiting for the active search's real `bestmove`.
      if (candidates.length === 0 && bestUci && bestUci !== "(none)") {
        const described = describePV(search.fen, [bestUci], search.context);
        if (described.length === 0) {
          return;
        }
        const first = described[0];
        candidates = [
          {
            multipv: 1,
            uci: first.uci,
            san: first.san,
            from: first.from,
            to: first.to,
            ...(first.promotion ? { promotion: first.promotion } : {}),
            pvUci: [first.uci],
            pvSan: [first.san],
            score: { type: "cp", value: 0 },
            depth: Math.max(1, search.bestDepth),
          },
        ];
      }

      this.activeSearch = null;
      search.cleanup();

      if (candidates.length === 0) {
        search.reject(
          new Error(`Engine returned no valid candidate moves (${line}).`),
        );
        return;
      }

      // If bestmove matches a lower MultiPV line, promote it to index 0 only if
      // candidates[0] does not match bestUci and the matching candidate exists.
      if (bestUci && bestUci !== "(none)" && candidates[0].uci !== bestUci) {
        const idx = candidates.findIndex((c) => c.uci === bestUci);
        if (idx > 0) {
          const [best] = candidates.splice(idx, 1);
          candidates.unshift(best);
          candidates = candidates.map((c, i) => ({ ...c, multipv: i + 1 }));
        }
      }

      const result: AnalysisResult = {
        fen: search.fen,
        positionHash: hashPosition(search.fen),
        bestMove: candidates[0],
        candidates,
        depth: Math.max(search.bestDepth, candidates[0].depth),
        elapsedMs: Date.now() - search.startedAt,
        stable: true,
        passes: 1,
      };
      search.resolve(result);
    }
  }

  /**
   * Describes the latest raw line of one MultiPV slot into `candidatesByPv`.
   * Returns false (keeping any earlier valid candidate) when the PV is not legal here,
   * e.g. a stale line from a cancelled search.
   */
  private describeSlot(search: ActiveSearch, multipv: number): boolean {
    const raw = search.rawByPv.get(multipv);
    if (!raw) return false;
    if (search.describedFrom.get(multipv) === raw) return true;
    const pv = search.pvLength !== undefined ? raw.pv.slice(0, search.pvLength) : raw.pv;
    const described = describePV(search.fen, pv, search.context);
    if (described.length === 0) return false;
    const first = described[0];
    search.candidatesByPv.set(multipv, {
      multipv: raw.multipv,
      uci: first.uci,
      san: first.san,
      from: first.from,
      to: first.to,
      ...(first.promotion ? { promotion: first.promotion } : {}),
      pvUci: described.map((step) => step.uci),
      pvSan: described.map((step) => step.san),
      score: raw.score,
      depth: raw.depth,
      ...(raw.nodes !== undefined ? { nodes: raw.nodes } : {}),
    });
    search.describedFrom.set(multipv, raw);
    return true;
  }

  private materializeCandidates(search: ActiveSearch): CandidateLine[] {
    for (const multipv of search.rawByPv.keys()) {
      this.describeSlot(search, multipv);
    }
    return sortCandidates(search.candidatesByPv);
  }

  private failPending(error: Error): void {
    if (this.waitToken) {
      const token = this.waitToken;
      this.waitToken = null;
      clearTimeout(token.timer);
      token.reject(error);
    }
    if (this.activeSearch) {
      const search = this.activeSearch;
      search.cancelled = true;
      this.activeSearch = null;
      search.cleanup();
      search.reject(error);
    }
  }

  private failEngine(error: Error): void {
    this.failure ??= error;
    this.isReady = false;
    this.failPending(this.failure);
    if (!this.isTerminated) {
      this.isTerminated = true;
      this.worker.onmessage = null;
      if ("onerror" in this.worker) this.worker.onerror = null;
      this.worker.terminate();
    }
  }
}

function sortCandidates(
  byPv: Map<number, CandidateLine>,
): CandidateLine[] {
  return [...byPv.values()].sort((a, b) => a.multipv - b.multipv);
}

function mergeCandidates(
  deepCandidates: CandidateLine[],
  previous: CandidateLine[],
): CandidateLine[] {
  if (!deepCandidates.length) return previous;
  const merged: CandidateLine[] = deepCandidates.map((cand, idx) => ({
    ...cand,
    multipv: idx + 1,
  }));
  const seen = new Set(merged.map((c) => c.uci));
  for (const cand of previous) {
    if (!seen.has(cand.uci)) {
      seen.add(cand.uci);
      merged.push({ ...cand, multipv: merged.length + 1 });
    }
  }
  return merged;
}

export interface QueuedTaskOptions {
  priority?: number;
  signal?: AbortSignal;
}

interface QueueEntry<T> {
  id: number;
  priority: number;
  run: (signal: AbortSignal) => Promise<T>;
  signal?: AbortSignal;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
  settled: boolean;
  preempted: boolean;
  activeController: AbortController | null;
  onExternalAbort?: () => void;
}

/**
 * Priority analysis queue: higher-priority live analysis (priority >= 100)
 * preempts background tasks (e.g. game review at priority 10) and automatically
 * resumes preempted tasks once live work finishes.
 */
export class AnalysisQueue {
  private readonly engine: Pick<UciEngineController, "stop">;
  private readonly waiting: QueueEntry<unknown>[] = [];
  private active: QueueEntry<unknown> | null = null;
  private liveMode = false;
  private closed = false;
  private seq = 0;

  constructor(engine: Pick<UciEngineController, "stop">) {
    this.engine = engine;
  }

  setLiveMode(active: boolean): void {
    this.liveMode = active;
    if (this.liveMode && this.active && this.active.priority < 100) {
      this.preemptActive();
    }
    this.pump();
  }

  enqueue<T>(
    taskFn: (signal: AbortSignal) => Promise<T>,
    options: QueuedTaskOptions = {},
  ): Promise<T> {
    if (this.closed) {
      return Promise.reject(new Error("Analysis queue is closed."));
    }
    if (options.signal?.aborted) {
      return Promise.reject(createAbortError("Analysis cancelled"));
    }

    const priority = options.priority ?? 10;
    return new Promise<T>((resolve, reject) => {
      const entry: QueueEntry<T> = {
        id: ++this.seq,
        priority,
        run: taskFn,
        signal: options.signal,
        resolve,
        reject,
        settled: false,
        preempted: false,
        activeController: null,
      };

      const onExternalAbort = () => {
        if (entry.settled) return;
        entry.settled = true;
        entry.signal?.removeEventListener("abort", onExternalAbort);
        const idx = this.waiting.indexOf(entry as QueueEntry<unknown>);
        if (idx >= 0) this.waiting.splice(idx, 1);
        if (this.active === entry) {
          entry.activeController?.abort();
          this.engine.stop();
          this.active = null;
        }
        entry.reject(createAbortError("Analysis cancelled"));
        this.pump();
      };

      entry.onExternalAbort = onExternalAbort;
      options.signal?.addEventListener("abort", onExternalAbort, { once: true });

      this.waiting.push(entry as QueueEntry<unknown>);
      if (this.active && priority > this.active.priority) {
        this.preemptActive();
      }
      this.pump();
    });
  }

  close(): void {
    this.closed = true;
    const all: QueueEntry<unknown>[] = [
      ...this.waiting,
      ...(this.active ? [this.active] : []),
    ];
    this.waiting.length = 0;
    if (this.active) {
      this.active.activeController?.abort();
      this.active = null;
    }
    this.engine.stop();
    const err = new Error("Analysis queue closed.");
    for (const entry of all) {
      if (!entry.settled) {
        entry.settled = true;
        if (entry.onExternalAbort) {
          entry.signal?.removeEventListener("abort", entry.onExternalAbort);
        }
        entry.reject(err);
      }
    }
  }

  private preemptActive(): void {
    const current = this.active;
    if (!current || current.settled) return;
    current.preempted = true;
    current.activeController?.abort();
    current.activeController = null;
    this.active = null;
    this.engine.stop();
    this.waiting.push(current);
  }

  private pump(): void {
    if (this.closed || this.active || this.waiting.length === 0) return;

    this.waiting.sort((a, b) => b.priority - a.priority || a.id - b.id);
    const nextIdx = this.waiting.findIndex(
      (entry) => !this.liveMode || entry.priority >= 100,
    );
    if (nextIdx < 0) return;

    const entry = this.waiting.splice(nextIdx, 1)[0];
    if (entry.settled) {
      this.pump();
      return;
    }

    entry.preempted = false;
    const controller = new AbortController();
    entry.activeController = controller;
    this.active = entry;

    void entry
      .run(controller.signal)
      .then((result) => {
        if (entry.preempted || entry.settled) return;
        entry.settled = true;
        if (entry.onExternalAbort) {
          entry.signal?.removeEventListener("abort", entry.onExternalAbort);
        }
        if (this.active === entry) {
          this.active = null;
        }
        entry.resolve(result);
        this.pump();
      })
      .catch((error: unknown) => {
        if (entry.preempted || entry.settled) {
          this.pump();
          return;
        }
        entry.settled = true;
        if (entry.onExternalAbort) {
          entry.signal?.removeEventListener("abort", entry.onExternalAbort);
        }
        if (this.active === entry) {
          this.active = null;
        }
        entry.reject(
          error instanceof Error ? error : new Error(String(error)),
        );
        this.pump();
      });
  }
}

export { uciOf };
