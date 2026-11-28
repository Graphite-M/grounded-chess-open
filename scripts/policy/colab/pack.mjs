// Export anonymous tensors for the private Colab training session. No test-month inputs.
import fs from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { createRequire } from "node:module";
import {
  encodePosition,
  moveIndex,
} from "../../../apps/web/src/policy/encoding.mjs";
import {
  decodeTraits,
  styleAdjustment,
  STYLE_SCALE,
} from "../../../apps/web/src/policy/traits.mjs";
import { descriptor } from "./descriptor.mjs";
const require = createRequire(
  new URL("../../../apps/web/package.json", import.meta.url),
);
const { Chess } = require("chess.js");
const [out, ...dirs] = process.argv.slice(2);
const players = [],
  samples = [];
for (const dir of dirs) {
  const cohort = JSON.parse(fs.readFileSync(path.join(dir, "cohort.json")));
  const fits = cohort.map((_, i) => {
    const fit = JSON.parse(
      fs.readFileSync(path.join(dir, "private-" + i + ".json")),
    );
    return { vector: fit.vector, coeff: decodeTraits(fit.style.coefficients) };
  });
  const offset = players.length;
  if (offset % 2 || cohort.length % 2) throw Error("Incomplete pair");
  for (const [i, p] of cohort.entries()) {
    const fit = fits[i];
    players.push({
      vector: fit.vector,
      descriptor: descriptor(fit.vector, fit.coeff),
    });
    for (const row of p.test) {
      const board = new Chess(row.fen);
      const black = board.turn() === "b";
      const x = encodePosition(row.fen, row.prev, p.rating);
      const legal = [
        ...new Set(
          board.moves({ verbose: true }).map((m) => moveIndex(m.lan, black)),
        ),
      ];
      const y = legal.indexOf(moveIndex(row.uci, black));
      if (y < 0) throw Error("Illegal training target");
      const offsets = [fit, fits[i ^ 1]].map((f) =>
        legal.map((m) => STYLE_SCALE * styleAdjustment(x, m, f.coeff)),
      );
      samples.push([
        offset + i,
        x.board,
        x.history,
        x.ep,
        x.context,
        legal,
        offsets,
        y,
      ]);
    }
  }
}
fs.writeFileSync(out, gzipSync(JSON.stringify({ players, samples })));
console.log(players.length, "anonymous profiles,", samples.length, "examples");
