import { encodePosition, moveIndex } from "./encoding.mjs";
import { styleAdjustment, STYLE_SCALE } from "./traits.mjs";

// Each example stores a move and a lossy sketch, with no account, FEN or game history.
const HASHES = 32;
const BYTES = HASHES + 3;
const LIMIT = 384;
export const CONTEXT_SCALE = 1.5;
export const CONTEXT_BROAD = false;

function mix(value) {
  value = Math.imul(value ^ (value >>> 16), 0x85ebca6b);
  value = Math.imul(value ^ (value >>> 13), 0xc2b2ae35);
  return (value ^ (value >>> 16)) >>> 0;
}

const hashes = Array.from({ length: 12 * 64 }, (_, id) =>
  Uint32Array.from({ length: HASHES }, (_, seed) => mix(id + 1 + 769 * seed)),
);

export function sketchPosition(row) {
  const minima = new Uint32Array(HASHES).fill(0xffffffff);
  for (const [square, piece] of row.board.entries()) {
    if (!piece) continue;
    const values = hashes[(piece - 1) * 64 + square];
    // Eight components describe the pawn structure. The rest describe all pieces.
    const count = piece === 1 || piece === 7 ? HASHES : 24;
    for (let j = 0; j < count; j++)
      if (values[j] < minima[j]) minima[j] = values[j];
  }
  return Uint8Array.from(minima, (value) => value & 255);
}

function pieceAndTarget(row, index) {
  return (row.board[index >> 6] - 1) * 13 + row.board[index & 63];
}

export function fitContext(records) {
  if (!records.length || records.length > LIMIT) return undefined;
  const bytes = new Uint8Array(records.length * BYTES);
  for (const [i, record] of records.entries()) {
    const row = encodePosition(record.fen, record.prev, 0);
    const index = moveIndex(record.uci, record.fen.split(" ")[1] === "b");
    const offset = i * BYTES;
    bytes[offset] = index & 255;
    bytes[offset + 1] = index >> 8;
    bytes[offset + 2] = pieceAndTarget(row, index);
    bytes.set(sketchPosition(row), offset + 3);
  }
  return btoa(String.fromCharCode(...bytes));
}

export function decodeContext(text) {
  if (
    typeof text !== "string" ||
    !text.length ||
    text.length > 4 * Math.ceil((LIMIT * BYTES) / 3)
  )
    return null;
  try {
    const raw = atob(text);
    return raw.length && raw.length % BYTES === 0
      ? Uint8Array.from(raw, (c) => c.charCodeAt(0))
      : null;
  } catch {
    return null;
  }
}

export function contextAdjustments(
  candidates,
  row,
  black,
  bytes,
  broad = false,
) {
  const values = new Float64Array(candidates.length);
  if (!bytes) return values;
  const sketch = sketchPosition(row);
  const indices = candidates.map((move) => moveIndex(move, black));
  const targets = indices.map((index) => pieceAndTarget(row, index));
  for (let offset = 0; offset < bytes.length; offset += BYTES) {
    const recalled = bytes[offset] | (bytes[offset + 1] << 8);
    const target = bytes[offset + 2];
    for (const [slot, index] of indices.entries()) {
      if (targets[slot] !== target) continue;
      const partial = index !== recalled;
      if (partial && (!broad || (index & 63) !== (recalled & 63))) continue;
      let matches = 0;
      for (let j = 0; j < HASHES; j++)
        matches += Number(sketch[j] === bytes[offset + 3 + j]);
      const threshold = broad ? 0.25 : 0.42;
      const proximity = Math.max(
        0,
        (matches / HASHES - threshold) / (1 - threshold),
      );
      values[slot] += proximity * proximity * (partial ? 0.35 : 1);
    }
  }
  return values.map((value) => Math.log1p(6 * value));
}

export function chooseWithContext(
  options,
  logits,
  row,
  black,
  coefficients,
  memory,
  scale = CONTEXT_SCALE,
  broad = CONTEXT_BROAD,
) {
  const adjustments = contextAdjustments(options, row, black, memory, broad);
  let best = options[0],
    high = -Infinity;
  for (const [i, move] of options.entries()) {
    const index = moveIndex(move, black);
    const value =
      logits[index] +
      STYLE_SCALE * styleAdjustment(row, index, coefficients) +
      scale * adjustments[i];
    if (value > high) {
      best = move;
      high = value;
    }
  }
  return best;
}
