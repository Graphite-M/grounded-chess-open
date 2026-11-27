import { Chess } from "chess.js";
import { encodePosition, isMiddlegame } from "./encoding.mjs";
import { shortlist, childEvaluator } from "./shortlist.mjs";
import type { PolicyDecision, PolicyInput } from "./types";
import { chooseWithStyle, decodeTraits } from "./traits.mjs";
import { getPolicy } from "./runtime";

export async function selectPolicyMove(
  input: PolicyInput,
  position: string,
  root: string[],
  history: string[],
  command: (line: string) => string[],
): Promise<PolicyDecision | undefined> {
  if (
    !isMiddlegame(input.fen) ||
    root.some((s) => s.startsWith("info string proof "))
  )
    return;
  const best = root.find((s) => s.startsWith("bestmove "))?.split(" ")[1];
  const score = root.filter((s) => s.startsWith("info depth ")).at(-1);
  if (!best || !score || !score.includes("score cp ")) return;
  const board = new Chess(input.fen);
  const candidates = shortlist(board, best, childEvaluator(command, position));
  if (candidates.length < 2) return;
  const model = await getPolicy();
  const row = encodePosition(input.fen, history.slice(-2), input.rating);
  const logits = model.scores(row, input.vector);
  const black = board.turn() === "b";
  const coefficients = decodeTraits(input.traits?.coefficients);
  const selected = chooseWithStyle(
    candidates,
    logits,
    row,
    black,
    coefficients,
  );
  return {
    uci: selected,
    candidates: candidates.length,
    anchor: best,
    styleExamples: coefficients ? input.traits?.examples : undefined,
  };
}
