// node evaluate.mjs private-directory [shard] [number-of-shards]
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { loadPolicy } from "../../../apps/web/src/policy/model.mjs";
import {
  encodePosition,
  preferredMove,
} from "../../../apps/web/src/policy/encoding.mjs";
import {
  chooseWithStyle,
  decodeTraits,
} from "../../../apps/web/src/policy/traits.mjs";
import { childEvaluator } from "../../../apps/web/src/policy/shortlist.mjs";
import { adaptedVector } from "../colab/descriptor.mjs";
import { LemChessLite } from "../../../apps/web/src/r9/rdzen.ts";
import { compareLists } from "./lists.mjs";

const [directory, shard = "0", shards = "1"] = process.argv.slice(2);
const require = createRequire(
  new URL("../../../apps/web/package.json", import.meta.url),
);
const { Chess } = require("chess.js");
const tf = require("@tensorflow/tfjs");
require("@tensorflow/tfjs-backend-wasm").setThreadsCount(1);
await tf.setBackend("wasm");
const asset = (name) =>
  fs.readFileSync(new URL("../../../apps/web/public/" + name, import.meta.url));
const policy = loadPolicy(
  JSON.parse(asset("policy/human-v1.json")),
  Uint8Array.from(asset("policy/human-v1.bin")).buffer,
);
const adapter = JSON.parse(
  fs.readFileSync(new URL("../colab/weights.json", import.meta.url)),
);
const cohort = JSON.parse(fs.readFileSync(path.join(directory, "cohort.json")));
let lines = [];
const engine = await LemChessLite.load(
  Uint8Array.from(asset("r9/lem-chess-lite.wasm")).buffer,
  { now: () => performance.now(), emit: (s) => lines.push(s) },
);
function command(line) {
  lines = [];
  engine.command(line);
  return lines;
}
function fitted(i) {
  const fit = JSON.parse(
    fs.readFileSync(path.join(directory, "private-" + i + ".json")),
  );
  const coefficients = decodeTraits(fit.style.coefficients);
  if (!coefficients) throw Error("Missing v2 profile");
  return {
    coefficients,
    vector: fit.vector,
    adapted: adaptedVector(fit.vector, coefficients, adapter),
  };
}
function score(r, p, own, peer) {
  const board = new Chess(r.fen);
  const position = "position startpos moves " + r.history.join(" ");
  command("ucinewgame");
  command(position);
  const root = command("go movetime 100");
  const anchor = root.find((l) => l.startsWith("bestmove "))?.split(" ")[1];
  if (!board.moves({ verbose: true }).some((m) => m.lan === anchor))
    throw Error("Invalid root");
  const cp = root
    .filter((l) => l.startsWith("info depth "))
    .at(-1)
    ?.includes("score cp ");
  const lists = cp
    ? compareLists(board, anchor, childEvaluator(command, position))
    : { narrow: [anchor], sameTolerance: [anchor], wide: [anchor] };
  const row = encodePosition(r.fen, r.prev, p.rating);
  const black = board.turn() === "b";
  const picks = {};
  // Only the list changes. Evaluate a board/profile once for all lists.
  const logits = (v) => (lists.wide.length > 1 ? policy.scores(row, v) : null);
  const base = logits(policy.unknown);
  const scores = [
    logits(own.vector),
    logits(peer.vector),
    logits(own.adapted),
    logits(peer.adapted),
  ];
  for (const [key, moves] of Object.entries(lists)) {
    const select = (i, fit) =>
      moves.length === 1
        ? anchor
        : chooseWithStyle(moves, scores[i], row, black, fit.coefficients);
    picks[key] = {
      own: select(0, own),
      peer: select(1, peer),
      general: moves.length === 1 ? anchor : preferredMove(moves, base, black),
    };
    if (key !== "sameTolerance") {
      picks[key].colabOwn = select(2, own);
      picks[key].colabPeer = select(3, peer);
    }
  }
  return { anchor, lists, picks };
}
for (
  let pair = Number(shard);
  pair < cohort.length / 2;
  pair += Number(shards)
) {
  for (const i of [2 * pair, 2 * pair + 1]) {
    const p = cohort[i],
      own = fitted(i),
      peer = fitted(i ^ 1);
    const decisions = p.test.map((r) => score(r, p, own, peer));
    const target = path.join(directory, "width-" + i + ".json");
    fs.writeFileSync(target + ".tmp", JSON.stringify(decisions));
    fs.renameSync(target + ".tmp", target);
  }
  console.log("finished pair", pair);
}
