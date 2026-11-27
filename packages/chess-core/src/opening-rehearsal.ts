import { Chess } from "chess.js";
import type { OpeningBookEdge, OpponentTwinProfile } from "./opponent-twin.js";
import { uciOf } from "./position.js";

export interface RehearsalPosition {
  key: string;
  fen: string;
  color: "w" | "b";
  visits: number;
  choices: Array<Pick<OpeningBookEdge, "uci" | "san" | "count">>;
}

function positionsForColor(twin: OpponentTwinProfile, color: "w" | "b"): RehearsalPosition[] {
  const book = color === "w" ? twin.openingBookWhite : twin.openingBookBlack;
  const candidates: RehearsalPosition[] = [];
  for (const [key, edges] of Object.entries(book)) {
    const visits = edges.reduce((sum, edge) => sum + edge.count, 0);
    if (visits < 2 || key.split(" ")[1] !== color) continue;
    const choices = edges.filter(e => Number.isSafeInteger(e.count) && e.count > 0)
      .sort((a, b) => b.count - a.count || a.uci.localeCompare(b.uci));
    if (!choices.length || choices[0].count === choices[1]?.count) continue;
    candidates.push({ key, fen: key + " 0 1", color, visits, choices });
  }
  candidates.sort((a, b) => b.visits - a.visits || b.choices.length - a.choices.length ||
    (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const positions: RehearsalPosition[] = [];
  for (const position of candidates) {
    try {
      const legal = new Chess(position.fen).moves({ verbose: true });
      const byUci = new Map(legal.map(move => [uciOf(move), move.san]));
      if (legal.length < 2 || position.choices.some(c => !byUci.has(c.uci))) continue;
      positions.push({ ...position, choices: position.choices.map(c => ({
        uci: c.uci, san: byUci.get(c.uci)!, count: c.count,
      })) });
      if (positions.length === 5) break;
    } catch {
      // An old imported book may contain an invalid position.
    }
  }
  return positions;
}

export function openingRehearsal(twin: OpponentTwinProfile): RehearsalPosition[] {
  if (twin.source === "preset") return [];
  const white = positionsForColor(twin, "w");
  const black = positionsForColor(twin, "b");
  let next = (white[0]?.visits ?? 0) >= (black[0]?.visits ?? 0) ? white : black;
  const deck: RehearsalPosition[] = [];
  while (deck.length < 5 && (white.length || black.length)) {
    const other = next === white ? black : white;
    deck.push((next.length ? next : other).shift()!);
    next = other;
  }
  return deck;
}
