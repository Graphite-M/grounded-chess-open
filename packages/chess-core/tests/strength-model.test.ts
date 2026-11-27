import { describe, expect, it } from "vitest";
import {
  BLUNDER_WIN_PERCENT_LOSS,
  FITTED_EVAL_LIMIT_CP,
  STRENGTH_BANDS,
  interpolateStrengthModel,
  moveLossesWinPercent,
  moverWinPercent,
  strengthLevelProfile,
  strengthModelProbabilities,
} from "../src/index.js";

describe("moverWinPercent (Lichess winning chances)", () => {
  it("matches lila's formula, clamping and mate mapping", () => {
    const expected = (cp: number) => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
    expect(moverWinPercent({ type: "cp", value: 0 }, "w")).toBeCloseTo(50, 12);
    expect(moverWinPercent({ type: "cp", value: 100 }, "w")).toBeCloseTo(expected(100), 12);
    // Scores are normalised to White, so the same score is the opposite for Black to move.
    expect(moverWinPercent({ type: "cp", value: 100 }, "b")).toBeCloseTo(expected(-100), 12);
    // Clamped at ±1000 cp.
    expect(moverWinPercent({ type: "cp", value: 5000 }, "w")).toBeCloseTo(expected(1000), 12);
    // Mate in n maps to (21 − min(10, n)) × 100 cp: mate in 3 → 1800 cp, mate in 15 → 1100 cp.
    expect(moverWinPercent({ type: "mate", value: 3 }, "w")).toBeCloseTo(expected(1800), 12);
    expect(moverWinPercent({ type: "mate", value: 15 }, "w")).toBeCloseTo(expected(1100), 12);
    expect(moverWinPercent({ type: "mate", value: 2 }, "b")).toBeCloseTo(expected(-1900), 12);
    // About 59% for a one-pawn edge, the published shape of the Lichess curve.
    expect(moverWinPercent({ type: "cp", value: 100 }, "w")).toBeCloseTo(59.1, 1);
    expect(BLUNDER_WIN_PERCENT_LOSS).toBe(15);
  });
});

