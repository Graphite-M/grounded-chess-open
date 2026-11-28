import type { loadPolicy, PolicyRow } from "./model.mjs";
export interface StyleRecord {
  fen: string;
  prev: string[];
  uci: string;
}
export interface StyleFit {
  coefficients: string;
  examples: number;
}
export const STYLE_SAMPLE_LIMIT: number;
export const STYLE_SCALE: number;
export function fitTraits(
  rows: StyleRecord[],
  vector: number[],
  policy: Pick<ReturnType<typeof loadPolicy>, "scoresBatch">,
  rating: number,
): StyleFit | undefined;
export function decodeTraits(encoded: unknown): Int8Array | null;
export function chooseWithStyle(
  candidates: string[],
  logits: Float32Array,
  row: PolicyRow,
  black: boolean,
  coefficients: Int8Array | null,
  scale?: number,
): string;
