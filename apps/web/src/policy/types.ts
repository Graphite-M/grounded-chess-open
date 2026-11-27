export interface PolicyInput { fen: string; rating: number; vector: number[] }
export interface PolicyDecision { uci: string; candidates: number; anchor: string }
