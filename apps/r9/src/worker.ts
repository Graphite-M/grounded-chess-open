/**
 * Browser entry point: a classic Web Worker that speaks UCI over postMessage, so it can replace
 * another UCI worker file. The .wasm file must sit next to this script.
 */
import { TwinR9 as LemChessLite } from "./twin.mjs";

declare const self: DedicatedWorkerGlobalScope;

const WASM_FILE = "lem-chess-lite.wasm";

let engine: LemChessLite | null = null;
let failed = false;
const pending: string[] = [];

function post(line: string): void {
  self.postMessage(line);
}

function run(line: string): void {
  if (engine === null) return;
  if (!engine.command(line)) self.close();
}

self.onmessage = (event: MessageEvent<unknown>): void => {
  if (typeof event.data !== "string") return;
  for (const line of event.data.split("\n")) {
    if (failed) {
      if (line.trim().startsWith("go")) post("bestmove 0000");
      continue;
    }
    if (engine === null) pending.push(line);
    else run(line);
  }
};

async function start(): Promise<void> {
  const response = await fetch(new URL(WASM_FILE, self.location.href));
  if (!response.ok) throw new Error(`${WASM_FILE}: HTTP ${response.status}`);
  engine = await LemChessLite.load(await response.arrayBuffer(), {
    emit: post,
    now: () => performance.now(),
  });
  for (const line of pending.splice(0)) run(line);
}

start().catch((error: unknown) => {
  failed = true;
  post(`info string engine failed to load: ${error instanceof Error ? error.message : String(error)}`);
  for (const line of pending.splice(0)) {
    if (line.trim().startsWith("go")) post("bestmove 0000");
  }
});
