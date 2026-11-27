import type { PolicyInput, PolicyDecision } from "../policy/types";

export type R9ProfileMode = "A" | "B" | "General" | "Off" | "Personal";

export interface R9SearchRequest {
  /** Base FEN. When omitted, moves are replayed from the normal starting position. */
  fen?: string;
  /** UCI moves after fen, or the full game from the initial position when fen is omitted. */
  moves: readonly string[];
  mode?: R9ProfileMode;
  weights?: readonly number[];
  policy?: PolicyInput;
  timeMs?: number;
  signal?: AbortSignal;
}

export interface R9ProofChoice {
  move: string;
  san: string;
  plies: number | null;
}

export interface R9Proof {
  kind: "q" | "r";
  strong: "w" | "b";
  plies: number | null;
  terminal: "mate" | "stalemate" | "fifty" | null;
  selected: string | null;
  choices: R9ProofChoice[];
  active?: string;
  equivalent?: number;
  profiles?: Record<string, string>;
}

export interface R9Score {
  type: "cp" | "mate";
  value: number;
  perspective: "side-to-move";
  depth: number;
  nodes?: number;
  pv: string[];
}

export interface R9CompletedCandidate {
  depth: number;
  uci: string;
  score: Pick<R9Score, "type" | "value">;
  nodes?: number;
  pv: string[];
}

export interface R9SearchResult {
  /** R9's unmodified final bestmove. */
  uci: string;
  policy?: PolicyDecision;
  elapsedMs: number;
  mode: R9ProfileMode;
  proof?: R9Proof;
  scoreInfo?: R9Score;
  /** Unique root moves, ordered by the depth of their most recent completed PV. */
  completedCandidates: R9CompletedCandidate[];
}

interface WorkerResultMessage {
  type: "result";
  id: number;
  lines: string[];
  policy?: PolicyDecision;
  elapsedMs: number;
}

interface SearchErrorMessage {
  type: "error";
  id: number;
  message: string;
}

interface WorkerErrorMessage {
  type: "worker-error";
  id?: number;
  message: string;
}

type WorkerMessage = WorkerResultMessage | SearchErrorMessage | WorkerErrorMessage;

interface PendingSearch {
  id: number;
  request: R9SearchRequest;
  resolve(result: R9SearchResult): void;
  reject(error: Error): void;
  abortListener?: () => void;
  settled: boolean;
}

const MAX_THINK_TIME_MS = 100;

function scoreFromUciLine(line: string): R9Score | undefined {
  const depthMatch = /(?:^|\s)depth (\d+)/.exec(line);
  const scoreMatch = /(?:^|\s)score (cp|mate) (-?\d+)/.exec(line);
  const pvMatch = /(?:^|\s)pv (.+)$/.exec(line);
  if (!depthMatch || !scoreMatch || !pvMatch) return undefined;
  const nodesMatch = /(?:^|\s)nodes (\d+)/.exec(line);
  return {
    depth: Number(depthMatch[1]),
    type: scoreMatch[1] as "cp" | "mate",
    value: Number(scoreMatch[2]),
    ...(nodesMatch ? { nodes: Number(nodesMatch[1]) } : {}),
    perspective: "side-to-move",
    pv: pvMatch[1].trim().split(/\s+/),
  };
}

function parseProof(lines: readonly string[]): R9Proof | undefined {
  const line = lines.find((value) => value.startsWith("info string proof "));
  if (!line) return undefined;
  try {
    return JSON.parse(line.slice("info string proof ".length)) as R9Proof;
  } catch {
    return undefined;
  }
}

function completedCandidates(lines: readonly string[]): R9CompletedCandidate[] {
  const mostRecentByMove = new Map<string, R9CompletedCandidate>();
  for (const line of lines) {
    const score = scoreFromUciLine(line);
    if (!score || score.pv.length === 0) continue;
    const uci = score.pv[0];
    mostRecentByMove.delete(uci);
    mostRecentByMove.set(uci, {
      depth: score.depth,
      uci,
      score: { type: score.type, value: score.value },
      ...(score.nodes === undefined ? {} : { nodes: score.nodes }),
      pv: score.pv,
    });
  }
  return [...mostRecentByMove.values()];
}

export class R9Opponent {
  private worker: Worker;
  private readonly pending = new Map<number, PendingSearch>();
  private nextId = 1;
  private disposed = false;

  constructor() {
    this.worker = this.createWorker();
  }