describe("strengthModelProbabilities", () => {
  const losses = [0, 1, 4, 12, 40];

  it("is a distribution that prefers smaller losses", () => {
    const p = strengthModelProbabilities(losses, { s: 5, c: 0.7, lapse: 0.02 });
    expect(p.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
    for (let i = 1; i < p.length; i++) expect(p[i]).toBeLessThan(p[i - 1]);
  });

  it("matches the formula exactly and keeps the lapse share uniform", () => {
    const params = { s: 3, c: 0.5, lapse: 0.1 };
    const raw = losses.map((d) => Math.exp(-((d / params.s) ** params.c)));
    const total = raw.reduce((a, b) => a + b, 0);
    const p = strengthModelProbabilities(losses, params);
    p.forEach((value, i) => expect(value).toBeCloseTo(0.9 * (raw[i] / total) + 0.1 / losses.length, 12));
    // Every legal move keeps at least lapse / n.
    expect(Math.min(...p)).toBeGreaterThanOrEqual(0.1 / losses.length);
  });

  it("gets sharper as s shrinks (a stronger level)", () => {
    const weak = strengthModelProbabilities(losses, { s: 8, c: 0.7, lapse: 0.01 });
    const strong = strengthModelProbabilities(losses, { s: 1, c: 0.7, lapse: 0.01 });
    expect(strong[0]).toBeGreaterThan(weak[0]);
    const expectedLoss = (p: number[]) => p.reduce((acc, v, i) => acc + v * losses[i], 0);
    expect(expectedLoss(strong)).toBeLessThan(expectedLoss(weak));
  });

  it("rejects invalid parameters", () => {
    expect(() => strengthModelProbabilities(losses, { s: 0, c: 1, lapse: 0 })).toThrow();
    expect(() => strengthModelProbabilities(losses, { s: 1, c: 1, lapse: 1 })).toThrow();
    expect(strengthModelProbabilities([], { s: 1, c: 1, lapse: 0 })).toEqual([]);
  });
});

describe("interpolateStrengthModel", () => {
  const bands = [
    { ratingCentre: 1250, s: 8, c: 0.5, lapse: 0.04 },
    { ratingCentre: 850, s: 16, c: 0.4, lapse: 0.08 },
    { ratingCentre: 1650, s: 4, c: 0.6, lapse: 0.02 },
  ];

  it("returns the band itself at a centre and the nearest band outside the range", () => {
    expect(interpolateStrengthModel(bands, 1250)).toEqual({ s: 8, c: 0.5, lapse: 0.04 });
    expect(interpolateStrengthModel(bands, 400)).toEqual({ s: 16, c: 0.4, lapse: 0.08 });
    expect(interpolateStrengthModel(bands, 2800)).toEqual({ s: 4, c: 0.6, lapse: 0.02 });
  });

  it("interpolates s and c geometrically and the lapse linearly between centres", () => {
    const mid = interpolateStrengthModel(bands, 1450);
    expect(mid.s).toBeCloseTo(Math.sqrt(8 * 4), 12);
    expect(mid.c).toBeCloseTo(Math.sqrt(0.5 * 0.6), 12);
    expect(mid.lapse).toBeCloseTo(0.03, 12);
    expect(() => interpolateStrengthModel([], 1500)).toThrow();
  });
});

describe("moveLossesWinPercent", () => {
  const k = 0.00368208;
  const edgeSlope = (100 * k * Math.exp(-k * 300)) / (1 + Math.exp(-k * 300)) ** 2;

  it("inside the fitted range is exactly the Lichess winning percentage given up", () => {
    const scores = [
      { type: "cp" as const, value: 120 },
      { type: "cp" as const, value: 40 },
      { type: "cp" as const, value: -600 },
    ];
    const wins = scores.map((sc) => moverWinPercent(sc, "w"));
    const losses = moveLossesWinPercent(scores, "w");
    losses.forEach((loss, i) => expect(loss).toBeCloseTo(wins[0] - wins[i], 12));
    expect(FITTED_EVAL_LIMIT_CP).toBe(300);
  });

  it("outside it (hand-set rule) prefers a mate in one over any winning move", () => {
    // Black to move; scores are White-normalised, so negative is good for Black.
    const scores = [
      { type: "cp" as const, value: -1500 },
      { type: "mate" as const, value: -1 },
      { type: "cp" as const, value: -1200 },
    ];
    const losses = moveLossesWinPercent(scores, "b");
    expect(losses[1]).toBe(0);
    expect(losses[0]).toBeCloseTo((19_900 - 1500) * edgeSlope, 9);
    expect(losses[2]).toBeCloseTo((19_900 - 1200) * edgeSlope, 9);
    // Even the weakest fitted level plays the mate unless it lapses.
    const beginner = STRENGTH_BANDS[0];
    const p = strengthModelProbabilities(losses, beginner);
    expect(p[1]).toBeGreaterThan(1 - beginner.lapse);
  });

  it("prefers the faster mate and, when losing, the longer resistance", () => {
    const winning = moveLossesWinPercent(
      [
        { type: "mate" as const, value: 4 },
        { type: "mate" as const, value: 2 },
      ],
      "w",
    );
    expect(winning[1]).toBe(0);
    expect(winning[0]).toBeCloseTo(200 * edgeSlope, 9);
    const losing = moveLossesWinPercent(
      [
        { type: "mate" as const, value: 1 },
        { type: "mate" as const, value: 5 },
      ],
      "b",
    );
    // Black is being mated: mate in 5 resists longer than mate in 1.
    expect(losing[1]).toBe(0);
    expect(losing[0]).toBeGreaterThan(0);
    // Continuity at the edge: just inside the range both rules give similar losses.
    const inside = moveLossesWinPercent([{ type: "cp", value: 300 }, { type: "cp", value: 250 }], "w")[1];
    const outside = moveLossesWinPercent([{ type: "cp", value: 301 }, { type: "cp", value: 251 }], "w")[1];
    expect(Math.abs(inside - outside)).toBeLessThan(0.5);
  });
});

describe("strengthLevelProfile", () => {
  it("reports the calibrated player percentages at each built-in level", () => {
    const profiles = [850, 1250, 1650, 2250].map(strengthLevelProfile);
    expect(profiles.map((profile) => profile.blunderPct)).toEqual([19, 13, 9, 6]);
    expect(profiles.map((profile) => profile.bestMovePct)).toEqual([30, 34, 38, 44]);
  });
});
