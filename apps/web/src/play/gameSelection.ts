import type {
  OpponentGameChoice,
  ParsedOpponentGame,
} from "@grounded-chess/chess-core";

export function buildOpponentGameChoices(
  games: readonly ParsedOpponentGame[],
): OpponentGameChoice[] {
  const identifiers = new Map<string, number>();

  return games.map((game) => {
    const fallbackId = [
      game.playedAt ?? "undated",
      game.white.toLocaleLowerCase(),
      game.black.toLocaleLowerCase(),
      game.moves[0]?.uci ?? "no-first-move",
      game.moves.length,
    ].join(":");
    const baseId = game.id?.trim() || fallbackId;
    const duplicateCount = identifiers.get(baseId) ?? 0;
    identifiers.set(baseId, duplicateCount + 1);

    return {
      id: duplicateCount === 0 ? baseId : `${baseId}:${duplicateCount}`,
      white: game.white,
      black: game.black,
      result: game.result,
      whiteElo: game.whiteElo,
      blackElo: game.blackElo,
      opening: game.opening,
      eco: game.eco,
      playedAt: game.playedAt,
      moveCount: Math.ceil(game.moves.length / 2),
      previewMoves: game.moves
        .slice(0, 12)
        .map((move) =>
          move.color === "w" ? `${Math.ceil(move.ply / 2)}.${move.san}` : move.san,
        )
        .join(" "),
    };
  });
}

export function filterOpponentGameChoices(
  games: readonly OpponentGameChoice[],
  query: string,
): OpponentGameChoice[] {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  if (!normalizedQuery) return [...games];

  return games.filter((game) => {
    const date =
      game.playedAt !== undefined && Number.isFinite(game.playedAt)
        ? new Date(game.playedAt).toISOString()
        : "";
    return [
      game.white,
      game.black,
      game.opening,
      game.eco,
      game.previewMoves,
      game.result,
      `${game.moveCount} moves`,
      date,
    ]
      .filter(Boolean)
      .join(" ")
      .toLocaleLowerCase()
      .includes(normalizedQuery);
  });
}

export function selectGamesById<T>(
  games: readonly T[],
  gameIds: readonly string[],
  selectedIds: readonly string[],
): T[] {
  const selected = new Set(selectedIds);
  return games.filter((_, index) => selected.has(gameIds[index]));
}
