import { Chess, DEFAULT_POSITION } from "chess.js";
import { describe, expect, it } from "vitest";
import {
  buildCounterfactualReport,
  countForcingMoves,
  describeAdvantage,
  describeMoveConsequences,
  extractGroundedFacts,
  findHangingPieces,
  formatScore,
  validateAiOutputAgainstFacts,
} from "../src/facts.js";
import {
  AnalysisQueue,
  UciEngineController,
  normalizeScoreToWhite,
  parseUciInfoLine,
  type WorkerLike,
} from "../src/uci-engine.js";

/**
 * Deterministic in-memory UCI worker simulating Stockfish 19 responses.
 */
class FakeStockfishWorker implements WorkerLike {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  terminated = false;
  commands: string[] = [];
  private currentFen: string = DEFAULT_POSITION;
  private multiPv = 1;
  private delayMs: number;
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;
  private scoreMap: Record<string, { type: "cp" | "mate"; value: number; pv?: string[] }>;

  constructor(
    scoreMap: Record<
      string,
      { type: "cp" | "mate"; value: number; pv?: string[] }
    > = {},
    delayMs = 5,
  ) {
    this.scoreMap = scoreMap;
    this.delayMs = delayMs;
  }

  private emit(line: string): void {
    if (this.terminated) return;
    this.onmessage?.({ data: line });
  }

  postMessage(message: string): void {
    this.commands.push(message);
    if (message === "uci") {
      queueMicrotask(() => this.emit("id name Stockfish 19\nuciok"));
      return;
    }
    if (message === "isready") {
      queueMicrotask(() => this.emit("readyok"));
      return;
    }
    if (message.startsWith("setoption name MultiPV value ")) {
      this.multiPv = Number(message.split(" ").pop()) || 1;
      return;
    }
    if (message.startsWith("position fen ")) {
      const rest = message.slice("position fen ".length);
      const [fenPart, movesPart] = rest.split(" moves ");
      const board = new Chess(fenPart.trim());
      if (movesPart) {
        for (const uci of movesPart.trim().split(/\s+/)) {
          board.move({
            from: uci.slice(0, 2),
            to: uci.slice(2, 4),
            ...(uci[4] ? { promotion: uci[4] } : {}),
          });
        }
      }
      this.currentFen = board.fen();
      return;
    }
    if (message === "stop") {
      if (this.pendingTimer) {
        clearTimeout(this.pendingTimer);
        this.pendingTimer = null;
      }
      queueMicrotask(() => this.emit("bestmove 0000"));
      return;
    }
    if (message.startsWith("go ")) {
      const searchMovesMatch = message.match(/searchmoves\s+(.+)$/);
      const restricted = searchMovesMatch
        ? searchMovesMatch[1].trim().split(/\s+/)
        : null;

      this.pendingTimer = setTimeout(() => {
        this.pendingTimer = null;
        const board = new Chess(this.currentFen);
        const legal = board.moves({ verbose: true }).map((m) => ({
          uci: m.from + m.to + (m.promotion ?? ""),
          san: m.san,
        }));
        const pool = restricted
          ? legal.filter((m) => restricted.includes(m.uci))
          : legal;

        const ranked = pool
          .map((m, idx) => {
            const custom = this.scoreMap[m.uci];
            return {
              uci: m.uci,
              score: custom ?? { type: "cp" as const, value: 30 - idx * 15 },
              pv: custom?.pv ?? [m.uci],
            };
          })
          .sort((a, b) => {
            const aVal = a.score.type === "mate" ? 100000 * Math.sign(a.score.value) : a.score.value;
            const bVal = b.score.type === "mate" ? 100000 * Math.sign(b.score.value) : b.score.value;
            return bVal - aVal;
          });

        const count = Math.min(this.multiPv, ranked.length);
        for (let i = 0; i < count; i++) {
          const item = ranked[i];
          const scoreToken =
            item.score.type === "mate"
              ? `mate ${item.score.value}`
              : `cp ${item.score.value}`;
          this.emit(
            `info depth 14 multipv ${i + 1} score ${scoreToken} nodes 12000 pv ${item.pv.join(" ")}`,
          );
        }
        this.emit(`bestmove ${ranked[0]?.uci ?? "(none)"}`);
      }, this.delayMs);
    }
  }

