import type { PolicyRow } from "./model.mjs";
export function moveIndex(uci: string, black: boolean): number;
export function isMiddlegame(fen: string): boolean;
export function encodePosition(fen: string, recent: string[], rating: number, otherRating?: number): PolicyRow;
export function sampleEvenly<T>(values: T[], limit: number): T[];
export function preferredMove(candidates: string[], logits: Float32Array, black: boolean): string;
