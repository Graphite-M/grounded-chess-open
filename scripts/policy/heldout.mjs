/** node scripts/policy/heldout.mjs fit|score path/to/scratch.json private-dir shard shard-count */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { loadPolicy } from "../../apps/web/src/policy/model.mjs";
import { encodePosition, moveIndex, preferredMove } from "../../apps/web/src/policy/encoding.mjs";
import { shortlist, childEvaluator } from "../../apps/web/src/policy/shortlist.mjs";
import { LemChessLite } from "../../apps/web/src/r9/rdzen.ts";

const app = fileURLToPath(new URL("../../apps/web/", import.meta.url));
const require = createRequire(path.join(app,"package.json"));
const tf = require("@tensorflow/tfjs");
require("@tensorflow/tfjs-backend-wasm").setThreadsCount(1);
const { Chess } = require("chess.js");
const [stage, input, output, shard = "0", shards = "1"] = process.argv.slice(2);
const players = JSON.parse(fs.readFileSync(input));
const read = file => fs.readFileSync(path.join(app,"public",file));
await tf.setBackend("wasm");
const policy = loadPolicy(JSON.parse(read("policy/human-v1.json")), Uint8Array.from(read("policy/human-v1.bin")).buffer);
let lines = [];
const engine = await LemChessLite.load(Uint8Array.from(read("r9/lem-chess-lite.wasm")).buffer, {
  now: () => performance.now(), emit: line => lines.push(line),
});
function command(s) { lines = []; engine.command(s); return lines; }
const fitted = i => path.join(output,"private-vector-"+i+".json");
const order = players.map((_,i)=>i).sort((a,b)=>players[a].rating-players[b].rating);
for (const [i,p] of players.entries()) {
  if (i % Number(shards) !== Number(shard)) continue;
  const rating = Math.max(600, Math.min(2800, p.rating));
  const encode = row => encodePosition(row.fen,row.prev,rating);
  if (stage === "fit") {
    const vector = policy.fit(p.train.map(row => ({...encode(row), label: moveIndex(row.uci, row.fen.split(" ")[1] === "b")})));
    fs.writeFileSync(fitted(i),JSON.stringify(vector));
    continue;
  }
  if (stage !== "score") throw new Error("Unknown stage");
  const personal = JSON.parse(fs.readFileSync(fitted(i)));
  const partnerIndex = order.indexOf(i)^1;
  const swap = JSON.parse(fs.readFileSync(fitted(order[partnerIndex] ?? order[order.length-2])));
  const counts = {total:0, eligible:0, covered:0, changed:0, r9:0, general:0, personal:0, partner:0};
  const comparisons = Object.fromEntries(["general", "partner"].map(arm => [
    arm, { disagreements: 0, ownOnly: 0, comparatorOnly: 0 },
  ]));
  for (const row of p.test) {
    const board = new Chess(row.fen);
    const pos = row.history
      ? "position startpos moves " + row.history.join(" ")
      : "position fen " + row.fen;
    command("ucinewgame"); command(pos);
    const root = command("go movetime 100");
    const anchor = root.find(s=>s.startsWith("bestmove "))?.split(" ")[1];
    if (!anchor || !board.moves({verbose:true}).some(m=>m.lan === anchor)) throw new Error("Invalid R9 root");
    const cp = root.filter(s=>s.startsWith("info depth ")).at(-1)?.includes("score cp ");
    const options = cp ? shortlist(board,anchor,childEvaluator(command,pos)) : [anchor];
    const actual = row.uci;
    counts.total++; counts.r9 += Number(anchor === actual);
    counts.covered += Number(options.includes(actual));
    if (options.length>1) counts.eligible++;
    const predictions = {};
    for (const [label,vector] of [["general",policy.unknown],["personal",personal],["partner",swap]]) {
      let chosen = anchor;
      if (options.length>1) {
        const logits = policy.scores(encode(row),vector);
        const black = board.turn() === "b";
        chosen = preferredMove(options, logits, black);
      }
      predictions[label] = chosen;
      counts[label] += Number(chosen === actual);
      if (label === "personal") counts.changed += Number(chosen !== anchor);
    }
    for (const [arm, tally] of Object.entries(comparisons)) {
      if (predictions.personal === predictions[arm]) continue;
      tally.disagreements++;
      if (predictions.personal === actual) tally.ownOnly++;
      if (predictions[arm] === actual) tally.comparatorOnly++;
    }
  }
  fs.writeFileSync(path.join(output, "comparisons-"+i+".json"), JSON.stringify(comparisons));
  fs.writeFileSync(path.join(output,"counts-"+i+".json"), JSON.stringify(counts));
  console.log("finished",i,counts.total);
}
