// node scripts/policy/style-study.mjs fit|score|dev|context cohort.json private-output shard shards
import fs from "node:fs";
import { adaptedVector } from "./colab/descriptor.mjs";
import path from "node:path";
import { createRequire } from "node:module";
import { loadPolicy } from "../../apps/web/src/policy/model.mjs";
import {
  encodePosition,
  moveIndex,
  preferredMove,
} from "../../apps/web/src/policy/encoding.mjs";
import {
  fitTraits,
  decodeTraits,
  chooseWithStyle,
  STYLE_SCALE,
} from "../../apps/web/src/policy/traits.mjs";
import {
  shortlist,
  childEvaluator,
} from "../../apps/web/src/policy/shortlist.mjs";
import {
  fitContext,
  decodeContext,
  chooseWithContext,
  CONTEXT_SCALE,
  CONTEXT_BROAD,
} from "../../apps/web/src/policy/context.mjs";
import { LemChessLite } from "../../apps/web/src/r9/rdzen.ts";
const require = createRequire(
  new URL("../../apps/web/package.json", import.meta.url),
);
const tf = require("@tensorflow/tfjs");
require("@tensorflow/tfjs-backend-wasm").setThreadsCount(1);
await tf.setBackend("wasm");
const { Chess } = require("chess.js");
const read = (name) =>
  fs.readFileSync(new URL("../../apps/web/public/" + name, import.meta.url));
const model = loadPolicy(
  JSON.parse(read("policy/human-v1.json")),
  Uint8Array.from(read("policy/human-v1.bin")).buffer,
);
const [stage, input, root, shard = "0", shards = "1"] = process.argv.slice(2);
const cohort = JSON.parse(fs.readFileSync(input));
const adapter =
  stage === "colab" ? JSON.parse(fs.readFileSync(process.argv[7])) : null;
