import { describe, expect, it } from "vitest";
import { Chess } from "chess.js";
import {
  CURATED_OFFLINE_TWINS,
  PRESET_AGENTS,
  type OpponentTwinProfile,
  type TwinMoveDecision,
} from "@grounded-chess/chess-core";
import type { PlayedMove } from "../context/AppContext";
import {
  buildPlayPgn,
  decisionLabel,
  twinTraitLabel,
  detectGameOver,
  formatMoveCost,
  formatPawnLoss,
  matchTitle,
  replayMoves,
  resignationOutcome,
  takeBackCount,
  twinDisplayName,
  twinRatingLabel,
} from "./playLogic";

function playLine(sans: string[], humanColor: "w" | "b"): PlayedMove[] {
  const chess = new Chess();
  return sans.map((san) => {
    const m = chess.move(san);
    return {
      uci: `${m.from}${m.to}${m.promotion ?? ""}`,
      san: m.san,
      from: m.from,
      to: m.to,
      ...(m.promotion ? { promotion: m.promotion } : {}),
      color: m.color,
      by: m.color === humanColor ? "human" : "agent",
    };
  });
}

const club = PRESET_AGENTS.find((t) => t.id === "preset-club")!;

describe("playLogic", () => {
  it("detects checkmate and attributes the winner relative to the human", () => {
    const moves = playLine(["f3", "e5", "g4", "Qh4#"], "w");
    const board = replayMoves(moves);
    expect(detectGameOver(board, "w")).toEqual({
      result: "0-1",
      reason: "Checkmate",
      winner: "twin",
    });
    expect(detectGameOver(board, "b")?.winner).toBe("human");
  });

  it("detects stalemate as a draw and returns null mid-game", () => {
    const stalemate = new Chess("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1");
    expect(detectGameOver(stalemate, "w")).toEqual({
      result: "1/2-1/2",
      reason: "Stalemate",
      winner: "draw",
    });
    expect(detectGameOver(new Chess(), "w")).toBeNull();
  });

  it("takes back a full turn (agent reply + human move) or a pending human move", () => {
    const afterReply = playLine(["e4", "e5", "Nf3", "Nc6"], "w");
    expect(takeBackCount(afterReply, "w")).toBe(2);
    const pending = playLine(["e4", "e5", "Nf3"], "w");
    expect(takeBackCount(pending, "w")).toBe(1);
    const agentOnly = playLine(["d4"], "b");
    expect(takeBackCount(agentOnly, "b")).toBe(0);
    expect(takeBackCount([], "w")).toBe(0);
  });

  it("exports a loadable PGN with player names and result, and a rating only when measured", () => {
    const moves = playLine(["e4", "e5", "Nf3", "Nc6", "Bb5"], "w");
    const pgn = buildPlayPgn({
      moves,
      playerColor: "w",
      twin: club,
      result: "*",
      startedAt: Date.UTC(2026, 10, 24, 12),
    });
    expect(pgn).toContain('[White "You"]');
    expect(pgn).toContain('[Black "Club"]');
    expect(pgn).not.toContain("Elo");
    expect(pgn).toContain('[Result "*"]');
    const probe = new Chess();
    probe.loadPgn(pgn);
    expect(probe.history()).toEqual(["e4", "e5", "Nf3", "Nc6", "Bb5"]);

    const imported: OpponentTwinProfile = {
      ...club,
      id: "lichess-alex",
      name: "Alex",
      source: "lichess",
      style: { ...club.style, targetElo: 1712, ratingSource: "player_games" },
    };
    const importedPgn = buildPlayPgn({
      moves,
      playerColor: "w",
      twin: imported,
      result: "*",
      startedAt: Date.UTC(2026, 10, 24, 12),
    });
    expect(importedPgn).toContain('[BlackElo "1712"]');
  });

  it("preserves a custom starting position in replay and PGN export", () => {
    const startFen = "8/8/2Q5/8/3K4/8/5k2/8 w - - 0 1";
    const origin = new Chess(startFen);
    const move = origin.move("Qf6+");
    const moves: PlayedMove[] = [{
      uci: `${move.from}${move.to}${move.promotion ?? ""}`,
      san: move.san,
      from: move.from,
      to: move.to,
      color: move.color,
      by: "agent",
    }];
    const replay = replayMoves(moves, startFen);
    expect(replay.fen()).toBe(origin.fen());

    const pgn = buildPlayPgn({
      moves,
      playerColor: "b",
      twin: club,
      result: "*",
      startedAt: Date.UTC(2026, 10, 24, 12),
      startFen,
    });
    expect(pgn).toContain('[SetUp "1"]');
    expect(pgn).toContain(`[FEN "${startFen}"]`);
    const probe = new Chess();
    probe.loadPgn(pgn);
    expect(probe.fen()).toBe(origin.fen());
  });

  it("formats resignation from the human's side", () => {
    expect(resignationOutcome("w").result).toBe("0-1");
    expect(resignationOutcome("b").result).toBe("1-0");
  });

  it("uses plain-English labels for opponents and decisions", () => {
    const morphy = CURATED_OFFLINE_TWINS.find((t) => t.id === "curated-morphy-1858")!;
    expect(twinDisplayName(morphy)).toBe("Paul Morphy · 1857–1863");
    expect(twinDisplayName(club)).toBe("Club");
    expect(twinRatingLabel(club)).toBe("");
    expect(twinRatingLabel(morphy)).toBe("Strong");
    expect(
      twinRatingLabel({
        ...club,
        source: "lichess",
        style: { ...club.style, targetElo: 1712, ratingSource: "player_games" },
      }),
    ).toBe("Lichess ~1712");
    expect(matchTitle(morphy, "b")).toBe("Paul Morphy vs You");

    const book: TwinMoveDecision = {
      uci: "e7e5",
      san: "e5",
      from: "e7",
      to: "e5",
      source: "opening_book",
      bookCount: 9,
      bookTotal: 14,
      rationale: "Played in 9 of 14 games",
      probabilities: [
        { uci: "e7e5", san: "e5", probability: 9 / 14 },
        { uci: "c7c5", san: "c5", probability: 5 / 14 },
      ],
    };
    const imported = { ...club, source: "lichess" as const };
    expect(decisionLabel(book, imported)).toBe(
      "Opening book · played in 9 of 14 games",
    );
    // A built-in agent's book is a few set lines, so no game counts are shown.
    expect(decisionLabel(book, club)).toBe("Opening book · set opening");
    expect(twinTraitLabel(club)).toBe("R9 practice setting");
    expect(twinTraitLabel(imported)).toBe(club.style.styleLabel);
    expect(decisionLabel({ ...book, source: "style_multipv" }, club)).toBe(
      "Engine choice · Club level",
    );
    expect(
      decisionLabel(
        {
          ...book,
          source: "r9",
          r9Difficulty: "club",
          r9Profile: "General",
        },
        club,
      ),
    ).toBe("R9 · Club");
    expect(
      decisionLabel(
        {
          ...book,
          source: "r9",
          r9Difficulty: "strong",
          r9Profile: "Personal",
          r9Proof: { winningSide: "w", plies: 9 },
        },
        club,
      ),
    ).toBe("R9 · Personal fit");
  });

  it("formats pawn loss without engine jargon", () => {
    expect(formatPawnLoss(120)).toBe("−1.2");
    expect(formatPawnLoss(1000)).toBe("Mate");
    expect(formatPawnLoss(0)).toBe("0.0");
  });

  it("says whether a mate was allowed or missed instead of a pawn count", () => {
    const fenBefore = "rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2";
    const base = { fenBefore, playedSan: "g4", bestSan: "Nc3", cpLoss: 1000 };
    expect(
      formatMoveCost({ ...base, scoreBefore: { type: "cp", value: 20 }, scoreAfter: { type: "mate", value: -1 } }),
    ).toBe("Allows mate");
    expect(
      formatMoveCost({ ...base, scoreBefore: { type: "mate", value: 2 }, scoreAfter: { type: "cp", value: 300 } }),
    ).toBe("Misses mate");
    expect(
      formatMoveCost({ ...base, cpLoss: 140, scoreBefore: { type: "cp", value: 20 }, scoreAfter: { type: "cp", value: -120 } }),
    ).toBe("−1.4");
  });
});
