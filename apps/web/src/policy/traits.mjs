import { Chess } from "chess.js";
import { encodePosition, moveIndex } from "./encoding.mjs";

// Finite keys keep the on-device profile small. All squares are mover-relative.
const PIECE_TO = 4096;
const PIECE_FROM = PIECE_TO + 384;
const EXCHANGE = PIECE_FROM + 384;
const DIRECTION = EXCHANGE + 42;
const ZONE = DIRECTION + 108;
const RECAPTURE = ZONE + 72;
const SIZE = RECAPTURE + 12;
export const STYLE_SAMPLE_LIMIT = 384;
export const STYLE_SCALE = 0.5;

function moveFeatures(row, index) {
  const from = index >> 6,
    to = index & 63;
  const piece = row.board[from] - 1;
  const target = row.board[to];
  const epCapture = piece === 0 && (from & 7) !== (to & 7) && target === 0;
  const captured = epCapture ? 1 : Math.max(0, target - 6);
  const forward = Math.sign((to >> 3) - (from >> 3)) + 1;
  const sideways = Math.sign((to & 7) - (from & 7)) + 1;
  const zone = Math.min(2, Math.floor((to & 7) / 3)) + 3 * ((to >> 3) >> 1);
  return [
    index,
    PIECE_TO + piece * 64 + to,
    PIECE_FROM + piece * 64 + from,
    EXCHANGE + piece * 7 + captured,
    DIRECTION +
      ((piece * 2 + Number(captured > 0)) * 3 + forward) * 3 +
      sideways,
    ZONE + piece * 12 + zone,
    RECAPTURE + piece * 2 + Number(captured > 0 && (row.history[to] & 2) !== 0),
  ];
}

function penalty(key) {
  if (key < PIECE_TO) return 2;
  if (key < EXCHANGE) return 4;
  return 8;
}

function fitConditional(examples) {
  const weights = new Float64Array(SIZE);
  for (let step = 0; step < 16; step++) {
    const grad = new Float64Array(SIZE),
      curvature = new Float64Array(SIZE);
    for (const { moves, played } of examples) {
      const scores = moves.map(({ base, keys }) =>
        keys.reduce((s, k) => s + weights[k], base),
      );
      const best = Math.max(...scores);
      const exp = scores.map((s) => Math.exp(s - best));
      const sum = exp.reduce((a, b) => a + b, 0);
      for (const [i, move] of moves.entries()) {
        const p = exp[i] / sum;
        for (const k of move.keys) {
          grad[k] += Number(i === played) - p;
          curvature[k] += p;
        }
      }
    }
    for (let k = 0; k < SIZE; k++) {
      const prior = penalty(k);
      weights[k] +=
        (0.28 * (grad[k] - prior * weights[k])) / (curvature[k] + prior);
    }
  }
  // Signed steps of 1/64 logit. Only the fitted coefficients leave the worker.
  const bytes = Uint8Array.from(
    weights,
    (x) => Math.max(-127, Math.min(127, Math.round(x * 64))) & 255,
  );
  return btoa(String.fromCharCode(...bytes));
}

export function decodeTraits(encoded) {
  if (typeof encoded !== "string" || encoded.length !== 4 * Math.ceil(SIZE / 3))
    return null;
  try {
    const raw = atob(encoded);
    if (raw.length !== SIZE) return null;
    return Int8Array.from(raw, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

export function fitTraits(rows, vector, policy, rating) {
  if (!rows.length) return undefined;
  const examples = [];
  for (let start = 0; start < rows.length; start += 4) {
    const batch = rows.slice(start, start + 4);
    const encoded = batch.map((r) => encodePosition(r.fen, r.prev, rating));
    const logits = policy.scoresBatch(encoded, vector);
    for (const [i, record] of batch.entries()) {
      const board = new Chess(record.fen);
      const black = board.turn() === "b";
      const options = board.moves({ verbose: true });
      const played = options.findIndex((m) => m.lan === record.uci);
      if (played < 0 || options.length < 2) continue;
      const moves = options.map((move) => {
        const index = moveIndex(move.lan, black);
        return {
          base: logits[i * 4096 + index],
          keys: moveFeatures(encoded[i], index),
        };
      });
      examples.push({ moves, played });
    }
  }
  return examples.length
    ? { coefficients: fitConditional(examples), examples: examples.length }
    : undefined;
}

export function styleAdjustment(row, index, coefficients) {
  return (
    moveFeatures(row, index).reduce((sum, k) => sum + coefficients[k], 0) / 64
  );
}

export function chooseWithStyle(
  candidates,
  logits,
  row,
  black,
  coefficients,
  scale = STYLE_SCALE,
) {
  let best = candidates[0],
    max = -Infinity;
  for (const move of candidates) {
    const index = moveIndex(move, black);
    const value =
      logits[index] +
      (coefficients ? scale * styleAdjustment(row, index, coefficients) : 0);
    if (value > max) {
      best = move;
      max = value;
    }
  }
  return best;
}