  search(request: R9SearchRequest): Promise<R9SearchResult> {
    if (this.disposed) return Promise.reject(new Error("R9 worker has been disposed."));
    if (request.signal?.aborted) {
      return Promise.reject(new DOMException("R9 move cancelled.", "AbortError"));
    }

    const timeMs = request.timeMs ?? MAX_THINK_TIME_MS;
    if (!Number.isInteger(timeMs) || timeMs < 1 || timeMs > MAX_THINK_TIME_MS) {
      return Promise.reject(new Error("R9 think time must be between 1 and 100 ms."));
    }
    if (
      request.weights &&
      (request.weights.length !== 10 ||
        request.weights.some((weight) => !Number.isFinite(weight) || Math.abs(weight) > 20))
    ) {
      return Promise.reject(new Error("The R9 player profile is invalid."));
    }

    const id = this.nextId++;
    return new Promise<R9SearchResult>((resolve, reject) => {
      const pending: PendingSearch = { id, request, resolve, reject, settled: false };
      if (request.signal) {
        pending.abortListener = () => {
          if (pending.settled) return;
          pending.settled = true;
          this.finish(pending);
          pending.reject(new DOMException("R9 move cancelled.", "AbortError"));
          this.restartWorker();
        };
        request.signal.addEventListener("abort", pending.abortListener, { once: true });
      }
      this.pending.set(id, pending);
      this.postSearch(pending);
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.worker.removeEventListener("message", this.handleMessage);
    this.worker.removeEventListener("error", this.handleWorkerError);
    this.worker.removeEventListener("messageerror", this.handleMessageError);
    this.worker.terminate();
    for (const pending of this.pending.values()) {
      this.finish(pending);
      pending.reject(new Error("R9 worker has been disposed."));
    }
    this.pending.clear();
  }

  private handleMessage = (event: MessageEvent<WorkerMessage>): void => {
    const message = event.data;
    if (message.type === "worker-error") {
      for (const pending of this.pending.values()) {
        this.finish(pending);
        pending.reject(new Error(message.message));
      }
      this.pending.clear();
      this.restartWorker();
      return;
    }
    if (message.id === undefined) return;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.finish(pending);
    if (message.type === "error") {
      if (!pending.settled) {
        pending.settled = true;
        pending.reject(new Error(message.message));
      }
      this.restartWorker();
      return;
    }
    if (pending.settled) return;

    const bestMoveLine = message.lines.find((line) => line.startsWith("bestmove "));
    const uci = bestMoveLine?.split(/\s+/)[1];
    if (!uci || uci === "0000") {
      pending.settled = true;
      pending.reject(new Error("R9 did not return a legal move."));
      return;
    }

    const scoreLines = message.lines.filter((line) => line.startsWith("info depth "));
    const lastScore = scoreLines.at(-1);
    const proof = parseProof(message.lines);
    const mode = pending.request.mode ?? "General";
    pending.settled = true;
    pending.resolve({
      uci,
      elapsedMs: message.elapsedMs,
      policy: message.policy,
      mode,
      ...(proof ? { proof } : {}),
      ...(lastScore && scoreFromUciLine(lastScore)
        ? { scoreInfo: scoreFromUciLine(lastScore) }
        : {}),
      completedCandidates: completedCandidates(scoreLines),
    });
  };

  private handleWorkerError = (event: ErrorEvent): void => {
    this.rejectAll(
      event.message ||
        (event.filename
          ? "The R9 worker failed at " + event.filename + ":" + event.lineno + "."
          : "The R9 worker failed."),
    );
    this.restartWorker();
  };

  private handleMessageError = (): void => {
    this.rejectAll("The R9 worker returned an unreadable response.");
    this.restartWorker();
  };

  private rejectAll(message: string): void {
    for (const pending of this.pending.values()) {
      this.finish(pending);
      if (!pending.settled) {
        pending.settled = true;
        pending.reject(new Error(message));
      }
    }
    this.pending.clear();
  }

  private finish(pending: PendingSearch): void {
    this.pending.delete(pending.id);
    if (pending.abortListener) {
      pending.request.signal?.removeEventListener("abort", pending.abortListener);
    }
  }

  private createWorker(): Worker {
    const worker = new Worker(new URL("./worker.ts", import.meta.url), {
      type: "module",
      name: "grounded-chess-r9",
    });
    worker.addEventListener("message", this.handleMessage);
    worker.addEventListener("error", this.handleWorkerError);
    worker.addEventListener("messageerror", this.handleMessageError);
    return worker;
  }

  private removeWorkerListeners(worker: Worker): void {
    worker.removeEventListener("message", this.handleMessage);
    worker.removeEventListener("error", this.handleWorkerError);
    worker.removeEventListener("messageerror", this.handleMessageError);
  }

  private postSearch(pending: PendingSearch): void {
    const { request, id } = pending;
    this.worker.postMessage({
      type: "search",
      request: {
        id,
        fen: request.fen,
        moves: [...request.moves],
        mode: request.mode ?? "General",
        weights: request.weights ? [...request.weights] : undefined,
        policy: request.policy,
        timeMs: request.timeMs ?? MAX_THINK_TIME_MS,
      },
    });
  }

  private restartWorker(): void {
    if (this.disposed) return;
    this.removeWorkerListeners(this.worker);
    this.worker.terminate();
    this.worker = this.createWorker();
    for (const pending of this.pending.values()) {
      if (!pending.settled) this.postSearch(pending);
    }
  }
}
