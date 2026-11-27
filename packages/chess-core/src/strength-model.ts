import type { EngineScore } from "./types.js";

/**
 * Human move-choice model after Regan & Haworth (AAAI 2011, "Intrinsic Chess Ratings"):
 * the chance of playing legal move i falls with how much it loses against the best move,
 * P(i) ∝ exp(−(δᵢ / s)^c), with δ measured here as lost winning percentage (Lichess scale)
 * instead of centipawns. A lapse weight mixes in a uniform choice over all legal moves, so
 * occasional moves the main curve finds implausible keep a small probability.
 */

/** lila ui/lib/src/ceval/winningChances.ts (lichess-org/lila PR #11148). */
const LICHESS_WINNING_CHANCES_MULTIPLIER = -0.00368208;

function rawWinningChances(cp: number): number {
  return 2 / (1 + Math.exp(LICHESS_WINNING_CHANCES_MULTIPLIER * cp)) - 1;
}

/**
 * Winning percentage (0–100) for the side to move, from a score normalised to White.
 * Centipawns are clamped to ±1000 and mate-in-n maps to (21 − min(10, n)) × 100 cp,
 * exactly as Lichess does.
 */
export function moverWinPercent(score: EngineScore, turn: "w" | "b"): number {
  const sign = turn === "w" ? 1 : -1;
  let chances: number;
  if (score.type === "mate") {
    const moverMate = score.value * sign;
    const cp = (21 - Math.min(10, Math.abs(moverMate))) * 100;
    chances = rawWinningChances(moverMate >= 0 ? cp : -cp);
  } else {
    chances = rawWinningChances(Math.max(-1000, Math.min(1000, score.value * sign)));
  }
  return 50 + 50 * chances;
}

/** The fit used only positions whose best move was within ±300 cp and not a forced mate. */
export const FITTED_EVAL_LIMIT_CP = 300;

/** Slope of the Lichess winning-percentage curve at the edge of the fitted range, in points per cp. */
const EDGE_SLOPE_WIN_PCT_PER_CP = (() => {
  const k = -LICHESS_WINNING_CHANCES_MULTIPLIER;
  const e = Math.exp(-k * FITTED_EVAL_LIMIT_CP);
  return (100 * k * e) / (1 + e) ** 2;
})();

/** Mover's centipawns without the ±1000 clamp; mate in n counts as 20,000 − 100·n. */
function extendedMoverCp(score: EngineScore, turn: "w" | "b"): number {
  const value = score.value * (turn === "w" ? 1 : -1);
  if (score.type === "mate") {
    return value >= 0 ? 20_000 - 100 * Math.abs(value) : -20_000 + 100 * Math.abs(value);
  }
  return value;
}

/**
 * Loss of each scored move versus the best one, in winning-percentage points.
 *
 * Inside the fitted range (best move within ±300 cp, no forced mate) this is the Lichess
 * winning percentage the move gives up, exactly as in the fit. Outside it the Lichess curve
 * is nearly flat, so every winning move would look equally good and even a strong level
 * would play a mate in one only now and then. There a HAND-SET rule, not fitted to games,
 * applies: the centipawn difference (mate in n counted as 20,000 − 100·n cp) times the
 * curve's slope at 300 cp, so faster mates and bigger advantages are preferred about as
 * sharply as at the edge of the fitted range.
 */
export function moveLossesWinPercent(scores: readonly EngineScore[], turn: "w" | "b"): number[] {
  if (scores.length === 0) return [];
  const extended = scores.map((score) => extendedMoverCp(score, turn));
  const bestExtended = Math.max(...extended);
  const bestScore = scores[extended.indexOf(bestExtended)];
  const insideFit = bestScore.type === "cp" && Math.abs(bestExtended) <= FITTED_EVAL_LIMIT_CP;
  if (insideFit) {
    const wins = scores.map((score) => moverWinPercent(score, turn));
    const bestWin = Math.max(...wins);
    return wins.map((w) => bestWin - w);
  }
  return extended.map((cp) => (bestExtended - cp) * EDGE_SLOPE_WIN_PCT_PER_CP);
}

/**
 * Lichess calls a move a blunder when it drops winning chances by 0.3 on the −1…1 scale,
 * i.e. 15 percentage points of winning percentage (lila modules/tree/src/main/Advice.scala).
 */
export const BLUNDER_WIN_PERCENT_LOSS = 15;

export interface StrengthModelParams {
  /** Scale, in winning-percentage points lost. */
  s: number;
  /** Shape: below 1 spreads probability into larger losses, above 1 concentrates it. */
  c: number;
  /** Share of choices spread uniformly over all legal moves. */
  lapse: number;
}

/**
 * Move probabilities for the given losses (winning-percentage points versus the best
 * move, one entry per legal move, best move 0). Returned in the same order.
 */
export function strengthModelProbabilities(
  lossesWinPct: readonly number[],
  params: StrengthModelParams,
): number[] {
  const n = lossesWinPct.length;
  if (n === 0) return [];
  if (!(params.s > 0) || !(params.c > 0) || params.lapse < 0 || params.lapse >= 1) {
    throw new Error("Strength model needs s > 0, c > 0 and 0 <= lapse < 1.");
  }
  const weights = lossesWinPct.map((d) => Math.exp(-((Math.max(0, d) / params.s) ** params.c)));
  const total = weights.reduce((acc, w) => acc + w, 0);
  return weights.map((w) => (1 - params.lapse) * (w / total) + params.lapse / n);
}

export interface StrengthBandFit extends StrengthModelParams {
  /** Centre of the Lichess blitz rating band the parameters were fitted on. */
  ratingCentre: number;
}

/**
 * Parameters for a rating between fitted band centres: s and c interpolate in log
 * space, the lapse weight linearly; outside the fitted range the nearest band is used.
 */
export function interpolateStrengthModel(
  bands: readonly StrengthBandFit[],
  rating: number,
): StrengthModelParams {
  if (bands.length === 0) throw new Error("No fitted strength bands.");
  const sorted = [...bands].sort((a, b) => a.ratingCentre - b.ratingCentre);
  if (rating <= sorted[0].ratingCentre) return pick(sorted[0]);
  const last = sorted[sorted.length - 1];
  if (rating >= last.ratingCentre) return pick(last);
  const exact = sorted.find((band) => band.ratingCentre === rating);
  if (exact) return pick(exact);
  for (let i = 0; i + 1 < sorted.length; i++) {
    const lo = sorted[i];
    const hi = sorted[i + 1];
    if (rating >= lo.ratingCentre && rating <= hi.ratingCentre) {
      const t = (rating - lo.ratingCentre) / (hi.ratingCentre - lo.ratingCentre);
      return {
        s: Math.exp(Math.log(lo.s) * (1 - t) + Math.log(hi.s) * t),
        c: Math.exp(Math.log(lo.c) * (1 - t) + Math.log(hi.c) * t),
        lapse: lo.lapse * (1 - t) + hi.lapse * t,
      };
    }
  }
  return pick(last);
}

function pick(band: StrengthBandFit): StrengthModelParams {
  return { s: band.s, c: band.c, lapse: band.lapse };
}
