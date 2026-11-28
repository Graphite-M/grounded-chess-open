// Export private anonymous features. Modes: legal, january, november, fresh.
import fs from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { createRequire } from "node:module";
import { loadPolicy } from "../../../apps/web/src/policy/model.mjs";
import {
  encodePosition,
  moveIndex,
} from "../../../apps/web/src/policy/encoding.mjs";
import { decodeTraits } from "../../../apps/web/src/policy/traits.mjs";
import { sketchPosition } from "../../../apps/web/src/policy/context.mjs";
import {
  shortlist,
  childEvaluator,
} from "../../../apps/web/src/policy/shortlist.mjs";
import { LemChessLite } from "../../../apps/web/src/r9/rdzen.ts";
import { fitMemory, observation, inputs } from "./features.mjs";

const require = createRequire(
  new URL("../../../apps/web/package.json", import.meta.url),
);
const { Chess } = require("chess.js");
const tf = require("@tensorflow/tfjs");
require("@tensorflow/tfjs-backend-wasm").setThreadsCount(1);
await tf.setBackend("wasm");
const readAsset = (n) =>
  fs.readFileSync(new URL("../../../apps/web/public/" + n, import.meta.url));
const model = loadPolicy(
  JSON.parse(readAsset("policy/human-v1.json")),
  Uint8Array.from(readAsset("policy/human-v1.bin")).buffer,
);
const [dir, out, mode, shard = "0", shards = "1", end] = process.argv.slice(2);
const read = (n) => JSON.parse(fs.readFileSync(path.join(dir, n)));
const cohort = read(mode === "january" ? "screen.json" : "cohort.json");
fs.mkdirSync(out, { recursive: true });
let lines = [];
const engine =
  mode === "fresh"
    ? await LemChessLite.load(
        Uint8Array.from(readAsset("r9/lem-chess-lite.wasm")).buffer,
        { now: () => performance.now(), emit: (s) => lines.push(s) },
      )
    : null;
function command(s) {
  lines = [];
  engine.command(s);
  return lines;
}
function candidates(r) {
  const board = new Chess(r.fen);
  const position = "position startpos moves " + r.history.join(" ");
  command("ucinewgame");
  command(position);
  const root = command("go movetime 100");
  const anchor = root.find((s) => s.startsWith("bestmove "))?.split(" ")[1];
  if (!anchor) throw Error("Missing R9 anchor");
  const cp = root
    .filter((s) => s.startsWith("info depth "))
    .at(-1)
    ?.includes("score cp ");
  return cp
    ? shortlist(board, anchor, childEvaluator(command, position))
    : [anchor];
}
function fit(p, i) {
  const f = read("private-" + i + ".json");
  const coeff = decodeTraits(f.style.coefficients);
  if (!coeff) throw Error("Missing shipped profile");
  return {
    vector: f.vector,
    coeff,
    memory: fitMemory(p.styleRows, p.rating, model),
  };
}
const quant = (v) => Math.max(-32767, Math.min(32767, Math.round(v * 256)));
function packPlayer(p, i, fits) {
  const cached =
    mode === "january"
      ? read("context-cache-" + i + ".json")
      : mode === "november"
        ? read("width-" + i + ".json")
        : null;
  if (mode === "january" && !p.test.every((r, k) => r.uci === cached[k].target))
    throw Error("Mismatched development pair");
  return p.test.map((r, k) => {
    const row = encodePosition(r.fen, r.prev, p.rating);
    const general = model.scores(row, model.unknown);
    const o = observation(r, p.rating, general, row);
    const labels = o.moves.map((m) => m.lan);
    const limited =
      mode === "fresh"
        ? candidates(r)
        : mode === "january"
          ? (cached?.[k].options ?? [])
          : mode === "november"
            ? cached[k].lists.narrow
            : [];
    const selected =
      mode === "fresh"
        ? limited
        : [
            ...new Set([
              ...limited,
              ...o.byProb.slice(0, 8).map((j) => labels[j]),
            ]),
          ];
    const ix = selected.map((m) => labels.indexOf(m));
    if (ix.some((j) => j < 0)) throw Error("Illegal shortlist");
    const recent = r.prev.at(-1);
    const last = recent ? moveIndex(recent, o.black) : -1;
    const sketch = sketchPosition(row);
    const released = [];
    const profiles = fits.map((f) => {
      const logits = model.scores(row, f.vector);
      const feats = ix.map((idx) => inputs(o, idx, f, logits, sketch, last));
      const hi = Math.max(...feats.map((m) => m.base));
      released.push(feats.findIndex((m) => m.base === hi));
      return feats.map((m) => [quant(m.base - hi), ...m.x.map(quant)]);
    });
    return {
      y: selected.indexOf(r.uci),
      count: limited.length,
      moves: selected,
      p: profiles,
      released,
      generic: ix.map((j) => quant(o.lp[j])),
      ply: r.history.length + 1,
    };
  });
}
for (
  let pair = Number(shard);
  pair < Math.min(cohort.length / 2, end ? Number(end) : Infinity);
  pair += Number(shards)
) {
  const file = path.join(out, "pair-" + pair + ".json.gz");
  if (fs.existsSync(file)) continue;
  const first = pair * 2,
    players = cohort.slice(first, first + 2),
    fits = players.map((p, j) => fit(p, first + j));
  const rows = players.flatMap((p, j) =>
    packPlayer(p, first + j, [fits[j], fits[j ^ 1]]),
  );
  fs.writeFileSync(
    file + ".partial",
    gzipSync(JSON.stringify(rows), { level: 3 }),
  );
  fs.renameSync(file + ".partial", file);
  if (pair % 10 === 0) console.log("Completed pair", pair);
}
