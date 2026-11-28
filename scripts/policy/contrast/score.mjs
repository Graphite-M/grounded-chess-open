// Score the two frozen profiles, released baseline, and generic control on the same R9 list.
import fs from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { createRequire } from "node:module";
import { loadPolicy } from "../../../apps/web/src/policy/model.mjs";
import {
  fitMoveHead,
  headMoveInputs,
  encodeMoveProfile,
  headCorrection,
} from "../../../apps/web/src/policy/contrast-head.mjs";
import { scorePacked, pickPacked } from "./rank.mjs";
const [folder, features, weightsFile, out, shard = "0", shards = "1", end] =
  process.argv.slice(2);
const weights = JSON.parse(fs.readFileSync(weightsFile));
const selection = JSON.parse(
  fs.readFileSync(path.join(path.dirname(weightsFile), "selection.json")),
);
let head, policy;
if (selection.useHead) {
  head = JSON.parse(
    fs.readFileSync(path.join(path.dirname(weightsFile), "head-weights.json")),
  );
  const require = createRequire(
    new URL("../../../apps/web/package.json", import.meta.url),
  );
  const tf = require("@tensorflow/tfjs");
  require("@tensorflow/tfjs-backend-wasm").setThreadsCount(1);
  await tf.setBackend("wasm");
  const asset = (n) =>
    fs.readFileSync(
      new URL("../../../apps/web/public/policy/" + n, import.meta.url),
    );
  policy = loadPolicy(
    JSON.parse(asset("human-v1.json")),
    Uint8Array.from(asset("human-v1.bin")).buffer,
  );
}
// The research evaluation can resume a completed pair only with the same inputs,
// implementation and outputs. Checksums also protect the independent audit file.
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const implementation = createHash("sha256");
for (const file of [
  import.meta.url,
  new URL("./rank.mjs", import.meta.url),
  ...["contrast-head.mjs", "model.mjs", "encoding.mjs"].map(
    (name) => new URL("../../../apps/web/src/policy/" + name, import.meta.url),
  ),
  ...["human-v1.json", "human-v1.bin"].map(
    (name) =>
      new URL("../../../apps/web/public/policy/" + name, import.meta.url),
  ),
])
  implementation.update(
    fs.readFileSync(typeof file === "string" ? new URL(file) : file),
  );
implementation.update(JSON.stringify([weights, selection, head]));
const version = implementation.digest("hex");
function atomicWrite(file, bytes) {
  const partial = file + "." + process.pid + ".partial";
  fs.writeFileSync(partial, bytes);
  fs.renameSync(partial, file);
}

const cohort = JSON.parse(fs.readFileSync(path.join(folder, "cohort.json")));
fs.mkdirSync(out, { recursive: true });
for (
  let pair = Number(shard);
  pair <
  Math.min(cohort.length / 2, end === undefined ? Infinity : Number(end));
  pair += Number(shards)
) {
  const source = fs.readFileSync(
    path.join(features, "pair-" + pair + ".json.gz"),
  );
  const stamp = createHash("sha256")
    .update(version)
    .update(source)
    .update(JSON.stringify(cohort.slice(2 * pair, 2 * pair + 2)))
    .digest("hex");
  const file = path.join(out, "pair-" + pair + ".json");
  const headFile = path.join(out, "head-" + pair + ".json.gz");
  const receipt = path.join(out, "receipt-" + pair + ".json");
  if (
    fs.existsSync(receipt) &&
    fs.existsSync(file) &&
    (!head || fs.existsSync(headFile))
  ) {
    const prior = JSON.parse(fs.readFileSync(receipt));
    if (
      prior.stamp === stamp &&
      prior.scores === digest(fs.readFileSync(file)) &&
      (!head || prior.head === digest(fs.readFileSync(headFile)))
    )
      continue;
  }
  const records = JSON.parse(gunzipSync(source));
  if (records.length !== 96)
    throw Error("Expected two complete 48-game records");
  const fits = head
    ? cohort
        .slice(2 * pair, 2 * pair + 2)
        .map((p) => fitMoveHead(p.styleRows, p.rating, policy))
    : null;
  const headAudit = [];
  const scored = records.map((r, j) => {
    const player = cohort[2 * pair + (j >= 48 ? 1 : 0)],
      b = player.test[j % 48];
    if (
      r.count !== r.moves.length ||
      r.y !== r.moves.indexOf(b.uci) ||
      r.count < 1 ||
      r.count > 4
    )
      throw Error("Invalid holdout record");
    let own, peer;
    if (head && r.count > 1) {
      const black = b.fen.split(" ")[1] === "b",
        idx = Number(j >= 48);
      const x = headMoveInputs(b, player.rating, policy, r.moves);
      const z = [idx, idx ^ 1].map((i) =>
        encodeMoveProfile(fits[i], black, head),
      );
      [own, peer] = z.map((prof, side) => {
        const scores = x.map(
          (v, k) =>
            scorePacked(r.p[side][k], weights) + headCorrection(prof, v, head),
        );
        return scores.indexOf(Math.max(...scores));
      });
      headAudit.push({ x, z });
    } else {
      own = pickPacked(r.p[0], weights);
      peer = pickPacked(r.p[1], weights);
      if (head) headAudit.push(null);
    }
    const prior = r.released[0],
      matchedPrior = r.released[1];
    return {
      moves: r.moves,
      own,
      peer,
      prior,
      matchedPrior,
      generic: r.generic.indexOf(Math.max(...r.generic)),
      y: r.y,
      ply: r.ply,
    };
  });
  const info = { stamp, scores: digest(JSON.stringify(scored)) };
  if (head) {
    const packedHead = gzipSync(JSON.stringify(headAudit));
    atomicWrite(headFile, packedHead);
    info.head = digest(packedHead);
  }
  atomicWrite(file, JSON.stringify(scored));
  atomicWrite(receipt, JSON.stringify(info));
}
