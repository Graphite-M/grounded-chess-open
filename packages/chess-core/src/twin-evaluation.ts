/**
 * Statistics used to measure how well an Opponent Twin imitates a real player.
 * Pure functions only, so the benchmark script and the unit tests share one implementation.
 */

/**
 * Seeded uniform generator on [0, 1) (mulberry32). One stream per experiment arm:
 * re-seeding per position is what biased the old strength audit, so callers keep the
 * returned function and keep drawing from it.
 */
export function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface ChronologicalSplit<T> {
  /** Older games the twin learns from, oldest first. */
  train: T[];
  /** The newest games, oldest first; never seen while building the twin. */
  test: T[];
  /** Games without a timestamp, left out of both sets. */
  undated: number;
}

/**
 * Splits games by time: the newest `testCount` games are held out, and up to
 * `trainCount` games played before them become the training set. Input order does not
 * matter (Lichess returns newest first); games without `playedAt` are excluded.
 */
export function splitGamesChronologically<T extends { playedAt?: number }>(
  games: readonly T[],
  options: { testCount: number; trainCount: number },
): ChronologicalSplit<T> {
  const testCount = Math.floor(options.testCount);
  const trainCount = Math.floor(options.trainCount);
  if (testCount < 1 || trainCount < 1) {
    throw new Error("Both the training and the test set need at least one game.");
  }
  const dated = games
    .map((game, index) => ({ game, index }))
    .filter(
      (entry): entry is { game: T & { playedAt: number }; index: number } =>
        typeof entry.game.playedAt === "number" && Number.isFinite(entry.game.playedAt),
    )
    .sort((a, b) => a.game.playedAt - b.game.playedAt || a.index - b.index)
    .map((entry) => entry.game);
  if (dated.length < testCount + 1) {
    throw new Error(
      `Need at least ${testCount + 1} dated games for a ${testCount}-game test set; found ${dated.length}.`,
    );
  }
  const testStart = dated.length - testCount;
  return {
    train: dated.slice(Math.max(0, testStart - trainCount), testStart),
    test: dated.slice(testStart),
    undated: games.length - dated.length,
  };
}

/** Per-game tally of two predictors scored on the same positions. */
export interface PairedGameTally {
  positions: number;
  hitsA: number;
  hitsB: number;
}

export interface BootstrapInterval {
  /** Pooled (hitsA − hitsB) / positions over every game, as a proportion. */
  estimate: number;
  low: number;
  high: number;
  confidence: number;
  resamples: number;
  games: number;
  positions: number;
}

function pooledDifference(tallies: Iterable<PairedGameTally>): {
  diff: number;
  positions: number;
} {
  let positions = 0;
  let delta = 0;
  for (const t of tallies) {
    positions += t.positions;
    delta += t.hitsA - t.hitsB;
  }
  return { diff: positions > 0 ? delta / positions : 0, positions };
}

function percentile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = clampUnit(q) * (sorted.length - 1);
  const lower = Math.floor(pos);
  const upper = Math.ceil(pos);
  const weight = pos - lower;
  return sorted[lower] * (1 - weight) + sorted[upper] * weight;
}

function clampUnit(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/**
 * Game-level paired bootstrap of a position-weighted accuracy difference.
 * Each inner array is one player's games; resampling draws games with replacement
 * inside each player, so the player mix stays fixed and the positions of one game
 * (which are not independent) always move together. Percentile interval.
 */
export function pooledPairedBootstrap(
  groups: ReadonlyArray<ReadonlyArray<PairedGameTally>>,
  options: { resamples: number; seed: number; confidence?: number },
): BootstrapInterval {
  const confidence = options.confidence ?? 0.95;
  const resamples = Math.max(1, Math.floor(options.resamples));
  const all = groups.flat();
  const { diff, positions } = pooledDifference(all);
  if (positions === 0) {
    throw new Error("Cannot bootstrap an empty set of positions.");
  }
  const rand = createSeededRandom(options.seed);
  const draws: number[] = new Array<number>(resamples);
  for (let r = 0; r < resamples; r++) {
    let pos = 0;
    let delta = 0;
    for (const games of groups) {
      for (let i = 0; i < games.length; i++) {
        const pick = games[Math.floor(rand() * games.length)];
        pos += pick.positions;
        delta += pick.hitsA - pick.hitsB;
      }
    }
    draws[r] = pos > 0 ? delta / pos : 0;
  }
  draws.sort((a, b) => a - b);
  const tail = (1 - confidence) / 2;
  return {
    estimate: diff,
    low: percentile(draws, tail),
    high: percentile(draws, 1 - tail),
    confidence,
    resamples,
    games: all.length,
    positions,
  };
}

export interface McNemarResult {
  /** Positions only predictor A got right. */
  onlyA: number;
  /** Positions only predictor B got right. */
  onlyB: number;
  /** Two-sided exact binomial p-value on the discordant pairs. */
  pValue: number;
}

/**
 * Exact McNemar test. It treats positions as independent, which moves within one game
 * are not, so it is reported only next to the game-level bootstrap.
 */
export function mcnemarExactTest(onlyA: number, onlyB: number): McNemarResult {
  const b = Math.max(0, Math.floor(onlyA));
  const c = Math.max(0, Math.floor(onlyB));
  const n = b + c;
  if (n === 0) return { onlyA: b, onlyB: c, pValue: 1 };
  const k = Math.min(b, c);
  // log C(n, i) built incrementally; sum P(X <= k) for X ~ Binomial(n, 1/2) in log space.
  let logChoose = 0;
  const logHalfN = n * Math.log(0.5);
  let maxLog = -Infinity;
  const terms: number[] = [];
  for (let i = 0; i <= k; i++) {
    if (i > 0) logChoose += Math.log((n - i + 1) / i);
    const term = logChoose + logHalfN;
    terms.push(term);
    if (term > maxLog) maxLog = term;
  }
  const tail = Math.exp(maxLog) * terms.reduce((acc, t) => acc + Math.exp(t - maxLog), 0);
  return { onlyA: b, onlyB: c, pValue: Math.min(1, 2 * tail) };
}

export interface ProportionInterval {
  estimate: number;
  low: number;
  high: number;
}

/** Wilson score interval for a binomial proportion (z = 1.96 gives 95%). */
export function wilsonInterval(
  successes: number,
  trials: number,
  z = 1.959963984540054,
): ProportionInterval {
  if (trials <= 0) return { estimate: 0, low: 0, high: 1 };
  const p = successes / trials;
  const z2 = z * z;
  const denom = 1 + z2 / trials;
  const centre = (p + z2 / (2 * trials)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / trials + z2 / (4 * trials * trials))) / denom;
  return { estimate: p, low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

/**
 * Natural-log probability of the move actually played, after mixing a fixed share
 * `floor` of uniform probability over all legal moves. The twin gives probability 0 to
 * moves outside its candidate list, so without a floor one unseen move would make the
 * average log-likelihood −∞.
 */
export function smoothedLogProbability(
  probability: number,
  legalMoveCount: number,
  floor: number,
): number {
  if (legalMoveCount < 1) {
    throw new Error("A position with no legal moves has no move probabilities.");
  }
  const share = clampUnit(floor);
  const p = clampUnit(probability);
  return Math.log((1 - share) * p + share / legalMoveCount);
}
