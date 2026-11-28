export interface PolicyRow {board: number[]; history: number[]; ep: number[]; context: number[]; label?: number}
export function loadPolicy(shapes: Record<string, number[]>, bytes: ArrayBuffer): {
  unknown: number[];
  fit(rows: PolicyRow[]): number[] | null;
  moveHeadBatch(rows: PolicyRow[]): [Float32Array, Float32Array];
  scoresBatch(rows: PolicyRow[], vector: number[]): Float32Array;
  scores(row: PolicyRow, vector: number[]): Float32Array;
};
