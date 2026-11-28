// Feature extraction is shared by the private training export and the held-out selector.
import { createRequire } from "node:module";
const require = createRequire(
  new URL("../../../apps/web/package.json", import.meta.url),
);
const { Chess } = require("chess.js");
import {
  encodePosition,
  moveIndex,
  sampleEvenly,
} from "../../../apps/web/src/policy/encoding.mjs";
import {
  styleAdjustment,
  STYLE_SCALE,
} from "../../../apps/web/src/policy/traits.mjs";
import { sketchPosition } from "../../../apps/web/src/policy/context.mjs";

const PIECES = "pnbrqk";
const VALUES = [1, 3, 3, 5, 9, 0];
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const oneHot = (n, key) =>
  Array.from({ length: n }, (_, i) => Number(i === key));

// Estimate how often the player takes each opportunity, relative to the shared
// policy on exactly the same legal moves. These summaries need no player ID.
export function observation(record, rating, general, position) {
  const board = new Chess(record.fen);
  const black = board.turn() === "b";
  const side = board.turn(),
    enemy = black ? "w" : "b";
  const row = position ?? encodePosition(record.fen, record.prev, rating);
  const moves = board.moves({ verbose: true });
  const ids = moves.map((m) => moveIndex(m.lan, black));
  const logits = ids.map((i) => general[i]);
  const max = Math.max(...logits),
    sum = logits.reduce((s, x) => s + Math.exp(x - max), 0);
  const lp = logits.map((n) => n - max - Math.log(sum));
  const byProb = lp.map((_, i) => i).sort((a, b) => lp[b] - lp[a]);
  const rank = new Array(lp.length);
  byProb.forEach((i, r) => {
    rank[i] = r;
  });
  const attack = new Map(),
    defense = new Map();
  function attacked(sq, own) {
    const cache = own ? defense : attack;
    if (!cache.has(sq))
      cache.set(sq, Number(board.isAttacked(sq, own ? side : enemy)));
    return cache.get(sq);
  }
  const enemyKing = row.board.indexOf(12),
    ownKing = row.board.indexOf(6);
  const dist = (a, b) =>
    Math.max(Math.abs((a & 7) - (b & 7)), Math.abs((a >> 3) - (b >> 3)));
  const hasCapture = moves.some((m) => m.captured),
    hasCheck = moves.some((m) => m.san.includes("+"));
  const feat = moves.map((m, i) => {
    const from = ids[i] >> 6,
      to = ids[i] & 63,
      type = PIECES.indexOf(m.piece);
    const target = m.captured ? PIECES.indexOf(m.captured) : -1,
      cap = Number(target >= 0);
    const dx = Math.abs((from & 7) - (to & 7)),
      dy = (to >> 3) - (from >> 3);
    const check = Number(/[+#]/.test(m.san)),
      quiet = 1 - cap,
      risky = attacked(m.to, false);
    return [
      clamp(lp[i], -7, 0) / 3,
      Number(rank[i] === 0),
      Number(rank[i] < 3),
      ...oneHot(6, type),
      cap,
      check,
      quiet * Number(hasCapture),
      (1 - check) * Number(hasCheck),
      ...oneHot(5, target),
      Number(cap && VALUES[type] > VALUES[target]),
      Number(cap && VALUES[type] < VALUES[target]),
      cap * Number((row.history[to] & 2) !== 0),
      Number((row.history[from] & 8) !== 0),
      Number(dy > 0),
      Number(dy < 0),
      clamp(dy / 4, -1, 1),
      Math.max(dx, Math.abs(dy)) / 7,
      Number((to & 7) < 3),
      Number((to & 7) > 4),
      Number((to & 7) >= 2 && (to & 7) <= 5 && to >> 3 >= 2 && to >> 3 <= 5),
      risky,
      attacked(m.from, false),
      risky * (1 - attacked(m.to, true)),
      quiet * risky,
      (dist(from, enemyKing) - dist(to, enemyKing)) / 4,
      Number(dist(to, enemyKing) <= 2),
      Number(dist(to, ownKing) <= 2),
      Number(type === 0 && (to & 7) >= 2 && (to & 7) <= 5),
      Number(type === 0 && dy === 2),
      Number((type === 0 && (to & 7) === 0) || (type === 0 && (to & 7) === 7)),
      Number(type === 4 && quiet),
      Number(type === 5 && quiet),
      Number(m.san.startsWith("O-O")),
    ];
  });
  return {
    row,
    black,
    moves,
    ids,
    lp,
    byProb,
    feat,
    late: Number(row.board.filter(Boolean).length <= 22),
  };
}

export function fitMemory(records, rating, model) {
  const sample = sampleEvenly(records, 192);
  const groups = Array.from({ length: 5 }, () => ({ s: [], v: [] }));
  const episodes = [];
  for (let start = 0; start < sample.length; start += 4) {
    const batch = sample.slice(start, start + 4);
    const rows = batch.map((r) => encodePosition(r.fen, r.prev, rating));
    const out = model.scoresBatch(rows, model.unknown);
    for (const [b, record] of batch.entries()) {
      const o = observation(
        record,
        rating,
        out.subarray(b * 4096, (b + 1) * 4096),
        rows[b],
      );
      const y = o.moves.findIndex((m) => m.lan === record.uci);
      if (y < 0 || o.moves.length < 2) continue;
      const actual = o.feat[y],
        probs = o.lp.map(Math.exp);
      const mu = Array(actual.length).fill(0),
        sq = Array(actual.length).fill(0);
      for (let i = 0; i < o.feat.length; i++) {
        const f = o.feat[i],
          p = probs[i];
        for (let k = 0; k < f.length; k++) {
          mu[k] += p * f[k];
          sq[k] += p * f[k] * f[k];
        }
      }
      for (const g of [
        groups[0],
        groups[1 + Number(o.black)],
        groups[3 + o.late],
      ]) {
        if (!g.s.length) {
          g.s = Array(mu.length).fill(0);
          g.v = Array(mu.length).fill(0);
        }
        for (let k = 0; k < mu.length; k++) {
          g.s[k] += actual[k] - mu[k];
          g.v[k] += Math.max(0, sq[k] - mu[k] * mu[k]);
        }
      }
    }
  }
  for (const record of records) {
    const row = encodePosition(record.fen, record.prev, 0);
    const black = record.fen.split(" ")[1] === "b";
    const id = moveIndex(record.uci, black),
      from = id >> 6,
      to = id & 63;
    episodes.push({
      id,
      piece: row.board[from],
      target: row.board[to],
      black,
      last: record.prev.at(-1) ? moveIndex(record.prev.at(-1), black) : -1,
      sketch: sketchPosition(row),
    });
  }
  const summaries = groups.map((g) =>
    g.s.map((s, i) => clamp(s / (6 + g.v[i]), -2, 2)),
  );
  return { summaries, episodes };
}

function recall(o, idx, profile, sketch, prev) {
  const id = o.ids[idx],
    from = id >> 6,
    to = id & 63,
    piece = o.row.board[from],
    target = o.row.board[to];
  const stats = Array(8).fill(0);
  for (const e of profile.episodes) {
    if (e.piece !== piece) continue;
    const same = e.id === id,
      sameTo = (e.id & 63) === to,
      sameFrom = e.id >> 6 === from;
    if (!sameTo && !sameFrom) continue;
    let overlap = 0;
    for (let i = 0; i < 32; i++) overlap += Number(e.sketch[i] === sketch[i]);
    const kernel = (overlap / 32) ** 3,
      side = e.black === o.black;
    if (same && e.target === target) {
      stats[0]++;
      stats[1] += kernel;
      stats[2] = Math.max(stats[2], kernel);
      if (side) stats[3] += kernel;
      if (prev >= 0 && e.last === prev) stats[4] += kernel;
    }
    if (sameTo && e.target === target) stats[5] += kernel;
    if (sameFrom && e.target === target) stats[6] += kernel;
    if (same && side) stats[7]++;
  }
  return stats.map((v, i) => (i === 2 ? v : Math.log1p(v)));
}

// Features can be scored one move at a time; no matched partner is needed at play time.
export function inputs(o, idx, fit, ownLogits, sketch, prev) {
  const id = o.ids[idx],
    local = styleAdjustment(o.row, id, fit.coeff);
  const base = ownLogits[id] + STYLE_SCALE * local;
  const f = o.feat[idx],
    groups = fit.memory.summaries;
  const cross = [];
  for (const g of [0, 1 + Number(o.black), 3 + o.late])
    for (let j = 0; j < f.length; j++) cross.push(f[j] * (groups[g][j] ?? 0));
  return {
    base,
    x: [
      o.lp[idx],
      local,
      ...f,
      ...cross,
      ...recall(o, idx, fit.memory, sketch, prev),
    ],
  };
}
