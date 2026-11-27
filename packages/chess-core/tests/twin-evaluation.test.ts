import { describe, expect, it } from "vitest";
import {
  createSeededRandom,
  mcnemarExactTest,
  pooledPairedBootstrap,
  smoothedLogProbability,
  splitGamesChronologically,
  wilsonInterval,
  type PairedGameTally,
} from "../src/index.js";

describe("createSeededRandom", () => {
  it("is reproducible per seed and stays inside [0, 1)", () => {
    const a = createSeededRandom(42);
    const b = createSeededRandom(42);
    const c = createSeededRandom(43);
    const seqA = Array.from({ length: 1000 }, () => a());
    const seqB = Array.from({ length: 1000 }, () => b());
    const seqC = Array.from({ length: 1000 }, () => c());
    expect(seqA).toEqual(seqB);
    expect(seqA).not.toEqual(seqC);
    expect(seqA.every((x) => x >= 0 && x < 1)).toBe(true);
  });

  it("is uniform over one long stream (mean, decile counts)", () => {
    const rand = createSeededRandom(7);
    const n = 200_000;
    const deciles = new Array<number>(10).fill(0);
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const x = rand();
      sum += x;
      deciles[Math.floor(x * 10)]++;
    }
    expect(sum / n).toBeCloseTo(0.5, 2);
    // Chi-square with 9 degrees of freedom: 99.9th percentile is 27.9.
    const expected = n / 10;
    const chi2 = deciles.reduce((acc, k) => acc + (k - expected) ** 2 / expected, 0);
    expect(chi2).toBeLessThan(27.9);
  });

  it("has an unbiased FIRST draw across many seeds (the bug in the old strength audit)", () => {
    // The old audit re-seeded per position and used only the first draw, whose average
    // depended on the seed formula (0.35 to 0.70). Consecutive seeds must not do that here.
    const firstDraws = Array.from({ length: 4000 }, (_, i) => createSeededRandom(1000 + i)());
    const mean = firstDraws.reduce((acc, x) => acc + x, 0) / firstDraws.length;
    // Standard error of the mean of 4000 uniforms is 0.0046; allow about 4.5 SE.
    expect(Math.abs(mean - 0.5)).toBeLessThan(0.021);
  });
});

describe("splitGamesChronologically", () => {
  const newestFirst = Array.from({ length: 30 }, (_, i) => ({
    id: `g${i}`,
    playedAt: 1_700_000_000_000 - i * 60_000,
  }));

  it("holds out the newest games and trains only on games played before them", () => {
    const split = splitGamesChronologically(newestFirst, { testCount: 5, trainCount: 20 });
    expect(split.test.map((g) => g.id)).toEqual(["g4", "g3", "g2", "g1", "g0"]);
    expect(split.train).toHaveLength(20);
    expect(split.train[0].id).toBe("g24");
    const newestTrain = Math.max(...split.train.map((g) => g.playedAt));
    const oldestTest = Math.min(...split.test.map((g) => g.playedAt));
    expect(newestTrain).toBeLessThan(oldestTest);
    const testIds = new Set(split.test.map((g) => g.id));
    expect(split.train.some((g) => testIds.has(g.id))).toBe(false);
  });

  it("does not depend on input order and drops undated games", () => {
    const shuffled = [...newestFirst].reverse();
    shuffled.splice(3, 0, { id: "undated", playedAt: Number.NaN });
    const split = splitGamesChronologically(shuffled, { testCount: 5, trainCount: 100 });
    expect(split.test.map((g) => g.id)).toEqual(["g4", "g3", "g2", "g1", "g0"]);
    expect(split.train).toHaveLength(25);
    expect(split.undated).toBe(1);
  });

  it("refuses a split that would leave nothing to train on", () => {
    expect(() =>
      splitGamesChronologically(newestFirst.slice(0, 5), { testCount: 5, trainCount: 10 }),
    ).toThrow(/at least 6 dated games/);
  });
});

