import type { Chess } from "chess.js";
type Evaluator = (move: string, depth: number, nodes: number) => {depth: number; kind: string; value: number} | null;
export function shortlist(board: Chess, anchor: string, evaluate: Evaluator): string[];
export function childEvaluator(command: (line: string) => string[], position: string): Evaluator;
