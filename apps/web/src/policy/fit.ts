import { resolveOpponentColor, type ParsedOpponentGame } from "@grounded-chess/chess-core";
import { encodePosition, isMiddlegame, moveIndex, sampleEvenly } from "./encoding.mjs";

export async function fitImportedPlayer(games: ParsedOpponentGame[], name: string, rating: number, signal: AbortSignal) {
  const eligible = games.flatMap(game => {
    const side = resolveOpponentColor(game, name);
    return game.moves.flatMap((m, index) => m.color === side && isMiddlegame(m.fenBefore) ? [{game, index}] : []);
  });
  const rows = sampleEvenly(eligible, 24).map(({game, index}) => {
    const m = game.moves[index];
    const prev = game.moves.slice(Math.max(0, index - 2), index).map(x => x.uci);
    return { ...encodePosition(m.fenBefore, prev, rating), label: moveIndex(m.uci, m.color === "b") };
  });
  if (!rows.length) return undefined;
  signal.throwIfAborted();
  const worker = new Worker(new URL("./fit-worker.ts", import.meta.url), {type:"module", name:"grounded-chess-fit"});
  try {
    const vector = await new Promise<number[]>((resolve, reject) => {
      const abort = () => reject(new DOMException("Import cancelled", "AbortError"));
      signal.addEventListener("abort", abort, {once:true});
      worker.onmessage = event => {
        signal.removeEventListener("abort", abort);
        const value = event.data.vector;
        if (Array.isArray(value) && value.length === 64 && value.every(Number.isFinite)) resolve(value);
        else reject(new Error("Player-style fitting unavailable"));
      };
      worker.onerror = () => { signal.removeEventListener("abort", abort); reject(new Error("Player-style fitting unavailable")); };
      worker.postMessage(rows);
    });
    return {version: 1 as const, vector, examples: rows.length};
  } finally { worker.terminate(); }
}