describe("pooledPairedBootstrap", () => {
  const constantGames = (n: number, tally: PairedGameTally) =>
    Array.from({ length: n }, () => ({ ...tally }));

  it("returns a zero-width interval when every game has the same difference", () => {
    const result = pooledPairedBootstrap(
      [constantGames(50, { positions: 10, hitsA: 6, hitsB: 5 })],
      { resamples: 500, seed: 1 },
    );
    expect(result.estimate).toBeCloseTo(0.1, 12);
    expect(result.low).toBeCloseTo(0.1, 12);
    expect(result.high).toBeCloseTo(0.1, 12);
    expect(result.positions).toBe(500);
    expect(result.games).toBe(50);
  });

  it("pools by positions across players, not by averaging player means", () => {
    const result = pooledPairedBootstrap(
      [
        constantGames(10, { positions: 30, hitsA: 15, hitsB: 15 }),
        constantGames(10, { positions: 10, hitsA: 10, hitsB: 0 }),
      ],
      { resamples: 200, seed: 3 },
    );
    // (0 + 100) / (300 + 100) = 0.25, while the mean of player means would be 0.5.
    expect(result.estimate).toBeCloseTo(0.25, 12);
    expect(result.low).toBeCloseTo(0.25, 12);
    expect(result.high).toBeCloseTo(0.25, 12);
  });

  it("is reproducible, brackets the estimate, and narrows with more games", () => {
    const makeGames = (n: number, seed: number) => {
      const r = (() => {
        let s = seed;
        return () => {
          s = (s * 16807) % 2147483647;
          return s / 2147483647;
        };
      })();
      return Array.from({ length: n }, () => {
        const positions = 8 + Math.floor(r() * 10);
        const hitsB = Math.floor(r() * positions * 0.5);
        const hitsA = Math.min(positions, hitsB + Math.floor(r() * 3));
        return { positions, hitsA, hitsB };
      });
    };
    const small = [makeGames(20, 11)];
    const large = [makeGames(500, 11)];
    const first = pooledPairedBootstrap(small, { resamples: 2000, seed: 9 });
    const again = pooledPairedBootstrap(small, { resamples: 2000, seed: 9 });
    expect(again).toEqual(first);
    expect(first.low).toBeLessThanOrEqual(first.estimate);
    expect(first.high).toBeGreaterThanOrEqual(first.estimate);
    const wide = pooledPairedBootstrap(large, { resamples: 2000, seed: 9 });
    expect(wide.high - wide.low).toBeLessThan(first.high - first.low);
    expect(wide.low).toBeGreaterThan(0);
  });

  it("covers a known difference about 95% of the time (coverage simulation)", () => {
    // Each game: 10 positions; A right with p = 0.55, B right with p = 0.50, independent.
    const truth = 0.05;
    const sim = createSeededRandom(2024);
    let covered = 0;
    const trials = 200;
    for (let t = 0; t < trials; t++) {
      const games = Array.from({ length: 60 }, () => {
        let hitsA = 0;
        let hitsB = 0;
        for (let i = 0; i < 10; i++) {
          if (sim() < 0.55) hitsA++;
          if (sim() < 0.5) hitsB++;
        }
        return { positions: 10, hitsA, hitsB };
      });
      const ci = pooledPairedBootstrap([games], { resamples: 400, seed: t + 1 });
      if (ci.low <= truth && truth <= ci.high) covered++;
    }
    // Binomial(200, 0.95) has 99.9% of its mass above 179.
    expect(covered).toBeGreaterThanOrEqual(179);
    expect(covered).toBeLessThanOrEqual(200);
  });

  it("rejects an empty position set", () => {
    expect(() => pooledPairedBootstrap([[]], { resamples: 10, seed: 1 })).toThrow();
  });
});

describe("mcnemarExactTest", () => {
  it("matches hand-computed exact binomial p-values", () => {
    expect(mcnemarExactTest(10, 0).pValue).toBeCloseTo(2 / 1024, 12);
    expect(mcnemarExactTest(7, 2).pValue).toBeCloseTo(92 / 512, 12);
    expect(mcnemarExactTest(2, 7).pValue).toBeCloseTo(92 / 512, 12);
    expect(mcnemarExactTest(5, 5).pValue).toBe(1);
    expect(mcnemarExactTest(0, 0).pValue).toBe(1);
  });

  it("stays finite and sensible for thousands of discordant pairs", () => {
    const even = mcnemarExactTest(1500, 1500);
    expect(even.pValue).toBe(1);
    const lopsided = mcnemarExactTest(1700, 1300);
    expect(lopsided.pValue).toBeGreaterThan(0);
    expect(lopsided.pValue).toBeLessThan(1e-10);
  });
});

describe("wilsonInterval", () => {
  it("matches published Wilson 95% bounds", () => {
    const half = wilsonInterval(5, 10);
    expect(half.low).toBeCloseTo(0.2366, 4);
    expect(half.high).toBeCloseTo(0.7634, 4);
    const zero = wilsonInterval(0, 10);
    expect(zero.low).toBe(0);
    expect(zero.high).toBeCloseTo(0.2775, 4);
    const all = wilsonInterval(40, 40);
    expect(all.high).toBe(1);
    expect(all.low).toBeCloseTo(0.9124, 4);
  });
});

describe("smoothedLogProbability", () => {
  it("keeps unseen moves finite and leaves listed moves almost unchanged", () => {
    expect(smoothedLogProbability(0, 20, 0.01)).toBeCloseTo(Math.log(0.01 / 20), 12);
    expect(smoothedLogProbability(1, 20, 0.01)).toBeCloseTo(Math.log(0.99 + 0.0005), 12);
    expect(Number.isFinite(smoothedLogProbability(0, 1, 0.01))).toBe(true);
    expect(() => smoothedLogProbability(0.5, 0, 0.01)).toThrow();
  });
});
