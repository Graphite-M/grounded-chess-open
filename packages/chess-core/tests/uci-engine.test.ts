import { DEFAULT_POSITION } from "chess.js";
import { describe, expect, it } from "vitest";
import { UciEngineController, type CandidateLine, type WorkerLike } from "../src/index.js";

/** Replays a fixed MultiPV search transcript for every `go`. */
class ScriptedSearchWorker implements WorkerLike {
  onmessage: ((event: { data: unknown }) => void) | null = null;

  constructor(private readonly transcript: string[]) {}

  postMessage(message: string): void {
    if (message === "uci") {
      queueMicrotask(() => this.onmessage?.({ data: "uciok" }));
    } else if (message === "isready") {
      queueMicrotask(() => this.onmessage?.({ data: "readyok" }));
    } else if (message.startsWith("go ")) {
      queueMicrotask(() => {
        for (const line of this.transcript) this.onmessage?.({ data: line });
      });
    }
  }

  terminate(): void {
    this.onmessage = null;
  }
}

class FailedInitWorker implements WorkerLike {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readonly messages: string[] = [];
  terminated = false;

  postMessage(message: string): void {
    this.messages.push(message);
    if (message === "uci") {
      queueMicrotask(() => this.onerror?.(new Error("WASM request blocked")));
    }
  }

  terminate(): void {
    this.terminated = true;
    this.onmessage = null;
  }
}

const TRANSCRIPT = [
  "info depth 1 multipv 1 score cp 20 nodes 30 pv d2d4",
  "info depth 1 multipv 2 score cp 15 nodes 30 pv e2e4",
  "info depth 2 multipv 1 score cp 35 nodes 90 pv e2e4 e7e5",
  "info depth 2 multipv 2 score cp 30 nodes 90 pv d2d4 d7d5",
  // A bound line at the same depth must not replace the exact score.
  "info depth 2 multipv 1 score cp 80 lowerbound nodes 95 pv g1f3",
  "info depth 3 multipv 1 score cp 33 nodes 400 pv e2e4 e7e5 g1f3",
  "info depth 3 multipv 2 score cp 28 nodes 400 pv d2d4 g8f6 c2c4",
  "bestmove e2e4 ponder e7e5",
];

function summary(candidates: CandidateLine[]) {
  return candidates.map((c) => ({
    multipv: c.multipv,
    uci: c.uci,
    pvSan: c.pvSan,
    score: c.score,
    depth: c.depth,
    nodes: c.nodes,
  }));
}

describe("UciEngineController candidate parsing", () => {
  it("returns the same final lines whether or not a live listener is attached", async () => {
    const quiet = new UciEngineController(new ScriptedSearchWorker(TRANSCRIPT));
    const live = new UciEngineController(new ScriptedSearchWorker(TRANSCRIPT));
    const progress: CandidateLine[][] = [];

    const quietResult = await quiet.analyze({ fen: DEFAULT_POSITION, depth: 3, multiPv: 2 });
    const liveResult = await live.analyze({
      fen: DEFAULT_POSITION,
      depth: 3,
      multiPv: 2,
      onProgress: (c) => progress.push(c),
    });

    expect(summary(quietResult.candidates)).toEqual(summary(liveResult.candidates));
    expect(summary(quietResult.candidates)).toEqual([
      {
        multipv: 1,
        uci: "e2e4",
        pvSan: ["e4", "e5", "Nf3"],
        score: { type: "cp", value: 33 },
        depth: 3,
        nodes: 400,
      },
      {
        multipv: 2,
        uci: "d2d4",
        pvSan: ["d4", "Nf6", "c4"],
        score: { type: "cp", value: 28 },
        depth: 3,
        nodes: 400,
      },
    ]);
    expect(quietResult.bestMove.uci).toBe("e2e4");
    expect(quietResult.depth).toBe(3);
    // One progress update per accepted info line (the bound line is rejected).
    expect(progress).toHaveLength(6);
    expect(progress[2][0].uci).toBe("e2e4");
    quiet.terminate();
    live.terminate();
  });

  it("converts only the first moves of each line when pvLength is set, with identical scores", async () => {
    const full = new UciEngineController(new ScriptedSearchWorker(TRANSCRIPT));
    const short = new UciEngineController(new ScriptedSearchWorker(TRANSCRIPT));
    const fullResult = await full.analyze({ fen: DEFAULT_POSITION, depth: 3, multiPv: 2 });
    const shortResult = await short.analyze({ fen: DEFAULT_POSITION, depth: 3, multiPv: 2, pvLength: 1 });
    expect(shortResult.candidates.map((c) => c.pvSan)).toEqual([["e4"], ["d4"]]);
    expect(shortResult.candidates.map((c) => [c.uci, c.score, c.depth])).toEqual(
      fullResult.candidates.map((c) => [c.uci, c.score, c.depth]),
    );
    full.terminate();
    short.terminate();
  });

  it("makes a failed worker startup terminal and rejects later analyses immediately", async () => {
    const worker = new FailedInitWorker();
    const engine = new UciEngineController(worker);

    await expect(engine.analyze({ fen: DEFAULT_POSITION })).rejects.toThrow(
      "WASM request blocked",
    );
    expect(engine.failed?.message).toBe("WASM request blocked");
    expect(worker.terminated).toBe(true);

    const messageCountAfterFailure = worker.messages.length;
    await expect(engine.analyze({ fen: DEFAULT_POSITION })).rejects.toThrow(
      "WASM request blocked",
    );
    expect(worker.messages).toHaveLength(messageCountAfterFailure);
  });
});
