import { Chess } from "chess.js";
import { encodePosition, moveIndex } from "./encoding.mjs";

const D = 192;
function stats(record, q, k, offset) {
  const black = record.fen.split(" ")[1] === "b";
  const legal = [
    ...new Set(
      new Chess(record.fen)
        .moves({ verbose: true })
        .map((m) => moveIndex(m.lan, black)),
    ),
  ];
  const phi = [],
    scores = [];
  for (const id of legal) {
    const from = offset + (id >> 6) * 64,
      to = offset + (id & 63) * 64;
    const v = new Float64Array(D);
    let dot = 0;
    for (let j = 0; j < 64; j++) {
      const a = q[from + j],
        b = k[to + j],
        prod = a * b;
      v[j] = a;
      v[64 + j] = b;
      v[128 + j] = prod / 4;
      dot += prod;
    }
    phi.push(v);
    scores.push(dot / 8);
  }
  const hi = Math.max(...scores);
  const exp = scores.map((x) => Math.exp(x - hi)),
    sum = exp.reduce((s, v) => s + v, 0);
  const mean = new Float64Array(D),
    variance = new Float64Array(D);
  for (let i = 0; i < legal.length; i++) {
    const p = exp[i] / sum;
    for (let j = 0; j < D; j++) mean[j] += p * phi[i][j];
  }
  for (let i = 0; i < legal.length; i++) {
    const p = exp[i] / sum,
      v = phi[i];
    for (let j = 0; j < D; j++) {
      v[j] -= mean[j];
      variance[j] += p * v[j] * v[j];
    }
  }
  return { legal, phi, variance, black };
}

export function fitMoveHead(records, rating, policy) {
  const sums = Array.from({ length: 3 }, () => new Float64Array(D)),
    vars = sums.map(() => new Float64Array(D));
  const count = [0, 0, 0];
  for (let start = 0; start < records.length; start += 4) {
    const batch = records.slice(start, start + 4);
    const rows = batch.map((r) => encodePosition(r.fen, r.prev, rating));
    const [q, k] = policy.moveHeadBatch(rows);
    for (const [i, r] of batch.entries()) {
      const s = stats(r, q, k, i * 4096);
      const target = s.legal.indexOf(moveIndex(r.uci, s.black));
      if (target < 0) throw Error("Invalid historical move");
      for (const group of [0, 1 + Number(s.black)]) {
        count[group]++;
        for (let j = 0; j < D; j++) {
          sums[group][j] += s.phi[target][j];
          vars[group][j] += s.variance[j];
        }
      }
    }
  }
  return sums.map((v, g) =>
    Array.from(v, (x, j) =>
      count[g]
        ? x / ((count[g] + 24) * Math.sqrt(vars[g][j] / count[g] + 0.05))
        : 0,
    ),
  );
}

export function headMoveInputs(record, rating, policy, options) {
  const row = encodePosition(record.fen, record.prev, rating);
  const [q, k] = policy.moveHeadBatch([row]);
  const s = stats(record, q, k, 0);
  return options.map((m) => {
    const i = s.legal.indexOf(moveIndex(m, s.black));
    if (i < 0) throw Error("Illegal query move");
    return Array.from(
      s.phi[i],
      (v, j) =>
        Math.round(
          256 * Math.max(-4, Math.min(4, v / Math.sqrt(s.variance[j] + 0.15))),
        ) / 256,
    );
  });
}
export function encodeMoveProfile(summary, black, weights) {
  const z = [];
  for (const g of [0, 1 + Number(black)]) {
    for (let j = 0; j < D; j++)
      z.push(
        Math.max(
          -4,
          Math.min(4, (summary[g][j] - weights.mean[g][j]) / weights.std[g][j]),
        ),
      );
  }
  return z;
}
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
export function headCorrection(z, x, w) {
  let d = 0;
  for (let j = 0; j < D; j++)
    d += (z[j] * w.diagonal[0][j] + z[D + j] * w.diagonal[1][j]) * x[j];
  let h = 0;
  for (let i = 0; i < w.player.length; i++)
    h += Math.tanh(dot(w.player[i], z)) * Math.tanh(dot(w.move[i], x));
  return w.scale * (d / 12 + h / 4);
}
