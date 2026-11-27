import { describe, expect, it } from "vitest";
import type { ParsedOpponentGame } from "@grounded-chess/chess-core";
import {
  buildOpponentGameChoices,
  filterOpponentGameChoices,
  selectGamesById,
} from "./gameSelection";

function game(
  id: string | undefined,
  white: string,
  black: string,
  sans: string[],
): ParsedOpponentGame {
  const moves = sans.map((san, index) => {
    const ply = index + 1;
    return {
      ply,
      color: (ply % 2 === 1 ? "w" : "b") as "w" | "b",
      san,
      uci: `move-${ply}`,
      from: "e2",
      to: "e4",
      piece: "p" as const,
      flags: "n",
      isCheck: false,
      isCheckmate: false,
      fenBefore: "",
      fenAfter: "",
      repetitionKeyBefore: "",
    };
  });

  return {
    id,
    white,
    black,
    result: "1-0",
    whiteElo: 1750,
    blackElo: 1690,
    opening: "Italian Game",
    playedAt: Date.UTC(2026, 10, 20),
    pgn: "",
    moves,
  };
}

describe("source game selection", () => {
  it("keeps provider identifiers and displays identifying game details", () => {
    const source = game("https://lichess.org/game-a", "Player", "Rival", [
      "e4",
      "e5",
      "Nf3",
      "Nc6",
    ]);

    expect(buildOpponentGameChoices([source])).toEqual([
      expect.objectContaining({
        id: "https://lichess.org/game-a",
        white: "Player",
        black: "Rival",
        whiteElo: 1750,
        blackElo: 1690,
        opening: "Italian Game",
        moveCount: 2,
        previewMoves: "1.e4 e5 2.Nf3 Nc6",
      }),
    ]);
  });

  it("creates repeatable fallback identifiers and disambiguates duplicate provider IDs", () => {
    const withoutId = game(undefined, "Player", "Rival", ["d4", "d5"]);
    const repeatedProviderId = game("archive/game", "Player", "Other", ["c4", "e5"]);

    const first = buildOpponentGameChoices([withoutId, repeatedProviderId, repeatedProviderId]);
    const second = buildOpponentGameChoices([withoutId, repeatedProviderId, repeatedProviderId]);

    expect(first.map((choice) => choice.id)).toEqual(second.map((choice) => choice.id));
    expect(first[1]?.id).toBe("archive/game");
    expect(first[2]?.id).toBe("archive/game:1");
  });

  it("clones only selected games in the original newest-first order", () => {
    const sourceGames = ["newest", "middle", "oldest"];
    const gameIds = ["chesscom/newest", "chesscom/middle", "chesscom/oldest"];

    expect(selectGamesById(sourceGames, gameIds, ["chesscom/oldest", "chesscom/newest"])).toEqual([
      "newest",
      "oldest",
    ]);
    expect(selectGamesById(sourceGames, gameIds, ["not-in-the-results"])).toEqual([]);
  });

  it("filters by player, date, opening, or move preview", () => {
    const choices = buildOpponentGameChoices([
      game("game-a", "Player", "Rival", ["e4", "e5", "Nf3", "Nc6"]),
      {
        ...game("game-b", "Player", "Guest", ["d4", "d5"]),
        playedAt: Date.UTC(2025, 2, 10),
        opening: "Queen's Gambit",
        eco: "D06",
      },
    ]);

    expect(filterOpponentGameChoices(choices, "Rival").map((choice) => choice.id)).toEqual([
      "game-a",
    ]);
    expect(filterOpponentGameChoices(choices, "2025-03").map((choice) => choice.id)).toEqual([
      "game-b",
    ]);
    expect(filterOpponentGameChoices(choices, "queen's gambit").map((choice) => choice.id)).toEqual([
      "game-b",
    ]);
    expect(filterOpponentGameChoices(choices, "1.d4").map((choice) => choice.id)).toEqual([
      "game-b",
    ]);
  });
});
