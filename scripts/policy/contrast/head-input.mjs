// Private tensor export for the optional learned move-representation branch.
import fs from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { createRequire } from "node:module";
import {
  encodePosition,
  moveIndex,
} from "../../../apps/web/src/policy/encoding.mjs";
const { Chess } = createRequire(
  new URL("../../../apps/web/package.json", import.meta.url),
)("chess.js");
const [dir, target, mode, shard = "0", shards = "1"] = process.argv.slice(2);
const data = JSON.parse(
  fs.readFileSync(
    path.join(dir, mode === "january" ? "screen.json" : "cohort.json"),
  ),
);
fs.mkdirSync(target, { recursive: true });
function pack(r, rating) {
  const black = r.fen.split(" ")[1] === "b";
  const x = encodePosition(r.fen, r.prev, rating);
  const board = new Chess(r.fen);
  const legal = [
    ...new Set(
      board.moves({ verbose: true }).map((m) => moveIndex(m.lan, black)),
    ),
  ];
  const label = moveIndex(r.uci, black);
  if (!legal.includes(label)) throw Error("Unsupported recorded move");
  return [x.board, x.history, x.ep, x.context, legal, label, Number(black)];
}
for (let pair = Number(shard); pair < data.length / 2; pair += Number(shards)) {
  const output = path.join(target, "pair-" + pair + ".json.gz");
  if (fs.existsSync(output)) continue;
  const players = data.slice(pair * 2, pair * 2 + 2).map((p) => ({
    support: p.styleRows.map((r) => pack(r, p.rating)),
    query: p.test.map((r) => pack(r, p.rating)),
  }));
  fs.writeFileSync(
    output + ".partial",
    gzipSync(JSON.stringify(players), { level: 2 }),
  );
  fs.renameSync(output + ".partial", output);
}
