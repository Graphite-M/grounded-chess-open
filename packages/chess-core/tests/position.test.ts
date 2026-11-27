import { Chess, DEFAULT_POSITION } from "chess.js";
import { describe, expect, it } from "vitest";
import {
  PositionTracker,
  automaticOutcome,
  buildTriptychSteps,
  describeGame,
  describePV,
  hashPosition,
  placementOf,
  positionFromText,
  validateBoard,
} from "../src/position.js";

describe("position module", () => {
  it("validates legal positions and rejects impossible board states", () => {
    expect(() => validateBoard(new Chess())).not.toThrow();

    // Adjacent kings
    const adjacentKings = new Chess();
    adjacentKings.clear();
    adjacentKings.put({ type: "k", color: "w" }, "e4");
    adjacentKings.put({ type: "k", color: "b" }, "e5");
    expect(() => validateBoard(adjacentKings, { validateTurn: false })).toThrow(
      /adjacent/i,
    );

    // Side not to move is in check (White to move, Black king in check by Rook)
    const oppInCheck = new Chess("4k3/8/8/8/8/8/4R3/4K3 w - - 0 1", {
      skipValidation: true,
    });
    expect(() => validateBoard(oppInCheck)).toThrow(/not to move/i);

    // Invalid castling rights without rook
    const badCastle = new Chess("4k3/8/8/8/8/8/8/4K3 w K - 0 1", {
      skipValidation: true,
    });
    expect(() => validateBoard(badCastle)).toThrow(/castling/i);
  });

  it("computes deterministic synchronous position hashes without Node crypto", () => {
    const h1 = hashPosition(DEFAULT_POSITION);
    const h2 = hashPosition(`  ${DEFAULT_POSITION}  `);
    const afterE4 = new Chess();
    afterE4.move("e4");
    const h3 = hashPosition(afterE4.fen());

    expect(h1).toMatch(/^[0-9a-f]{16}$/);
    expect(h1).toBe(h2);
    expect(h3).not.toBe(h1);
  });

  it("detects automatic outcomes (checkmate, stalemate, insufficient material)", () => {
    const foolMate = new Chess();
    foolMate.move("f3");
    foolMate.move("e5");
    foolMate.move("g4");
    foolMate.move("Qh4#");
    expect(automaticOutcome(foolMate)).toMatchObject({
      result: "0-1",
      reason: "checkmate",
      label: "Checkmate",
    });
    expect(describeGame(foolMate)).toBe("Checkmate");

    const stalemate = new Chess("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1");
    expect(automaticOutcome(stalemate)).toMatchObject({
      result: "1/2-1/2",
      reason: "stalemate",
      label: "Stalemate",
    });

    const insufficient = new Chess("8/8/4k3/8/8/4K3/8/8 w - - 0 1");
    expect(automaticOutcome(insufficient)).toMatchObject({
      result: "1/2-1/2",
      reason: "insufficient-material",
    });
  });

  it("tracks incremental legal moves and full history via PositionTracker", () => {
    const tracker = new PositionTracker();
    const initialBoard = tracker.accept({
      placement: placementOf(DEFAULT_POSITION),
    });
    expect(initialBoard.fen()).toBe(DEFAULT_POSITION);
    expect(tracker.method).toBe("Initial position");

    const afterE4 = new Chess();
    afterE4.move("e4");
    const tracked = tracker.accept({
      placement: placementOf(afterE4.fen()),
    });
    expect(tracked.fen()).toBe(afterE4.fen());
    expect(tracker.method).toBe("Legal move tracking");

    // Full history acceptance with selectedPly
    const afterE4E5 = new Chess();
    afterE4E5.move("e4");
    afterE4E5.move("e5");
    const full = tracker.accept({
      placement: placementOf(afterE4.fen()),
      moves: ["e4", "e5"],
      historyComplete: true,
      selectedPly: 1,
    });
    expect(full.fen()).toBe(afterE4.fen());
    expect(tracker.method).toBe("Move history");

    // Seed via PGN
    const seeded = tracker.seed("1. d4 d5 2. c4");
    expect(seeded.history()).toEqual(["d4", "d5", "c4"]);
    expect(positionFromText(DEFAULT_POSITION).fen()).toBe(DEFAULT_POSITION);
  });

  it("builds up to 3 validated TriptychStep cards with FEN after each ply", () => {
    const steps = buildTriptychSteps(DEFAULT_POSITION, [
      "e2e4",
      "e7e5",
      "g1f3",
      "b8c6",
    ]);
    expect(steps).toHaveLength(3);
    expect(steps[0]).toMatchObject({
      role: "your_move",
      san: "e4",
      from: "e2",
      to: "e4",
      conditional: false,
    });
    expect(steps[1]).toMatchObject({
      role: "opponent_reply",
      san: "e5",
      from: "e7",
      to: "e5",
      conditional: true,
    });
    expect(steps[2]).toMatchObject({
      role: "continuation",
      san: "Nf3",
      from: "g1",
      to: "f3",
      conditional: true,
    });

    // Verify each fenAfter matches chess.js replay
    const verify = new Chess();
    verify.move("e4");
    expect(steps[0].fenAfter).toBe(verify.fen());
    verify.move("e5");
    expect(steps[1].fenAfter).toBe(verify.fen());
    verify.move("Nf3");
    expect(steps[2].fenAfter).toBe(verify.fen());

    // Stops early on checkmate in PV
    const mateFen = "6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1";
    const mateSteps = buildTriptychSteps(mateFen, ["e1e8", "g8h8"]);
    expect(mateSteps).toHaveLength(1);
    expect(mateSteps[0].san).toBe("Re8#");
    expect(describePV(mateFen, ["e1e8", "g8h8"])).toHaveLength(1);
  });
});
