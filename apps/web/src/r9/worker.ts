import type { PolicyInput, PolicyDecision } from "../policy/types";
import { isMiddlegame } from "../policy/encoding.mjs";
import { TwinR9 } from "./twin.mjs";

type Mode = "A" | "B" | "General" | "Off" | "Personal";

interface SearchRequest {
  id: number;
  fen?: string;
  moves: string[];
  mode: Mode;
  weights?: number[];
  policy?: PolicyInput;
  timeMs: number;
}

interface IncomingMessage {
  type: "search";
  request: SearchRequest;
}

interface WorkerScope {
  onmessage: ((event: MessageEvent<IncomingMessage>) => void) | null;
  location: Location;
  postMessage(message: unknown): void;
}

const scope = globalThis as unknown as WorkerScope;
const queue: SearchRequest[] = [];
const output: string[] = [];
let engine: Awaited<ReturnType<typeof TwinR9.load>> | null = null;
let initialization: Promise<void> | null = null;
let loadError: string | null = null;
let processing = false;

const now = (): number => performance.now();
const post = (message: Record<string, unknown>): void => scope.postMessage(message);

function validRequest(value: unknown): value is SearchRequest {
  if (!value || typeof value !== "object") return false;
  const request = value as Partial<SearchRequest>;
  return (
    Number.isSafeInteger(request.id) &&
    Array.isArray(request.moves) &&
    request.moves.every((move) => typeof move === "string" && /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(move)) &&
    (!request.fen || (typeof request.fen === "string" && /^[a-zA-Z0-9/ -]+$/.test(request.fen))) &&
    ["A", "B", "General", "Off", "Personal"].includes(request.mode ?? "") &&
    Number.isInteger(request.timeMs) &&
    (request.timeMs ?? 0) >= 1 &&
    (request.timeMs ?? 101) <= 100 &&
    (request.weights === undefined ||
      (Array.isArray(request.weights) &&
        request.weights.length === 10 &&
        request.weights.every((weight) => Number.isFinite(weight) && Math.abs(weight) <= 20)))
  );
}

async function initialize(): Promise<void> {
  const assetBase = new URL(import.meta.env.BASE_URL, scope.location.origin);
  const [wasmResponse, tableResponse] = await Promise.all([
    fetch(new URL("r9/lem-chess-lite.wasm", assetBase)),
    fetch(new URL("r9/tablice.bin", assetBase)),
  ]);
  if (!wasmResponse.ok) {
    throw new Error("R9 engine could not be loaded.");
  }
  if (!tableResponse.ok) {
    throw new Error("R9 endgame tables could not be loaded.");
  }
  const [wasmBytes, tableBytes] = await Promise.all([
    wasmResponse.arrayBuffer(),
    tableResponse.arrayBuffer(),
  ]);
  engine = await TwinR9.load(wasmBytes, new Uint8Array(tableBytes), {
    now,
    emit: (line) => output.push(line),
  });
}

function positionCommand(request: SearchRequest): string {
  const start = request.fen
    ? "position fen " + request.fen
    : "position startpos";
  return request.moves.length > 0
    ? start + " moves " + request.moves.join(" ")
    : start;
}

function runSearch(request: SearchRequest, startedAt: number): string[] {
  if (!engine) {
    throw new Error(loadError ?? "R9 engine is not ready.");
  }
  output.length = 0;
  engine.command("ucinewgame");
  engine.command("setoption name TwinProfile value " + request.mode);
  engine.command(
    request.weights
      ? "setoption name TwinWeights value " + JSON.stringify(request.weights)
      : "setoption name TwinWeights value clear",
  );
  engine.command(positionCommand(request));
  const remainingMs = Math.max(1, Math.floor(request.timeMs - (now() - startedAt)));
  engine.command("go movetime " + String(remainingMs));
  return [...output];
}

async function drainQueue(): Promise<void> {
  if (processing) return;
  processing = true;
  try {
    if (!initialization) {
      initialization = initialize().catch((error: unknown) => {
        loadError = error instanceof Error ? error.message : "R9 engine failed to initialize.";
        throw error;
      });
    }
    await initialization;
    while (queue.length > 0) {
      const request = queue.shift()!;
      const startedAt = now();
      try {
        const lines = runSearch(request, startedAt);
        let policy: PolicyDecision | undefined;
        const input = request.policy;
        if (input && isMiddlegame(input.fen) && input.vector?.length === 64 && input.vector.every(Number.isFinite)) {
          try {
            const { selectPolicyMove } = await import("../policy/select");
            policy = await selectPolicyMove(input, positionCommand(request), lines, request.moves, (cmd) => {
              output.length = 0;
              engine!.command(cmd);
              return [...output];
            });
          } catch {
            // A missing optional model must not prevent an ordinary legal R9 reply.
          }
        }
        post({
          type: "result",
          id: request.id,
          lines,
          policy,
          elapsedMs: Math.max(0, now() - startedAt),
        });
      } catch (error) {
        post({
          type: "error",
          id: request.id,
          message: error instanceof Error ? error.message : "R9 could not choose a move.",
        });
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "R9 engine failed to initialize.";
    while (queue.length > 0) {
      const request = queue.shift()!;
      post({ type: "error", id: request.id, message });
    }
  } finally {
    processing = false;
    if (queue.length > 0) void drainQueue();
  }
}

scope.onmessage = (event): void => {
  if (event.data?.type !== "search" || !validRequest(event.data.request)) {
    post({ type: "worker-error", message: "The R9 request is invalid." });
    return;
  }
  queue.push(event.data.request);
  void drainQueue();
};
