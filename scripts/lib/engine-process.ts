/**
 * Stockfish processes for offline scripts: the shipped WASM build (run under Node) or the
 * native binary, one UCI process per role, fixed depth, hash cleared before every search
 * so each search is independent and deterministic; identical requests are cached.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  UciEngineController,
  type AnalysisResult,
  type AnalyzeOptions,
  type WorkerLike,
} from "../../packages/chess-core/src/index.ts";

export type EngineKind = "wasm" | "native";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const WASM_SOURCE_DIR = join(REPO_ROOT, "apps/web/public/stockfish");
const WASM_BASENAME = "stockfish-19-lite-single";
/** The native Stockfish 19 binary: $STOCKFISH_BIN, or Homebrew's default path on macOS. */
const NATIVE_STOCKFISH = process.env.STOCKFISH_BIN ?? "/opt/homebrew/bin/stockfish";

export interface EngineSpec {
  kind: EngineKind;
  command: string;
  args: string[];
  binaryPath: string;
  binarySha256: string;
}

export function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export function prepareEngineSpec(kind: EngineKind): EngineSpec {
  if (kind === "native") {
    if (!existsSync(NATIVE_STOCKFISH)) throw new Error(`Native Stockfish not found at ${NATIVE_STOCKFISH}`);
    const real = realpathSync(NATIVE_STOCKFISH);
    return { kind, command: NATIVE_STOCKFISH, args: [], binaryPath: real, binarySha256: sha256File(real) };
  }
  // apps/web is an ES-module package, so the CommonJS engine wrapper runs from a plain copy.
  const dir = mkdtempSync(join(tmpdir(), "stockfish-wasm-"));
  for (const ext of [".js", ".wasm"]) {
    copyFileSync(join(WASM_SOURCE_DIR, `${WASM_BASENAME}${ext}`), join(dir, `${WASM_BASENAME}${ext}`));
  }
  const wasmPath = join(WASM_SOURCE_DIR, `${WASM_BASENAME}.wasm`);
  return {
    kind,
    command: process.execPath,
    args: [join(dir, `${WASM_BASENAME}.js`)],
    binaryPath: wasmPath,
    binarySha256: sha256File(wasmPath),
  };
}

export interface SearchTiming {
  depth: number;
  multiPv: number;
  elapsedMs: number;
}

export class DeterministicEngine {
  private readonly controller: UciEngineController;
  private readonly send: (command: string) => void;
  private readonly kill: () => void;
  private readonly cache = new Map<string, Promise<AnalysisResult>>();
  private chain: Promise<unknown> = Promise.resolve();
  readonly timings: SearchTiming[] = [];

  private constructor(controller: UciEngineController, send: (c: string) => void, kill: () => void) {
    this.controller = controller;
    this.send = send;
    this.kill = kill;
  }

  static async start(spec: EngineSpec): Promise<DeterministicEngine> {
    const proc = spawn(spec.command, spec.args, { stdio: ["pipe", "pipe", "pipe"] });
    const adapter: WorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage(message: string) {
        proc.stdin.write(`${message}\n`);
      },
      terminate() {
        proc.kill();
      },
    };
    let buffer = "";
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      let idx: number;
      while ((idx = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (line) adapter.onmessage?.({ data: line });
      }
    });
    proc.on("error", (err) => adapter.onerror?.(err));
    proc.on("exit", (code, signal) => {
      if (code !== 0 && signal !== "SIGTERM") {
        adapter.onerror?.(new Error(`Engine process exited (code ${code}, signal ${signal})`));
      }
    });
    const controller = new UciEngineController(adapter);
    await controller.init(30_000);
    return new DeterministicEngine(controller, (c) => adapter.postMessage(c), () => controller.terminate());
  }

  /** Fixed-depth search; identical requests return the identical (cached) result. */
  analyze(options: AnalyzeOptions): Promise<AnalysisResult> {
    if (typeof options.depth !== "number") {
      throw new Error("Benchmark searches must use a fixed depth.");
    }
    const multiPv = options.multiPv ?? 1;
    const pvLength = options.pvLength;
    const key = `${options.fen}|d${options.depth}|m${multiPv}|p${pvLength ?? "all"}`;
    const cached = this.cache.get(key);
    if (cached) return cached;
    const depth = options.depth;
    const run = this.chain.then(() => this.freshSearch(options.fen, depth, multiPv, pvLength));
    this.chain = run.catch(() => undefined);
    this.cache.set(key, run);
    return run;
  }

  /** Uncached search from a cleared hash; used for timing. */
  timedSearch(fen: string, depth: number, multiPv: number, pvLength?: number): Promise<AnalysisResult> {
    const run = this.chain.then(() => this.freshSearch(fen, depth, multiPv, pvLength));
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async freshSearch(
    fen: string,
    depth: number,
    multiPv: number,
    pvLength: number | undefined,
  ): Promise<AnalysisResult> {
    this.send("setoption name Clear Hash");
    const started = performance.now();
    const result = await this.controller.analyze({ fen, depth, multiPv, pvLength });
    this.timings.push({ depth, multiPv, elapsedMs: performance.now() - started });
    return result;
  }

  clearCache(): void {
    this.cache.clear();
  }

  close(): void {
    this.kill();
  }
}

