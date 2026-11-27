export interface PolicyInput {
  fen: string;
  rating: number;
  vector: number[];
  traits?: { coefficients: string; examples: number };
}
export interface PolicyDecision {
  uci: string;
  candidates: number;
  anchor: string;
  styleExamples?: number;
}
