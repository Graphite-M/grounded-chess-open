/**
 * Loader for the LEM Chess Lite WebAssembly engine, shared by the browser worker and the Node adapter.
 * The engine speaks UCI: one text line in, text lines out through `host.emit`.
 * A search runs to completion inside `command`, so limits must be given with `go` (movetime, depth or nodes).
 */

export interface EngineHost {
  /** Receives one output line, without a trailing newline. */
  emit(line: string): void;
  /** Milliseconds from a monotonic clock. */
  now(): number;
}

interface EngineExports {
  memory: WebAssembly.Memory;
  lcl_alloc(length: number): number;
  lcl_free(pointer: number, length: number): void;
  lcl_command(pointer: number, length: number): number;
}

function isEngineExports(value: WebAssembly.Exports): value is WebAssembly.Exports & EngineExports {
  return (
    value.memory instanceof WebAssembly.Memory &&
    typeof value.lcl_alloc === "function" &&
    typeof value.lcl_free === "function" &&
    typeof value.lcl_command === "function"
  );
}

export class LemChessLite {
  private readonly module: WebAssembly.Module;
  private readonly host: EngineHost;
  private readonly encoder = new TextEncoder();
  private readonly decoder = new TextDecoder();
  private exports: EngineExports;

  private constructor(module: WebAssembly.Module, host: EngineHost) {
    this.module = module;
    this.host = host;
    this.exports = this.instantiate();
  }

  static async load(bytes: BufferSource, host: EngineHost): Promise<LemChessLite> {
    const module = await WebAssembly.compile(bytes);
    return new LemChessLite(module, host);
  }

  /** Runs one UCI line. Returns false after `quit`. */
  command(line: string): boolean {
    const text = line.trim();
    if (text.length === 0) return true;
    const bytes = this.encoder.encode(text);
    const exports = this.exports;
    const pointer = exports.lcl_alloc(bytes.length);
    try {
      new Uint8Array(exports.memory.buffer, pointer, bytes.length).set(bytes);
      const status = exports.lcl_command(pointer, bytes.length);
      if (status === -1) this.host.emit("info string command ignored: not valid UTF-8");
      exports.lcl_free(pointer, bytes.length);
      return status !== 0;
    } catch (error) {
      // A trap leaves the instance in an unknown state: report it, start a fresh one and
      // release a client that is waiting for a move.
      const reason = error instanceof Error ? error.message : String(error);
      this.host.emit(`info string engine fault (${reason}); engine restarted`);
      this.exports = this.instantiate();
      if (text === "go" || text.startsWith("go ")) this.host.emit("bestmove 0000");
      return true;
    }
  }

  private instantiate(): EngineExports {
    const instance = new WebAssembly.Instance(this.module, {
      host: {
        now_ms: (): number => this.host.now(),
        emit: (pointer: number, length: number): void => {
          const view = new Uint8Array(this.exports.memory.buffer, pointer, length);
          this.host.emit(this.decoder.decode(view));
        },
      },
    });
    if (!isEngineExports(instance.exports)) {
      throw new Error("The WebAssembly file is not a LEM Chess Lite engine (missing exports).");
    }
    return instance.exports;
  }
}
