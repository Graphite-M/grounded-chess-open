// Compare two history lengths on identical November development boards.
import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { createRequire } from "node:module";
import {
  encodePosition,
  moveIndex,
  sampleEvenly,
} from "../../../../apps/web/src/policy/encoding.mjs";
import { summarize, signature } from "./memory.mjs";

const [root, widthDir, weightsFile, shardArg = "0", strideArg = "1"] =
  process.argv.slice(2);
if (!weightsFile)
  throw Error(
    "Expected study directory, November cohort directory and frozen pattern weights",
  );
const json = (file) => JSON.parse(fs.readFileSync(file));
const zipped = (file) => JSON.parse(gunzipSync(fs.readFileSync(file)));
const { Chess } = createRequire(
  new URL("../../../../apps/web/package.json", import.meta.url),
)("chess.js");
const weights = json(weightsFile);
const cohort = json(path.join(widthDir, "cohort.json"));
const long = path.join(root, "long-development");
const output = path.join(root, "long-results");
fs.mkdirSync(output, { recursive: true });

function historicalPosition(record, rating) {
  const black = record.fen.split(" ")[1] === "b";
  const position = encodePosition(record.fen, record.prev, rating);
  const board = new Chess(record.fen);
  const legal = [
    ...new Set(
      board.moves({ verbose: true }).map((m) => moveIndex(m.lan, black)),
    ),
  ];
  const target = moveIndex(record.uci, black);
  if (!legal.includes(target)) throw Error("Illegal historical move");
  return [
    position.board,
    position.history,
    position.ep,
    position.context,
    legal,
    target,
    Number(black),
  ];
}

const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
function choice(base, features) {
  const scores = features.map((signed, i) => {
    const x = signed.map((v) => Math.max(-4, Math.min(4, v / 256)));
    const hidden = weights["middle.weight"].map((row, j) =>
      Math.tanh(dot(row, x) + weights["middle.bias"][j]),
    );
    const adjust =
      dot(weights["linear.weight"][0], x) +
      dot(weights["final.weight"][0], hidden);
    return base[i] / 256 + weights.scale * adjust;
  });
  return scores.indexOf(Math.max(...scores));
}

function compare(pair) {
  const file = "pair-" + pair + ".json.gz";
  const old = zipped(path.join(root, "pattern-episodes", "november", file));
  const query = zipped(path.join(root, "episode-input", "november", file));
  const histories = zipped(path.join(long, file));
  const sources = cohort.slice(pair * 2, pair * 2 + 2);
  const wide = sources.map((_, s) =>
    json(path.join(widthDir, "width-" + (pair * 2 + s) + ".json")),
  );
  const support = histories.map((history, side) => {
    const original = sources[side].styleRows;
    let matched = 0;
    for (const row of history.fit) {
      const expected = original[matched];
      if (!expected) break;
      if (
        row.fen === expected.fen &&
        row.uci === expected.uci &&
        row.prev.join(" ") === expected.prev.join(" ")
      )
        matched++;
    }
    if (matched !== original.length)
      throw Error("Original history does not belong to this expanded profile");
    return sampleEvenly(history.fit, 1536).map((record) =>
      historicalPosition(record, sources[side].rating),
    );
  });
  const profiles = support.map(summarize);
  const known = new Set(histories.flatMap((h) => h.knownTestKeys));
  const counts = {
    positions: 0,
    excluded: 0,
    own30: 0,
    peer30: 0,
    own100: 0,
    peer100: 0,
    released: 0,
    wideV2: 0,
    disagree30: 0,
    disagree100: 0,
  };
  for (let j = 0; j < old.length; j++) {
    const side = Number(j >= 48),
      ix = j % 48,
      r = sources[side].test[ix];
    if (known.has(r.fen.split(" ").slice(0, 3).join(" "))) {
      counts.excluded++;
      continue;
    }
    const row = old[j],
      packed = query[side].query[ix];
    const moves = wide[side][ix].lists.wide;
    if (row.n !== moves.length || row.y !== moves.indexOf(r.uci))
      throw Error("Different comparison boards or move ordering");
    const ids = moves.map((m) => moveIndex(m, Boolean(packed[6])));
    const short = [0, 1].map((s) => choice(row.base[s], row.p[s]));
    const extended = [0, 1].map((s) =>
      choice(row.base[s], signature(packed, ids, profiles[side ^ s])),
    );
    counts.positions++;
    counts.own30 += Number(short[0] === row.y);
    counts.peer30 += Number(short[1] === row.y);
    counts.own100 += Number(extended[0] === row.y);
    counts.peer100 += Number(extended[1] === row.y);
    counts.disagree30 += Number(short[0] !== short[1]);
    counts.disagree100 += Number(extended[0] !== extended[1]);
    counts.released += Number(row.release === row.y);
    counts.wideV2 += Number(row.active === row.y);
  }
  if (counts.positions + counts.excluded !== 96) throw Error("Incomplete pair");
  return { ...counts, historicalDecisions: support.map((h) => h.length) };
}

const eligible = json(path.join(long, "pairs.json"));
for (
  let index = Number(shardArg);
  index < eligible.length;
  index += Number(strideArg)
) {
  const pair = eligible[index],
    out = path.join(output, "pair-" + pair + ".json");
  if (fs.existsSync(out)) continue;
  const result = compare(pair);
  fs.writeFileSync(out + ".partial", JSON.stringify(result));
  fs.renameSync(out + ".partial", out);
}
