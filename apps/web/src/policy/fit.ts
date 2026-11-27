import {
  resolveOpponentColor,
  type OpponentTwinProfile,
  type ParsedOpponentGame,
} from "@grounded-chess/chess-core";
import {
  encodePosition,
  isMiddlegame,
  moveIndex,
  sampleEvenly,
} from "./encoding.mjs";
import {
  STYLE_SAMPLE_LIMIT,
  decodeTraits,
  type StyleRecord,
} from "./traits.mjs";

export async function fitImportedPlayer(
  games: ParsedOpponentGame[],
  name: string,
  rating: number,
  signal: AbortSignal,
) {
  const eligible = games.flatMap((game) => {
    const side = resolveOpponentColor(game, name);
    return game.moves.flatMap((move, index) =>
      move.color === side && isMiddlegame(move.fenBefore)
        ? [{ game, index }]
        : [],
    );
  });
  if (!eligible.length) return undefined;
  function record({
    game,
    index,
  }: {
    game: ParsedOpponentGame;
    index: number;
  }): StyleRecord {
    const move = game.moves[index];
    const prev = game.moves
      .slice(Math.max(0, index - 2), index)
      .map((x) => x.uci);
    return { fen: move.fenBefore, uci: move.uci, prev };
  }
  const rows = sampleEvenly(eligible, 24)
    .map(record)
    .map(({ fen, prev, uci }) => ({
      ...encodePosition(fen, prev, rating),
      label: moveIndex(uci, fen.split(" ")[1] === "b"),
    }));
  const styleRows = sampleEvenly(eligible, STYLE_SAMPLE_LIMIT).map(record);
  signal.throwIfAborted();
  const worker = new Worker(new URL("./fit-worker.ts", import.meta.url), {
    type: "module",
    name: "grounded-chess-fit",
  });
  try {
    return await new Promise<NonNullable<OpponentTwinProfile["movePolicy"]>>(
      (resolve, reject) => {
        const abort = () =>
          reject(new DOMException("Import cancelled", "AbortError"));
        signal.addEventListener("abort", abort, { once: true });
        worker.onmessage = ({ data }) => {
          signal.removeEventListener("abort", abort);
          const { vector, traits } = data;
          if (
            !Array.isArray(vector) ||
            vector.length !== 64 ||
            !vector.every(Number.isFinite)
          ) {
            reject(new Error("Player-style fitting unavailable"));
          } else if (
            traits &&
            decodeTraits(traits.coefficients) &&
            Number.isInteger(traits.examples) &&
            traits.examples > 0 &&
            traits.examples <= styleRows.length
          ) {
            resolve({ version: 2, vector, examples: rows.length, traits });
          } else {
            resolve({ version: 1, vector, examples: rows.length });
          }
        };
        worker.onerror = () => {
          signal.removeEventListener("abort", abort);
          reject(new Error("Player-style fitting unavailable"));
        };
        worker.postMessage({ rows, styleRows, rating });
      },
    );
  } finally {
    worker.terminate();
  }
}