  terminate(): void {
    this.terminated = true;
    if (this.pendingTimer) clearTimeout(this.pendingTimer);
  }
}

describe("facts & UCI engine", () => {
  it("formats White-perspective scores accurately", () => {
    expect(formatScore({ type: "cp", value: 145 })).toBe("+1.45");
    expect(formatScore({ type: "cp", value: -30 })).toBe("-0.30");
    expect(formatScore({ type: "cp", value: 0 })).toBe("0.00");
    expect(formatScore({ type: "mate", value: 3 })).toBe("M3");
    expect(formatScore({ type: "mate", value: -2 })).toBe("-M2");
  });

  it("normalizes UCI scores from side-to-move to White perspective", () => {
    expect(normalizeScoreToWhite({ type: "cp", value: 120 }, "w")).toEqual({
      type: "cp",
      value: 120,
    });
    expect(normalizeScoreToWhite({ type: "cp", value: 120 }, "b")).toEqual({
      type: "cp",
      value: -120,
    });
    expect(normalizeScoreToWhite({ type: "mate", value: 2 }, "b")).toEqual({
      type: "mate",
      value: -2,
    });

    const parsedBlack = parseUciInfoLine(
      "info depth 16 multipv 1 score cp 85 nodes 54321 pv e7e5 g1f3",
      "b",
    );
    expect(parsedBlack).toMatchObject({
      depth: 16,
      multipv: 1,
      score: { type: "cp", value: -85 },
      nodes: 54321,
      pv: ["e7e5", "g1f3"],
    });
  });

  it("extracts grounded chess.js and stockfish-19 facts for tactics, forks, castling, and 3-ply plans", () => {
    // Royal knight fork position
    const forkFen = "r3k2r/ppp2ppp/2n5/1N1q4/8/8/PPP2PPP/R2Q1RK1 w kq - 0 1";
    const facts = extractGroundedFacts(forkFen, {
      fen: forkFen,
      positionHash: "deadbeef12345678",
      depth: 18,
      elapsedMs: 500,
      stable: true,
      passes: 2,
      bestMove: {
        multipv: 1,
        uci: "b5c7",
        san: "Nxc7+",
        from: "b5",
        to: "c7",
        pvUci: ["b5c7", "e8d7", "c7d5"],
        pvSan: ["Nxc7+", "Kd7", "Nxd5"],
        score: { type: "cp", value: 780 },
        depth: 18,
      },
      candidates: [
        {
          multipv: 1,
          uci: "b5c7",
          san: "Nxc7+",
          from: "b5",
          to: "c7",
          pvUci: ["b5c7", "e8d7", "c7d5"],
          pvSan: ["Nxc7+", "Kd7", "Nxd5"],
          score: { type: "cp", value: 780 },
          depth: 18,
        },
        {
          multipv: 2,
          uci: "d1d5",
          san: "Qxd5",
          from: "d1",
          to: "d5",
          pvUci: ["d1d5"],
          pvSan: ["Qxd5"],
          score: { type: "cp", value: 520 },
          depth: 18,
        },
      ],
    });

    const joined = facts.map((f) => f.statement).join("\n");
    expect(joined).toContain("Nxc7+");
    expect(joined).toContain("check");
    expect(joined).toContain("fork");
    expect(joined).toContain("After Nxc7+, White is winning, by about 7.8 pawns.");
    expect(joined).not.toMatch(/depth|centipawn|\bcp\b/i);
    expect(joined).toContain("Plan: Nxc7+; if Black answers Kd7, then Nxd5 (the engine's line, not forced).");
    expect(facts.some((f) => f.verifiedBy === "chess.js")).toBe(true);
    expect(facts.some((f) => f.verifiedBy === "stockfish-19")).toBe(true);
  });

  it("extracts grounded facts for castling, en passant, promotion, double check, and endgame", () => {
    // Castling kingside
    const castleFen = "r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq - 0 1";
    const castleFacts = extractGroundedFacts(castleFen, {
      multipv: 1,
      uci: "e1g1",
      san: "O-O",
      from: "e1",
      to: "g1",
      pvUci: ["e1g1"],
      pvSan: ["O-O"],
      score: { type: "cp", value: 45 },
      depth: 15,
    });
    expect(castleFacts.some((f) => /castles kingside/i.test(f.statement))).toBe(true);

    // En passant
    const epFen = "4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1";
    const epFacts = extractGroundedFacts(epFen, {
      multipv: 1,
      uci: "e5d6",
      san: "exd6",
      from: "e5",
      to: "d6",
      pvUci: ["e5d6"],
      pvSan: ["exd6"],
      score: { type: "cp", value: 180 },
      depth: 14,
    });
    expect(epFacts.some((f) => /en passant/i.test(f.statement))).toBe(true);
    expect(epFacts.some((f) => f.category === "endgame")).toBe(true);

    // Promotion
    const promoFen = "7k/4P3/8/8/8/8/8/4K3 w - - 0 1";
    const promoFacts = extractGroundedFacts(promoFen, {
      multipv: 1,
      uci: "e7e8q",
      san: "e8=Q+",
      from: "e7",
      to: "e8",
      promotion: "q",
      pvUci: ["e7e8q"],
      pvSan: ["e8=Q+"],
      score: { type: "mate", value: 4 },
      depth: 16,
    });
    expect(promoFacts.some((f) => /promoting to a Queen/i.test(f.statement))).toBe(true);
    expect(promoFacts.some((f) => /gives check/i.test(f.statement))).toBe(true);

    // Double check: Rook on e1 + Knight on e4 moving to f6 (discovered Re1 + direct Nf6 check on Ke8)
    const doubleCheckFen = "4k3/8/8/8/4N3/8/8/4R1K1 w - - 0 1";
    const dblFacts = extractGroundedFacts(doubleCheckFen, {
      multipv: 1,
      uci: "e4f6",
      san: "Nf6+",
      from: "e4",
      to: "f6",
      pvUci: ["e4f6"],
      pvSan: ["Nf6+"],
      score: { type: "cp", value: 350 },
      depth: 14,
    });
    expect(dblFacts.some((f) => /double check/i.test(f.statement))).toBe(true);
  });

  it("catches hallucinated moves while allowing verified PV moves and square references", () => {
    const allowedPv = ["e4", "e5", "Nf3", "Nc6"];

    // Clean grounded text referencing legal move + PV follow-ups + square names
    const cleanText =
      "Play e4 to control d5 and f5. If Black replies e5, continue Nf3 developing the knight from g1 to f3 before Nc6.";
    expect(
      validateAiOutputAgainstFacts(cleanText, DEFAULT_POSITION, allowedPv),
    ).toEqual({
      grounded: true,
      hallucinatedMoves: [],
    });

    // Hallucinated illegal moves (Qh7#, Bf7+, O-O, play e5 as White from start)
    const hallucinatedText =
      "White should immediately play Qh7# or castle O-O, and avoid Bf7+ or play e5.";
    const check = validateAiOutputAgainstFacts(
      hallucinatedText,
      DEFAULT_POSITION,
      ["Nf3"],
    );
    expect(check.grounded).toBe(false);
    expect(check.hallucinatedMoves).toContain("Qh7#");
    expect(check.hallucinatedMoves).toContain("O-O");
    expect(check.hallucinatedMoves).toContain("Bf7+");
    expect(check.hallucinatedMoves).toContain("e5");
  });

  it("runs adaptive multi-pass analysis and counterfactual planner on mock UCI worker", async () => {
    const worker = new FakeStockfishWorker({
      e2e4: { type: "cp", value: 45, pv: ["e2e4", "e7e5", "g1f3"] },
      d2d4: { type: "cp", value: 35, pv: ["d2d4", "d7d5", "c2c4"] },
      a2a3: { type: "cp", value: -95, pv: ["a2a3", "e7e5"] },
      e7e5: { type: "cp", value: 95, pv: ["e7e5", "g1f3"] },
      d7d5: { type: "cp", value: 85, pv: ["d7d5", "d2d4"] },
    });
    const engine = new UciEngineController(worker);
    const progressPasses: number[] = [];

    const adaptive = await engine.runAdaptiveAnalysis(DEFAULT_POSITION, {
      profile: "bullet",
      onProgress: (_candidates, pass) => progressPasses.push(pass),
    });

    expect(adaptive.bestMove.uci).toBe("e2e4");
    expect(adaptive.bestMove.san).toBe("e4");
    expect(adaptive.passes).toBe(2);
    expect(adaptive.stable).toBe(true);
    expect(adaptive.candidates.length).toBeGreaterThanOrEqual(2);
    expect(progressPasses).toContain(1);
    expect(progressPasses).toContain(2);

    const report = await buildCounterfactualReport(
      engine,
      DEFAULT_POSITION,
      adaptive.bestMove,
      "a2a3",
      400,
    );

    expect(report.alternativeMove.san).toBe("a3");
    expect(report.cpLoss).toBe(140);
    expect(report.opponentReplies.length).toBe(2);
    // Opponent replies after a3 are Black to move, so positive Black score -> negative White score
    expect(report.opponentReplies[0].score.value).toBeLessThan(0);
    expect(report.facts.length).toBeGreaterThanOrEqual(2);

    engine.terminate();
  });

  it("preempts background analysis for live priority tasks and resumes background work", async () => {
    const worker = new FakeStockfishWorker(
      { e2e4: { type: "cp", value: 40, pv: ["e2e4"] } },
      25,
    );
    const engine = new UciEngineController(worker);
    await engine.init();

    const queue = new AnalysisQueue(engine);
    const completionOrder: string[] = [];

    const bgPromise = queue
      .enqueue(
        (signal) =>
          engine.analyze({
            fen: DEFAULT_POSITION,
            movetimeMs: 200,
            signal,
          }),
        { priority: 10 },
      )
      .then((res) => {
        completionOrder.push("background");
        return res;
      });

    const livePromise = queue
      .enqueue(
        (signal) =>
          engine.analyze({
            fen: DEFAULT_POSITION,
            movetimeMs: 200,
            signal,
          }),
        { priority: 100 },
      )
      .then((res) => {
        completionOrder.push("live");
        return res;
      });

    const [liveRes, bgRes] = await Promise.all([livePromise, bgPromise]);
    expect(liveRes.bestMove.uci).toBe("e2e4");
    expect(bgRes.bestMove.uci).toBe("e2e4");
    expect(completionOrder).toEqual(["live", "background"]);

    queue.close();
    engine.terminate();
  });
});