const file = (name, i) => path.join(root, name + "-" + i + ".json");
let lines = [];
const engine = await LemChessLite.load(
  Uint8Array.from(read("r9/lem-chess-lite.wasm")).buffer,
  {
    now: () => performance.now(),
    emit: (s) => lines.push(s),
  },
);
function command(s) {
  lines = [];
  engine.command(s);
  return lines;
}
function fit(p, i) {
  const encode = (r) => ({
    ...encodePosition(r.fen, r.prev, p.rating),
    label: moveIndex(r.uci, r.fen.split(" ")[1] === "b"),
  });
  const vector = model.fit(p.train.map(encode));
  const style = fitTraits(p.styleRows, vector, model, p.rating);
  if (!style) throw Error("Missing preference fit");
  fs.writeFileSync(file("private", i), JSON.stringify({ vector, style }));
}
function readFit(i) {
  const { vector, style } = JSON.parse(fs.readFileSync(file("private", i)));
  const coefficients = decodeTraits(style.coefficients);
  if (!coefficients) throw Error("Invalid fitted profile");
  return { vector, coefficients };
}
function score(p, i, scales) {
  const own = readFit(i),
    peer = readFit(i ^ 1);
  const usingContext = stage === "context" || stage === "context-dev";
  const ownAdjusted =
    adapter && adaptedVector(own.vector, own.coefficients, adapter);
  const peerAdjusted =
    adapter && adaptedVector(peer.vector, peer.coefficients, adapter);
  const ownMemory = usingContext && decodeContext(fitContext(p.styleRows));
  const peerMemory =
    usingContext && decodeContext(fitContext(cohort[i ^ 1].styleRows));
  const broad =
    stage === "context-dev" ? process.argv.includes("--broad") : CONTEXT_BROAD;
  const trials = [];
  for (const r of p.test) {
    const board = new Chess(r.fen);
    const black = board.turn() === "b";
    const position = "position startpos moves " + r.history.join(" ");
    command("ucinewgame");
    command(position);
    const root = command("go movetime 100");
    const anchor = root.find((s) => s.startsWith("bestmove "))?.split(" ")[1];
    if (!board.moves({ verbose: true }).some((m) => m.lan === anchor))
      throw Error("Invalid root");
    const cp = root
      .filter((s) => s.startsWith("info depth "))
      .at(-1)
      ?.includes("score cp ");
    const options = cp
      ? shortlist(board, anchor, childEvaluator(command, position))
      : [anchor];
    let old = anchor,
      oldPeer = anchor,
      general = anchor;
    const picks = {};
    if (options.length > 1) {
      const encoded = encodePosition(r.fen, r.prev, p.rating);
      const ownScores = model.scores(encoded, own.vector),
        peerScores = model.scores(encoded, peer.vector);
      old = preferredMove(options, ownScores, black);
      oldPeer = preferredMove(options, peerScores, black);
      general = preferredMove(
        options,
        model.scores(encoded, model.unknown),
        black,
      );
      if (usingContext || adapter) {
        old = chooseWithStyle(
          options,
          ownScores,
          encoded,
          black,
          own.coefficients,
        );
        oldPeer = chooseWithStyle(
          options,
          peerScores,
          encoded,
          black,
          peer.coefficients,
        );
        if (adapter) {
          picks.adapter = [
            chooseWithStyle(
              options,
              model.scores(encoded, ownAdjusted),
              encoded,
              black,
              own.coefficients,
            ),
            chooseWithStyle(
              options,
              model.scores(encoded, peerAdjusted),
              encoded,
              black,
              peer.coefficients,
            ),
          ];
        } else
          for (const scale of scales)
            picks[scale] = [
              chooseWithContext(
                options,
                ownScores,
                encoded,
                black,
                own.coefficients,
                ownMemory,
                scale,
                broad,
              ),
              chooseWithContext(
                options,
                peerScores,
                encoded,
                black,
                peer.coefficients,
                peerMemory,
                scale,
                broad,
              ),
            ];
      } else
        for (const scale of scales)
          picks[scale] = [
            chooseWithStyle(
              options,
              ownScores,
              encoded,
              black,
              own.coefficients,
              scale,
            ),
            chooseWithStyle(
              options,
              peerScores,
              encoded,
              black,
              peer.coefficients,
              scale,
            ),
          ];
    } else {
      for (const scale of scales) picks[scale] = [anchor, anchor];
    }
    const row = {
      total: 1,
      eligible: Number(options.length > 1),
      covered: Number(options.includes(r.uci)),
      r9: Number(anchor === r.uci),
      general: Number(general === r.uci),
      old: Number(old === r.uci),
      oldPeer: Number(oldPeer === r.uci),
      oldDisagree: Number(old !== oldPeer),
    };
    for (const [scale, [me, other]] of Object.entries(picks)) {
      if (usingContext || adapter) {
        row["changedOwn" + scale] = Number(me !== old);
        row["gained" + scale] = Number(me === r.uci && old !== r.uci);
        row["lost" + scale] = Number(me !== r.uci && old === r.uci);
      }
      row["own" + scale] = Number(me === r.uci);
      row["peer" + scale] = Number(other === r.uci);
      row["different" + scale] = Number(me !== other);
      row["ownOnly" + scale] = Number(me !== other && me === r.uci);
      row["peerOnly" + scale] = Number(me !== other && other === r.uci);
    }
    trials.push(row);
  }
  const counts = Object.fromEntries(
    Object.keys(trials[0]).map((k) => [
      k,
      trials.reduce((s, r) => s + r[k], 0),
    ]),
  );
  fs.writeFileSync(file("counts", i), JSON.stringify(counts));
}
const studyScales = {
  dev: [0.5, 1, 1.5],
  score: [STYLE_SCALE],
  "context-dev": [0.5, 1.5, 3],
  context: [CONTEXT_SCALE],
  colab: ["adapter"],
};
for (
  let pair = Number(shard);
  pair < cohort.length / 2;
  pair += Number(shards)
) {
  const players = [pair * 2, pair * 2 + 1];
  if (stage === "fit" || stage === "dev")
    for (const i of players) fit(cohort[i], i);
  if (studyScales[stage])
    for (const i of players) score(cohort[i], i, studyScales[stage]);
  console.log("finished pair", pair);
}
