import fs from "node:fs";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { createRequire } from "node:module";
import { summarize, signature } from "./memory.mjs";
import {
  moveIndex,
  encodePosition,
} from "../../../../apps/web/src/policy/encoding.mjs";
import {
  decodeTraits,
  styleAdjustment,
  STYLE_SCALE,
} from "../../../../apps/web/src/policy/traits.mjs";
import { loadPolicy } from "../../../../apps/web/src/policy/model.mjs";
const [rootArg, group, cohortArg, offset = "0", n = "1"] =
  process.argv.slice(2);
if (!rootArg || !group || !cohortArg)
  throw Error(
    "Expected private data root, development month and November cohort directory",
  );
const loadG = (f) => JSON.parse(gunzipSync(fs.readFileSync(f))),
  json = (f) => JSON.parse(fs.readFileSync(f));
const root = path.resolve(rootArg),
  rawdir = path.join(root, "episode-input", group),
  baseDir = path.join(root, "features-aligned", group);
const target = path.join(root, "pattern-episodes", group);
fs.mkdirSync(target, { recursive: true });
let model;
const widthFolder = path.resolve(cohortArg);
const november = group === "november",
  cohort = november ? json(path.join(widthFolder, "cohort.json")) : null;
if (november) {
  const require = createRequire(
    new URL("../../../../apps/web/package.json", import.meta.url),
  );
  const tf = require("@tensorflow/tfjs");
  require("@tensorflow/tfjs-backend-wasm").setThreadsCount(1);
  await tf.setBackend("wasm");
  const a = (file) =>
    fs.readFileSync(
      new URL("../../../../apps/web/public/policy/" + file, import.meta.url),
    );
  model = loadPolicy(
    JSON.parse(a("human-v1.json")),
    Uint8Array.from(a("human-v1.bin")).buffer,
  );
}
const until = async (p) => {
  for (let i = 0; i < 9000; i++) {
    if (fs.existsSync(p)) return;
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw Error("Input missing " + p);
};
const count = {
  january: 32,
  april: 126,
  july: 125,
  october: 126,
  november: 125,
}[group];
for (let k = Number(offset); k < count; k += Number(n)) {
  const name = "pair-" + k + ".json.gz",
    dest = path.join(target, name);
  if (fs.existsSync(dest)) continue;
  const input = path.join(baseDir, name);
  await until(input);
  const raw = loadG(path.join(rawdir, name)),
    pairs = loadG(input),
    fits = raw.map((p) => summarize(p.support));
  const wide = november
    ? [0, 1].map((i) =>
        json(path.join(widthFolder, "width-" + (2 * k + i) + ".json")),
      )
    : null;
  const v2 = november
    ? [0, 1].map((i) => {
        const f = json(
          path.join(widthFolder, "private-" + (2 * k + i) + ".json"),
        );
        return { v: f.vector, t: decodeTraits(f.style.coefficients) };
      })
    : null;
  const out = pairs.map((base, j) => {
    const player = Number(j >= 48),
      row = raw[player].query[j % 48];
    let moves = base.moves,
      baselines = base.p.map((p) => p.map((v) => v[0])),
      y = base.y,
      limit = base.count;
    let release = base.released[0],
      active = baselines[0].indexOf(Math.max(...baselines[0]));
    if (november) {
      const cache = wide[player][j % 48],
        rec = cohort[2 * k + player].test[j % 48],
        rating = cohort[2 * k + player].rating;
      moves = cache.lists.wide;
      y = moves.indexOf(rec.uci);
      limit = moves.length;
      const narrow = cache.lists.narrow;
      const encoded = encodePosition(rec.fen, rec.prev, rating),
        black = Boolean(row[6]);
      baselines = [player, player ^ 1].map((s) => {
        const logits = model.scores(encoded, v2[s].v);
        const scores = moves.map((m) => {
          const idx = moveIndex(m, black);
          return (
            logits[idx] + STYLE_SCALE * styleAdjustment(encoded, idx, v2[s].t)
          );
        });
        const max = Math.max(...scores);
        return scores.map((z) => Math.round((z - max) * 256));
      });
      release = moves.indexOf(cache.picks.narrow.own);
      active = moves.indexOf(cache.picks.wide.own);
      if (release < 0 || active < 0) throw Error("Missing baseline");
    } else if (group === "january") {
      moves = moves.slice(0, limit);
      if (!limit) return null;
      baselines = baselines.map((p) => p.slice(0, limit));
      y = y >= limit ? -1 : y;
      release = active = baselines[0].indexOf(Math.max(...baselines[0]));
    }
    const ids = moves.map((m) => moveIndex(m, Boolean(row[6])));
    const fields = [player, player ^ 1].map((p) =>
      signature(row, ids, fits[p]),
    );
    return { y, n: ids.length, release, active, base: baselines, p: fields };
  });
  fs.writeFileSync(
    dest + ".partial",
    gzipSync(JSON.stringify(out), { level: 2 }),
  );
  fs.renameSync(dest + ".partial", dest);
}