describe("move consequences", () => {
  it("describes a quiet developing move without inventing anything", () => {
    const nf3 = describeMoveConsequences(DEFAULT_POSITION, "Nf3");
    expect(nf3).toMatchObject({
      san: "Nf3",
      uci: "g1f3",
      color: "w",
      pieceName: "knight",
      from: "g1",
      to: "f3",
      captured: null,
      castle: null,
      givesCheck: false,
      givesMate: false,
      materialDelta: 0,
      hangingAfter: [],
    });
    expect(describeMoveConsequences(DEFAULT_POSITION, "g1f3").san).toBe("Nf3");
  });

  it("reports captures, material change and checkmate", () => {
    // Scholar's mate: Qxf7# takes a pawn and mates.
    const fen = "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4";
    const mate = describeMoveConsequences(fen, "Qxf7#");
    expect(mate.captured).toMatchObject({ name: "pawn", square: "f7", value: 1 });
    expect(mate.capturedWasDefended).toBe(false);
    expect(mate.materialDelta).toBe(1);
    expect(mate.givesCheck).toBe(true);
    expect(mate.givesMate).toBe(true);
  });

  it("only calls a capture defended when a recapture is legal", () => {
    // Bd2 cannot recapture on e3 while Bc3 pins it to Ke1.
    const pinned = "7k/8/8/8/3p4/P1b1Q3/3B4/4K3 b - - 0 1";
    expect(describeMoveConsequences(pinned, "dxe3").capturedWasDefended).toBe(false);
    const unpinned = pinned.replace("P1b1Q3", "P3Q3");
    expect(describeMoveConsequences(unpinned, "dxe3").capturedWasDefended).toBe(true);
  });

  it("finds a knight fork of king and rook", () => {
    const fen = "r3k3/8/8/1N6/8/8/8/4K3 w - - 0 1";
    const fork = describeMoveConsequences(fen, "Nc7+");
    expect(fork.givesCheck).toBe(true);
    expect(fork.attackedTargets.map((t) => `${t.name}@${t.square}`).sort()).toEqual([
      "king@e8",
      "rook@a8",
    ]);
  });

  it("flags a piece left undefended after the move", () => {
    // After 1.e4 e5 2.Bc4 d5 the d5 pawn attacks the c4 bishop; the quiet 3.Nc3
    // leaves the bishop attacked by a cheaper piece.
    const fen = "rnbqkbnr/ppp2ppp/8/3pp3/2B1P3/8/PPPP1PPP/RNBQK1NR w KQkq - 0 3";
    const nc3 = describeMoveConsequences(fen, "Nc3");
    expect(nc3.hangingAfter.some((p) => p.name === "bishop" && p.square === "c4")).toBe(true);
    expect(findHangingPieces(new Chess(fen), "w").map((p) => p.square)).toContain("c4");
  });

  it("notices a move that protects an attacked piece or moves it out of danger", () => {
    // 1.e4 e5 2.Nf3: the e5 pawn is attacked and unprotected.
    const fen = "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2";
    const nc6 = describeMoveConsequences(fen, "Nc6");
    expect(nc6.protectedPieces.map((p) => `${p.name}@${p.square}`)).toEqual(["pawn@e5"]);
    expect(nc6.escapedAttack).toBe(false);
    // The c4 bishop attacked by the d5 pawn steps away to b5.
    const away = describeMoveConsequences(
      "rnbqkbnr/ppp2ppp/8/3pp3/2B1P3/8/PPPP1PPP/RNBQK1NR w KQkq - 0 3",
      "Bb5+",
    );
    expect(away.escapedAttack).toBe(true);
  });

  it("describes castling", () => {
    const fen = "r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4";
    expect(describeMoveConsequences(fen, "O-O").castle).toBe("kingside");
  });

  it("counts checks and captures for the side to move", () => {
    // White: Rd8# is the only check and Rxa5 the only capture.
    const fen = "6k1/5ppp/8/p7/8/8/5PPP/R2R2K1 w - - 0 1";
    expect(countForcingMoves(fen)).toEqual({ checks: 1, captures: 1 });
  });

  it("rejects an illegal move", () => {
    expect(() => describeMoveConsequences(DEFAULT_POSITION, "Qh5")).toThrow();
  });

  it("puts engine scores into plain words", () => {
    expect(describeAdvantage({ type: "cp", value: 20 })).toBe("the position is about equal");
    expect(describeAdvantage({ type: "cp", value: 60 })).toBe("White is slightly better");
    expect(describeAdvantage({ type: "cp", value: -180 })).toBe("Black is clearly better");
    expect(describeAdvantage({ type: "cp", value: 450 })).toBe("White is winning");
    expect(describeAdvantage({ type: "mate", value: -2 })).toBe(
      "Black can force mate in 2 moves",
    );
    expect(describeAdvantage({ type: "mate", value: 1 })).toBe(
      "White can force mate in 1 move",
    );
  });
});
