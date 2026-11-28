// Development-only challenge: expected versus observed actions in local chess patterns.
const distance = (a, b) =>
  Math.max(Math.abs((a & 7) - (b & 7)), Math.abs((a >> 3) - (b >> 3)));
function context(r) {
  const [b, h, ep, c, legal, y, black] = r,
    king = b.indexOf(6),
    opponent = b.indexOf(12);
  const ownP = new Uint8Array(8),
    enemyP = new Uint8Array(8),
    cover = new Uint8Array(64),
    threat = new Uint8Array(64);
  for (let s = 0; s < 64; s++) {
    if (b[s] === 1) ownP[s & 7]++;
    if (b[s] === 7) enemyP[s & 7]++;
  }
  for (let s = 0; s < 64; s++) {
    for (const df of [-1, 1]) {
      const f = (s & 7) + df;
      if (f < 0 || f > 7) continue;
      if (s >> 3 > 0 && b[(s & 56) - 8 + f] === 1) cover[s]++;
      if (s >> 3 < 7 && b[(s & 56) + 8 + f] === 7) threat[s]++;
    }
  }
  const countPieces = b.filter(Boolean).length;
  return {
    b,
    h,
    king,
    opponent,
    ownP,
    enemyP,
    cover,
    threat,
    kingWing: Math.floor((king & 7) / 3),
    oppWing: Math.floor((opponent & 7) / 3),
    late: Number(countPieces <= 22),
    queens: Number(b.includes(5) && b.includes(11)),
    black,
  };
}
function codes(s, move) {
  const {
    b,
    h,
    king,
    opponent,
    ownP,
    enemyP,
    cover,
    threat,
    kingWing,
    oppWing,
    late,
    queens,
  } = s;
  const f = move >> 6,
    t = move & 63,
    p = b[f],
    cap = Math.max(0, b[t] - 6),
    take = Number(cap > 0);
  const tf = t & 7,
    tr = t >> 3,
    ff = f & 7,
    fr = f >> 3,
    zone = (tf >> 1) + 4 * (tr >> 1);
  const direct = (Math.sign(tf - ff) + 1) * 3 + Math.sign(tr - fr) + 1;
  const dist = Math.min(distance(f, t), 4),
    near = Math.min(distance(t, opponent), 4);
  const rec = Number(!!(h[t] & 2)) * take,
    again = Number(!!(h[f] & 8));
  const file = Number(!!ownP[tf]) + 2 * Number(!!enemyP[tf]);
  const risk = Number(!!threat[t]) + 2 * Number(!!cover[t]);
  const rel =
    Number(distance(t, opponent) < distance(f, opponent)) +
    2 * Number(distance(t, king) < distance(f, king));
  const center = Number(tf >= 2 && tf <= 5) + 2 * Number(tr >= 2 && tr <= 5);
  const kingSame = Number(kingWing === oppWing);
  let a = [];
  a.push(
    move,
    p * 64 + t,
    p * 64 + f,
    p * 7 + cap,
    p * 16 + zone,
    p * 9 + direct,
  );
  a.push(
    (p * 7 + cap) * 2 + rec,
    (p * 2 + take) * 2 + again,
    ((p * 2 + take) * 9 + direct) * 5 + dist,
  );
  a.push((p * 2 + take) * 4 + risk, ((p * 2 + take) * 4 + rel) * 5 + near);
  a.push(
    ((p * 2 + take) * 4 + center) * 4 + file,
    ((p * 2 + take) * 4 + file) * 16 + zone,
  );
  a.push(
    ((p * 2 + take) * 3 + oppWing) * 16 + zone,
    ((p * 2 + take) * 3 + kingWing) * 16 + zone,
  );
  a.push(
    ((p * 2 + take) * 2 + kingSame) * 4 + rel,
    ((p * 64 + t) * 2 + queens) * 2 + late,
  );
  a.push(
    ((p * 64 + t) * 4 + file) * 2 + take,
    (move * 2 + take) * 2 + late,
    (move * 3 + kingWing) * 3 + oppWing,
  );
  a.push(
    (move * 4 + risk) * 2 + take,
    ((p * 7 + cap) * 4 + rel) * 2 + late,
    ((p * 16 + zone) * 4 + risk) * 2 + queens,
  );
  a.push(
    ((p * 16 + zone) * 2 + again) * 7 + cap,
    ((p * 2 + take) * 4 + file) * 4 + rel,
  );
  const focal = (x, y) => {
    const xf = (t & 7) + x,
      yr = (t >> 3) + y;
    return xf >= 0 && xf < 8 && yr >= 0 && yr < 8 ? b[yr * 8 + xf] : 13;
  };
  const localPawn = [
    [-1, -1],
    [0, -1],
    [1, -1],
    [-1, 1],
    [0, 1],
    [1, 1],
  ].reduce((v, [x, y]) => {
    const k = focal(x, y);
    return v * 3 + (k === 1 ? 1 : k === 7 ? 2 : 0);
  }, 0);
  a.push(
    (p * 2 + take) * 729 + localPawn,
    (p * 8 + tf) * 729 + localPawn,
    (p * 64 + t) * 729 + localPawn,
  );
  return a;
}
function probability(s, id) {
  const from = id >> 6,
    to = id & 63,
    p = s.b[from],
    q = Math.max(0, s.b[to] - 6),
    v = [0, 1, 3, 3, 5, 9, 0];
  const cap =
    q > 0
      ? 1.1 +
        0.28 * Math.max(-3, Math.min(6, v[q] - v[p])) +
        0.85 * Number(!!(s.h[to] & 2))
      : 0;
  return Math.exp(
    cap -
      0.48 * Number(!!s.threat[to] && p > 1 && p !== 6) +
      0.35 * Number(p === 1 && !(s.h[from] & 8)) -
      0.42 * Number(p === 6 && q === 0) +
      0.18 * Number(p === 2 || p === 3),
  );
}
export function summarize(history) {
  const maps = [[], [], []];
  const counts = [0, 0, 0];
  for (const r of history) {
    const s = context(r),
      candidates = r[4],
      target = r[5],
      side = 1 + Number(r[6]);
    if (candidates.length < 2) continue;
    const prior = candidates.map((m) => probability(s, m));
    const norm = prior.reduce((a, b) => a + b, 0);
    const groups = [0, side];
    counts[0]++;
    counts[side]++;
    for (let i = 0; i < candidates.length; i++) {
      const m = candidates[i],
        keys = codes(s, m),
        e = prior[i] / norm,
        pos = Number(m === target);
      for (const g of groups) {
        const tables = maps[g];
        for (let j = 0; j < keys.length; j++) {
          const table = tables[j] ?? (tables[j] = new Map());
          const key = keys[j];
          let row = table.get(key);
          if (!row) {
            row = [0, 0];
            table.set(key, row);
          }
          row[0] += pos;
          row[1] += e;
        }
      }
    }
  }
  return maps;
}
export function signature(r, moves, profile) {
  const s = context(r);
  return moves.map((m) => {
    const keys = codes(s, m),
      output = [];
    for (const g of [0, 1 + Number(s.black)])
      for (let j = 0; j < keys.length; j++) {
        const v = profile[g][j]?.get(keys[j]);
        const a = v?.[0] ?? 0,
          e = v?.[1] ?? 0;
        output.push(
          Math.log((a + 1.75) / (e + 1.75)),
          Math.log1p(a) / (1 + Math.log1p(e)),
        );
      }
    return output.map((v) => Math.round(Math.max(-8, Math.min(8, v)) * 256));
  });
}
