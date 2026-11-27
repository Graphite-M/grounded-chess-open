export interface PolicyRow {board: number[]; history: number[]; ep: number[]; context: number[]; label?: number}
export function loadPolicy(shapes: Record<string, number[]>, bytes: ArrayBuffer): {
  unknown: number[];
  fit(rows: PolicyRow[]): number[] | null;
  scoresBatch(rows: PolicyRow[], vector: number[]): Float32Array;
  scores(row: PolicyRow, vector: number[]): Float32Array;
};
