import { Chess, type Move } from "chess.js";
import type { ParsedOpponentGame } from "./opponent-twin.js";
import { uciOf } from "./position.js";

const DEFAULT_PRIOR = [
  -0.07261053209097817,
  -0.16625885067840096,
  -0.08151821259464496,
  0.7850820778212088,
  1.3409989726109797,
  0.16658013844361488,
  0.09487713562814118,
  -0.45849216440664886,
  0.1901149180204106,
  -0.04947963148776787,
];

const PSEUDOCOUNT = 24;

export interface R9StyleStats {
  picked: number[];
  offered: number[];
  moves: number;
}

export interface R9StyleFit {
  weights: number[];
  moves: number;
}

function newStats(): R9StyleStats {
  return { picked: Array(10).fill(0), offered: Array(10).fill(0), moves: 0 };
}

function coordinates(square: string): [number, number] {
  return [square.charCodeAt(0) - 97, Number(square[1]) - 1];
}

function distance(a: [number, number], b: [number, number]): number {
  return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]));
}

function edgeDistance(square: [number, number]): number {
  return Math.max(Math.abs(square[0] - 3.5), Math.abs(square[1] - 3.5));
}

function moveFeatures(move: Move, enemyKing: string): number[] {
  const from = coordinates(move.from);
  const to = coordinates(move.to);
  const king = coordinates(enemyKing);
  return [
    move.piece === "k",
    move.piece === "r",
    move.piece === "q",
    /[+#]/.test(move.san),
    Boolean(move.captured),
    distance(to, king) < distance(from, king),
    edgeDistance(to) < edgeDistance(from),
    distance(from, to) >= 3,
    from[0] === to[0],
    from[1] === to[1],
  ].map(Number);
}

function pieceCount(fen: string): number {
  return (fen.split(" ")[0].match(/[prnbqk]/gi) ?? []).length;
}

export function observeR9StyleMove(
  stats: R9StyleStats,
  fenBefore: string,
  playedUci: string,
): boolean {
  if (pieceCount(fenBefore) > 8) return false;

  const board = new Chess(fenBefore);
  const enemyKing = board.findPiece({
    type: "k",
    color: board.turn() === "w" ? "b" : "w",
  })[0];
  if (!enemyKing) return false;

  const offers = board.moves({ verbose: true }).map((move) => ({
    uci: uciOf(move),
    features: moveFeatures(move, enemyKing),
  }));
  const picked = offers.find((offer) => offer.uci === playedUci);
  if (!picked || offers.length === 0) return false;

  for (let index = 0; index < 10; index++) {
    stats.picked[index] += picked.features[index];
    stats.offered[index] +=
      offers.reduce((total, offer) => total + offer.features[index], 0) / offers.length;
  }
  stats.moves++;
  return true;
}

export function finishR9StyleFit(stats: R9StyleStats): R9StyleFit | null {
  if (stats.moves === 0) return null;
  const weights = stats.picked.map((picked, index) =>
    Math.max(
      -20,
      Math.min(
        20,
        Math.log(
          (picked + PSEUDOCOUNT * Math.exp(DEFAULT_PRIOR[index])) /
            (stats.offered[index] + PSEUDOCOUNT),
        ),
      ),
    ),
  );
  return { weights, moves: stats.moves };
}

/** Fit only the moves made by the named player, at positions with eight or fewer pieces. */
function resolveSideForPlayer(game: ParsedOpponentGame, targetName: string): "w" | "b" | null {
  const target = targetName.trim().toLowerCase();
  if (!target) return null;
  const white = game.white.trim().toLowerCase();
  const black = game.black.trim().toLowerCase();
  if (white === target) return "w";
  if (black === target) return "b";

  const matchesWord = (fullName: string): boolean =>
    fullName.split(/\s+/).some((part) => part === target);
  const whiteWord = matchesWord(white);
  const blackWord = matchesWord(black);
  if (whiteWord && !blackWord) return "w";
  if (blackWord && !whiteWord) return "b";
  return null;
}

export function fitR9StyleForGames(
  games: readonly ParsedOpponentGame[],
  targetName: string,
): R9StyleFit | null {
  const stats = newStats();
  for (const game of games) {
    const side = resolveSideForPlayer(game, targetName);
    if (!side) continue;
    for (const move of game.moves) {
      if (move.color === side) observeR9StyleMove(stats, move.fenBefore, move.uci);
    }
  }
  return finishR9StyleFit(stats);
}
