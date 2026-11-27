import { Chess, DEFAULT_POSITION } from "chess.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import endgamePgn from "../../../examples/opponent-twin-endgame.pgn?raw";
import {
  AnalysisQueue,
  CURATED_OFFLINE_PGN_PACKS,
  CURATED_OFFLINE_TWINS,
  OpponentImportError,
  PRESET_AGENTS,
  UciEngineController,
  DEFAULT_IMPORT_GAMES,
  MAX_IMPORT_GAMES,
  MIN_BOOK_SIGHTINGS,
  RATE_LIMIT_FALLBACK_GAMES,
  RATE_LIMIT_WAIT_MS,
  abortableWait,
  createSeededRandom,
  STRENGTH_BANDS,
  TWIN_SEARCH_DEPTH,
  measuredRating,
  moverWinPercent,
  strengthLevelName,
  strengthModelProbabilities,
  fetchChessComOpponentGames,
  listPgnPlayers,
  type OpponentImportProgress,
  fetchLichessOpponentGames,
  parseMultiPgn,
  repetitionKey,
  selectTwinBookMove,
  selectTwinMove,
  synthesizeOpponentTwin,
  toOpponentImportErrorState,
  trimOpeningBookForSync,
  twinSearchSettings,
  type AnalysisResult,
  type AnalyzeOptions,
  type OpponentTwinProfile,
  type WorkerLike,
} from "../src/index.js";

class StallingThenDelayedBestmoveWorker implements WorkerLike {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  commands: string[] = [];
  private goCount = 0;

  private emit(line: string): void {
    this.onmessage?.({ data: line });
  }

  postMessage(message: string): void {
    this.commands.push(message);
    if (message === "uci") {
      queueMicrotask(() => this.emit("uciok"));
      return;
    }
    if (message === "isready") {
      // Simulate Stockfish flushing a late stale bestmove from the stalled search right before readyok
      setTimeout(() => {
        if (this.goCount === 1) {
          this.emit("bestmove a2a3");
        }
        this.emit("readyok");
      }, 20);
      return;
    }
    if (message.startsWith("go ")) {
      this.goCount++;
      if (this.goCount === 2) {
        // Second search responds normally with e2e4
        setTimeout(() => {
          this.emit("info depth 12 multipv 1 score cp 45 pv e2e4 e7e5");
          this.emit("bestmove e2e4");
        }, 40);
      }
      // First search stalls intentionally (ignores go and stop)
    }
  }

  terminate(): void {
    this.onmessage = null;
  }
}

afterEach(() => {
  vi.useRealTimers();
});

describe("UCI Watchdog Drain", () => {
  it("drains late bestmove/readyok after watchdog cancellation so stale bestmove cannot leak into next search", async () => {
    vi.useFakeTimers();
    const worker = new StallingThenDelayedBestmoveWorker();
    const engine = new UciEngineController(worker);

    const firstPromise = engine.analyze({
      fen: DEFAULT_POSITION,
      movetimeMs: 100,
    });
    // Attach rejection handler immediately so Vitest doesn't flag unhandled rejection during fake timer advance
    const caught = firstPromise.catch((err: Error) => err);

    // Advance past init microtasks + watchdog (100 + 3500) + fallbackTimer (1200)
    await vi.advanceTimersByTimeAsync(4850);
    const err = await caught;
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain("timed out");

    // Start second search immediately; it must await drainCancelledSearch and drop stale a2a3!
    const secondPromise = engine.analyze({
      fen: DEFAULT_POSITION,
      movetimeMs: 100,
    });
    await vi.advanceTimersByTimeAsync(100);
    const secondResult = await secondPromise;
    expect(secondResult.bestMove.uci).toBe("e2e4");

    engine.terminate();
  });
});

describe("Multi-PGN Parser & Behavioral Opponent Twin Synthesizer", () => {
  it("fits and preserves each selected player's R9 endgame style from the complete example PGN", () => {
    const parsed = parseMultiPgn(endgamePgn);
    const ava = synthesizeOpponentTwin(parsed.games, "Ava Example");
    const blair = synthesizeOpponentTwin(parsed.games, "Blair Example");

    expect(ava.r9Style?.moves).toBe(14);
    expect(blair.r9Style?.moves).toBe(13);
    expect(ava.r9Style?.weights).toHaveLength(10);
    expect(blair.r9Style?.weights).toHaveLength(10);
    expect(ava.r9Style?.weights.every(Number.isFinite)).toBe(true);
    expect(blair.r9Style?.weights.every(Number.isFinite)).toBe(true);
    expect(ava.r9Style?.weights).not.toEqual(blair.r9Style?.weights);

    const afterE4 = new Chess();
    afterE4.move("e4");
    expect(
      blair.openingBookBlack[repetitionKey(afterE4)]?.some(
        (edge) => edge.uci === "e7e5",
      ),
    ).toBe(true);
    const outsideBlairBook = new Chess();
    outsideBlairBook.move("e4");
    outsideBlairBook.move("e5");
    outsideBlairBook.move("a3");
    expect(
      selectTwinBookMove(blair, outsideBlairBook.fen(), 4),
    ).toBeNull();

    const saved = JSON.parse(JSON.stringify(ava)) as OpponentTwinProfile;
    expect(saved.r9Style).toEqual(ava.r9Style);

    const shortPgn = parseMultiPgn(
      '[Event "Opening only"]\n[White "Ava Example"]\n[Black "Blair Example"]\n[Result "*"]\n\n1. e4 e5 *',
    );
    const shortTwin = synthesizeOpponentTwin(shortPgn.games, "Ava Example");
    expect(shortTwin.r9Style).toBeUndefined();

  });

  it("splits multi-game PGNs with comments/clocks/NAGs, filters variants, and auto-detects focus player", () => {
    const pgn = `
[Event "Live Blitz"]
[White "AlexClub"]
[Black "OpponentOne"]
[Result "1-0"]
[WhiteElo "1620"]
[BlackElo "1590"]
[ECO "C50"]
[Opening "Italian Game"]

1. e4 {[%clk 0:03:00] Comment with [Event "Fake"] and 1-0 inside} e5 $1 2. Nf3 Nc6 (2... d6 3. d4) 3. Bc4 Bc5 4. O-O Nf6 5. d3 d6 1-0

[Event "Variant Game"]
[White "AlexClub"]
[Black "OpponentTwo"]
[Variant "Chess960"]
[Result "0-1"]

1. e4 e5 0-1

[Event "Live Rapid"]
[White "OpponentThree"]
[Black "AlexClub"]
[Result "0-1"]
[WhiteElo "1660"]
[BlackElo "1680"]
[ECO "B20"]
[Opening "Sicilian Defense"]

1. e4 c5 ; inline comment
2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 6. Bg5 e6 7. f4 Qb6 0-1
`;

    const parsed = parseMultiPgn(pgn);
    expect(parsed.games).toHaveLength(2);
    expect(parsed.skippedNonStandard).toBe(1);
    expect(parsed.warnings[0]).toContain("Filtered 1 non-standard");
    expect(parsed.detectedPlayerName).toBe("AlexClub");
    expect(parsed.games[0].whiteElo).toBe(1620);
    expect(parsed.games[1].opening).toBe("Sicilian Defense");

    const twin = synthesizeOpponentTwin(parsed.games, parsed.detectedPlayerName!);
    expect(twin.gameCount).toBe(2);
    expect(twin.style.targetElo).toBe(1650);
    expect(twin.style.ratingSource).toBe("player_games");
    expect(measuredRating(twin)).toBe(1650);
    expect(twin.topOpenings.length).toBeGreaterThanOrEqual(2);
    expect(twin.style.styleLabel.length).toBeGreaterThan(3);
  });

  it("labels where a twin's rating comes from: games, profile, or only a strength setting", () => {
    const unrated = parseMultiPgn(`[White "NoRating"][Black "X"][Result "1-0"]\n1. e4 e5 1-0`, "NoRating");
    const fromNothing = synthesizeOpponentTwin(unrated.games, "NoRating");
    expect(fromNothing.style.ratingSource).toBe("strength_setting");
    expect(measuredRating(fromNothing)).toBeNull();
    const fromProfile = synthesizeOpponentTwin(unrated.games, "NoRating", { fallbackElo: 1430 });
    expect(fromProfile.style.ratingSource).toBe("player_profile");
    expect(measuredRating(fromProfile)).toBe(1430);
    // A twin saved before ratingSource existed: measured unless it is a preset.
    const legacy = { ...fromProfile, style: { ...fromProfile.style, ratingSource: undefined } };
    expect(measuredRating(legacy)).toBe(1430);
    expect(measuredRating({ ...legacy, source: "preset" })).toBeNull();
  });

  it("merges transposed move orders via repetitionKey in the Opening Book Trie", () => {
    const transposedPgn = `
[White "Transposer"]
[Black "OpponentA"]
[Result "1-0"]
1. d4 Nf6 2. c4 e6 3. Nc3 Bb4 1-0

[White "Transposer"]
[Black "OpponentB"]
[Result "1/2-1/2"]
1. c4 Nf6 2. d4 e6 3. Nf3 d5 1/2-1/2
`;
    const parsed = parseMultiPgn(transposedPgn, "Transposer");
    const twin = synthesizeOpponentTwin(parsed.games, "Transposer");

    // After 1. d4 Nf6 2. c4 e6 vs 1. c4 Nf6 2. d4 e6, both games reach the exact same repetitionKey!
    const board = new Chess();
    board.move("d4");
    board.move("Nf6");
    board.move("c4");
    board.move("e6");
    const transposedKey = repetitionKey(board);

    const edges = twin.openingBookWhite[transposedKey];
    expect(edges).toBeDefined();
    const totalCount = edges.reduce((s, e) => s + e.count, 0);
    expect(totalCount).toBe(2);
    expect(edges.map((e) => e.san).sort()).toEqual(["Nc3", "Nf3"]);
  });

  it("extracts distinct behavioral styles between Paul Morphy and Capablanca offline packs", () => {
    expect(CURATED_OFFLINE_TWINS).toHaveLength(2);
    const morphy = CURATED_OFFLINE_TWINS[0];
    const capablanca = CURATED_OFFLINE_TWINS[1];

    expect(morphy.gameCount).toBe(5);
    expect(capablanca.gameCount).toBe(5);
    // Historical packs carry no invented ratings; they play at the Strong level setting.
    for (const pack of CURATED_OFFLINE_PGN_PACKS) {
      expect(pack.pgn).not.toMatch(/Elo\s*"/);
    }
    for (const twin of [morphy, capablanca]) {
      expect(twin.style.ratingSource).toBe("strength_setting");
      expect(measuredRating(twin)).toBeNull();
      expect(strengthLevelName(twin.style.targetElo)).toBe("Strong");
    }
    expect(morphy.style.aggression).toBeGreaterThan(capablanca.style.aggression);
    expect(morphy.style.tacticalSharpness).toBeGreaterThan(
      capablanca.style.tacticalSharpness,
    );
    expect(capablanca.style.averageGameLength).toBeGreaterThan(
      morphy.style.averageGameLength,
    );
    expect(morphy.style.styleLabel).toBe("Sharp Attacker");
    expect(["Endgame Grinder", "Solid Positional"]).toContain(
      capablanca.style.styleLabel,
    );
  });

  it("names the 4 preset levels plainly, never as a rating, and keeps their books legal", () => {
    expect(PRESET_AGENTS.map((a) => a.name)).toEqual(["Beginner", "Casual", "Club", "Strong"]);
    expect(PRESET_AGENTS.map((a) => a.id)).toEqual([
      "preset-beginner",
      "preset-casual",
      "preset-club",
      "preset-master",
    ]);
    for (const agent of PRESET_AGENTS) {
      expect(agent.name).not.toMatch(/\d/);
      expect(agent.style.ratingSource).toBe("strength_setting");
      expect(measuredRating(agent)).toBeNull();
      expect(strengthLevelName(agent.style.targetElo)).toBe(agent.name);
    }
    // Each level uses its own fitted band, and expected loss falls as the level rises.
    const losses = [0, 2, 6, 15, 35];
    const expectedLoss = PRESET_AGENTS.map((a) =>
      strengthModelProbabilities(losses, twinSearchSettings(a.style.targetElo).model).reduce(
        (acc, p, i) => acc + p * losses[i],
        0,
      ),
    );
    for (let i = 1; i < expectedLoss.length; i++) expect(expectedLoss[i]).toBeLessThan(expectedLoss[i - 1]);
    expect(STRENGTH_BANDS.map((b) => b.ratingCentre)).toEqual(PRESET_AGENTS.map((a) => a.style.targetElo));

    for (const agent of PRESET_AGENTS) {
      for (const [fenKey, edges] of Object.entries(agent.openingBookWhite)) {
        const board = new Chess(`${fenKey} 0 1`);
        const legalUcis = new Set(
          board.moves({ verbose: true }).map((m) => m.from + m.to + (m.promotion ?? "")),
        );
        expect(edges.length).toBeGreaterThan(0);
        for (const edge of edges) {
          expect(legalUcis.has(edge.uci)).toBe(true);
        }
      }
      for (const [fenKey, edges] of Object.entries(agent.openingBookBlack)) {
        const board = new Chess(`${fenKey} 0 1`);
        const legalUcis = new Set(
          board.moves({ verbose: true }).map((m) => m.from + m.to + (m.promotion ?? "")),
        );
        expect(edges.length).toBeGreaterThan(0);
        for (const edge of edges) {
          expect(legalUcis.has(edge.uci)).toBe(true);
        }
      }
    }
  });
});

describe("Twin Move Selector & Anti-Absurdity Gate", () => {
  it("samples from the opening book without querying the engine", async () => {
    const pgn = `
[White "BookTwin"][Black "A"][Result "1-0"]
1. e4 e5 2. Nf3 Nc6 1-0

[White "BookTwin"][Black "B"][Result "1-0"]
1. e4 e5 2. Bc4 Nc6 1-0
`;
    const parsed = parseMultiPgn(pgn, "BookTwin");
    const twin = synthesizeOpponentTwin(parsed.games, "BookTwin");

    const mockEngine = {
      async analyze(): Promise<AnalysisResult> {
        throw new Error("Should not query engine on N>=2 opening book hit");
      },
    };

    const board = new Chess();
    board.move("e4");
    board.move("e5");

    const decision = await selectTwinMove(
      mockEngine,
      null,
      twin,
      board.fen(),
      3,
      { random: () => 0.1 },
    );
    expect(decision.source).toBe("opening_book");
    expect(decision.bookTotal).toBe(2);
    expect(decision.rationale).toBe("Played in 1 of 2 games");
    expect(["Nf3", "Bc4"]).toContain(decision.san);
  });

  it("gives a hanging queen or an allowed mate only the small chance fitted to players of that level", async () => {
    const clubTwin: OpponentTwinProfile = PRESET_AGENTS.find(
      (a) => a.name === "Club",
    )!;
    // Out-of-book middlegame position
    const fen = "r1bq1rk1/ppp2ppp/2np1n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQ1RK1 w - - 0 7";

    const mockEngine = {
      async analyze(): Promise<AnalysisResult> {
        const candidates = [
          {
            multipv: 1,
            uci: "c1g5",
            san: "Bg5",
            from: "c1",
            to: "g5",
            pvUci: ["c1g5", "h7h6", "g5h4"],
            pvSan: ["Bg5", "h6", "Bh4"],
            score: { type: "cp" as const, value: 45 },
            depth: 16,
          },
          {
            multipv: 2,
            uci: "h2h3",
            san: "h3",
            from: "h2",
            to: "h3",
            pvUci: ["h2h3", "a7a6"],
            pvSan: ["h3", "a6"],
            score: { type: "cp" as const, value: 20 },
            depth: 16,
          },
          {
            multipv: 3,
            uci: "d1d2",
            san: "Qd2",
            from: "d1",
            to: "d2",
            pvUci: ["d1d2"],
            pvSan: ["Qd2"],
            score: { type: "cp" as const, value: -855 }, // -900cp blunder!
            depth: 16,
          },
          {
            multipv: 4,
            uci: "g1h1",
            san: "Kh1",
            from: "g1",
            to: "h1",
            pvUci: ["g1h1"],
            pvSan: ["Kh1"],
            score: { type: "mate" as const, value: -2 }, // Allows forced mate in 2!
            depth: 16,
          },
        ];
        return {
          fen,
          positionHash: "hash1234567890ab",
          bestMove: candidates[0],
          candidates,
          depth: 16,
          elapsedMs: 120,
          stable: true,
          passes: 1,
        };
      },
    };

    const dummyQueue = new AnalysisQueue({ stop: () => undefined });
    const predicted = await selectTwinMove(mockEngine, dummyQueue, clubTwin, fen, 15, { mode: "predict" });
    expect(predicted.san).toBe("Bg5");
    expect(predicted.candidatesConsidered).toBe(4);

    // The list is exactly the fitted curve applied to the winning-percentage losses.
    const { candidates } = await mockEngine.analyze();
    const wins = candidates.map((c) => moverWinPercent(c.score, "w"));
    const best = Math.max(...wins);
    const expected = strengthModelProbabilities(
      wins.map((w) => best - w),
      twinSearchSettings(clubTwin.style.targetElo).model,
    );
    const byUci = new Map(predicted.probabilities.map((p) => [p.uci, p.probability]));
    candidates.forEach((c, i) => expect(byUci.get(c.uci)).toBeCloseTo(expected[i], 12));
    expect(byUci.get("d1d2")!).toBeLessThan(0.05);
    expect(byUci.get("g1h1")!).toBeLessThan(0.05);
    expect(byUci.get("c1g5")!).toBeGreaterThan(byUci.get("h2h3")!);

    // Sampling over evenly spread draws picks moves in proportion to that list.
    const draws = 200;
    let blunders = 0;
    for (let i = 0; i < draws; i++) {
      const decision = await selectTwinMove(mockEngine, dummyQueue, clubTwin, fen, 15, {
        random: () => (i + 0.5) / draws,
      });
      if (decision.uci === "d1d2" || decision.uci === "g1h1") blunders++;
    }
    const blunderMass = byUci.get("d1d2")! + byUci.get("g1h1")!;
    expect(Math.abs(blunders / draws - blunderMass)).toBeLessThanOrEqual(1 / draws + 1e-9);
    dummyQueue.close();
  }, 30_000);
});

describe("Twin predict mode and probability list", () => {
  const middlegameFen = "r1bq1rk1/ppp2ppp/2np1n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQ1RK1 w - - 0 7";
  const cand = (uci: string, san: string, score: { type: "cp" | "mate"; value: number }, multipv: number) => ({
    multipv,
    uci,
    san,
    from: uci.slice(0, 2),
    to: uci.slice(2, 4),
    pvUci: [uci],
    pvSan: [san],
    score,
    depth: 12,
  });
  const recordingEngine = (calls: AnalyzeOptions[]) => ({
    async analyze(options: AnalyzeOptions): Promise<AnalysisResult> {
      calls.push(options);
      const candidates = [
        cand("c1g5", "Bg5", { type: "cp", value: 45 }, 1),
        cand("h2h3", "h3", { type: "cp", value: 38 }, 2),
        cand("a2a3", "a3", { type: "cp", value: 20 }, 3),
        cand("d1d2", "Qd2", { type: "cp", value: -855 }, 4),
        cand("g1h1", "Kh1", { type: "mate", value: -2 }, 5),
      ];
      return {
        fen: middlegameFen,
        positionHash: "hash-predict",
        bestMove: candidates[0],
        candidates,
        depth: options.depth ?? 0,
        elapsedMs: 5,
        stable: true,
        passes: 1,
      };
    },
  });

  it("predicts the most frequent book move and samples from the same probability list", async () => {
    const pgn = `
[White "Repeater"][Black "A"][Result "1-0"]
1. e4 e5 2. Nf3 Nc6 1-0

[White "Repeater"][Black "B"][Result "0-1"]
1. e4 e5 2. Nf3 Nf6 0-1

[White "Repeater"][Black "C"][Result "1-0"]
1. e4 e5 2. Bc4 Nc6 1-0
`;
    const parsed = parseMultiPgn(pgn, "Repeater");
    const twin = synthesizeOpponentTwin(parsed.games, "Repeater");
    const noEngine = {
      async analyze(): Promise<AnalysisResult> {
        throw new Error("The book covers this position; the engine must not run.");
      },
    };
    const board = new Chess();
    board.move("e4");
    board.move("e5");

    for (const r of [0.01, 0.5, 0.99]) {
      const predicted = await selectTwinMove(noEngine, null, twin, board.fen(), 3, {
        mode: "predict",
        random: () => r,
      });
      expect(predicted.san).toBe("Nf3");
      expect(predicted.source).toBe("opening_book");
    }

    const reference = await selectTwinMove(noEngine, null, twin, board.fen(), 3, { mode: "predict" });
    const probs = reference.probabilities;
    expect(probs.map((p) => p.san)).toEqual(["Nf3", "Bc4"]);
    expect(probs.reduce((acc, p) => acc + p.probability, 0)).toBeCloseTo(1, 12);
    expect(probs[0].probability).toBeGreaterThan(probs[1].probability);

    // The sampler splits [0, 1) exactly by the listed probabilities.
    const p0 = probs[0].probability;
    const justBelow = await selectTwinMove(noEngine, null, twin, board.fen(), 3, { random: () => p0 - 1e-6 });
    const justAbove = await selectTwinMove(noEngine, null, twin, board.fen(), 3, { random: () => p0 + 1e-6 });
    expect(justBelow.san).toBe("Nf3");
    expect(justAbove.san).toBe("Bc4");
    const rand = createSeededRandom(99);
    const draws = 300;
    let nf3 = 0;
    for (let i = 0; i < draws; i++) {
      const sampled = await selectTwinMove(noEngine, null, twin, board.fen(), 3, { random: rand });
      if (sampled.san === "Nf3") nf3++;
    }
    // 300 draws: standard error about 0.028, so 0.11 is a 4-SE tolerance.
    expect(Math.abs(nf3 / draws - p0)).toBeLessThan(0.11);
  });

  it("scores every legal move at one fixed depth, never by time, and sharpens with level", async () => {
    const calls: AnalyzeOptions[] = [];
    const engine = recordingEngine(calls);
    const bestShare: number[] = [];
    for (const agent of PRESET_AGENTS) {
      const decision = await selectTwinMove(engine, null, agent, middlegameFen, 40, { mode: "predict" });
      bestShare.push(decision.probabilities[0].probability);
    }
    const legal = new Chess(middlegameFen).moves().length;
    expect(calls.map((c) => c.depth)).toEqual(PRESET_AGENTS.map(() => TWIN_SEARCH_DEPTH));
    expect(calls.every((c) => c.multiPv === legal && c.movetimeMs === undefined && c.pvLength === 1)).toBe(true);
    // Stronger levels put more weight on the best move.
    for (let i = 1; i < bestShare.length; i++) expect(bestShare[i]).toBeGreaterThan(bestShare[i - 1]);
    // Ratings outside the fitted range use the nearest fitted band.
    expect(twinSearchSettings(2800).model).toEqual(twinSearchSettings(STRENGTH_BANDS[STRENGTH_BANDS.length - 1].ratingCentre).model);
  });

  it("predict returns the top of the probability list, and every scored move stays possible", async () => {
    const club = PRESET_AGENTS[2];
    const engine = recordingEngine([]);
    const predicted = await selectTwinMove(engine, null, club, middlegameFen, 40, {
      mode: "predict",
      random: () => 0.999,
    });
    const listed = predicted.probabilities.map((p) => p.uci);
    expect(predicted.uci).toBe(listed[0]);
    expect(predicted.uci).toBe("c1g5");
    expect(listed).toHaveLength(5);
    expect(predicted.probabilities.every((p) => p.probability > 0)).toBe(true);
    expect(predicted.probabilities.reduce((acc, p) => acc + p.probability, 0)).toBeCloseTo(1, 12);
    for (let i = 1; i < predicted.probabilities.length; i++) {
      expect(predicted.probabilities[i - 1].probability).toBeGreaterThanOrEqual(
        predicted.probabilities[i].probability,
      );
    }

    // Sampling with a high draw may pick a lower-ranked move, but only one from the same list.
    const sampled = await selectTwinMove(engine, null, club, middlegameFen, 40, { random: () => 0.999 });
    expect(listed).toContain(sampled.uci);
  });
});

describe("Lichess & Chess.com Live Importers (Mocked Network & Fallbacks)", () => {
  it("imports Lichess NDJSON stream serially, filters non-standard variants, and guards AI games", async () => {
    const calledUrls: string[] = [];
    const ndjsonLines = [
      JSON.stringify({
        id: "g1",
        rated: true,
        variant: "standard",
        speed: "blitz",
        perf: "blitz",
        createdAt: 1700000000000,
        lastMoveAt: 1700000100000,
        status: "mate",
        winner: "white",
        players: {
          white: { user: { id: "alexhero", name: "AlexHero" }, rating: 1720 },
          black: { user: { id: "rival", name: "Rival" }, rating: 1710 },
        },
        opening: { eco: "C50", name: "Italian Game", ply: 5 },
        moves: "e4 e5 Nf3 Nc6 Bc4 Bc5",
      }),
      JSON.stringify({
        id: "g2",
        rated: false,
        variant: "chess960",
        speed: "blitz",
        perf: "chess960",
        createdAt: 1700000200000,
        lastMoveAt: 1700000300000,
        status: "resign",
        winner: "black",
        players: {
          white: { user: { id: "alexhero", name: "AlexHero" }, rating: 1700 },
          black: { aiLevel: 3 }, // AI game omits user
        },
        moves: "e4 e5",
      }),
      JSON.stringify({
        id: "g3",
        rated: false,
        variant: "standard",
        speed: "rapid",
        perf: "rapid",
        createdAt: 1700000400000,
        lastMoveAt: 1700000500000,
        status: "resign",
        winner: "black",
        players: {
          white: { aiLevel: 4 }, // AI game omits user
          black: { user: { id: "alexhero", name: "AlexHero" }, rating: 1740 },
        },
        opening: { eco: "B20", name: "Sicilian Defense", ply: 2 },
        moves: "e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6",
      }),
    ].join("\n");

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.includes("/api/user/")) {
        return new Response(
          JSON.stringify({
            id: "alexhero",
            username: "AlexHero",
            perfs: { blitz: { games: 100, rating: 1730, rd: 45, prog: 5 } },
          }),
          { status: 200 },
        );
      }
      return new Response(ndjsonLines, { status: 200 });
    };

    const result = await fetchLichessOpponentGames("AlexHero", {
      fetchFn: mockFetch,
    });
    expect(calledUrls).toHaveLength(2);
    expect(calledUrls[0]).toBe("https://lichess.org/api/user/AlexHero");
    expect(calledUrls[1]).toContain("pgnInJson=true&opening=true");
    expect(result.games).toHaveLength(2);
    expect(result.warnings).toContain("Filtered 1 non-standard variant game");
    expect(result.twin.source).toBe("lichess");
    expect(result.twin.style.targetElo).toBe(1730);
  });

  const lichessGameLine = (i: number) =>
    JSON.stringify({
      id: `game${i}`,
      rated: true,
      variant: "standard",
      speed: "blitz",
      perf: "blitz",
      createdAt: 1_700_000_000_000 - i * 60_000,
      lastMoveAt: 1_700_000_000_000 - i * 60_000 + 30_000,
      status: "resign",
      winner: "white",
      players: {
        white: { user: { id: "bulkuser", name: "BulkUser" }, rating: 1500 },
        black: { user: { id: `rival${i}`, name: `Rival${i}` }, rating: 1500 },
      },
      moves: i % 2 === 0 ? "e4 e5 Nf3" : "d4 d5 c4",
    });
  const profileResponse = () =>
    new Response(JSON.stringify({ id: "bulkuser", username: "BulkUser" }), { status: 200 });

  it("asks Lichess for 1,000 games by default, caps big requests and records game times", async () => {
    const urls: string[] = [];
    const progress: number[] = [];
    const fetchFn: typeof fetch = async (input) => {
      const url = String(input);
      urls.push(url);
      if (url.includes("/api/user/")) return profileResponse();
      const max = Number(new URL(url).searchParams.get("max"));
      return new Response(
        Array.from({ length: Math.min(max, 1200) }, (_, i) => lichessGameLine(i)).join("\n"),
        { status: 200 },
      );
    };
    const result = await fetchLichessOpponentGames("BulkUser", {
      fetchFn,
      onProgress: (p) => {
        if (p.stage === "fetching_games") progress.push(p.fetchedCount);
      },
    });
    expect(DEFAULT_IMPORT_GAMES).toBe(1000);
    expect(new URL(urls[1]).searchParams.get("max")).toBe("1000");
    expect(result.games).toHaveLength(1000);
    expect(result.twin.gameCount).toBe(1000);
    expect(progress[progress.length - 1]).toBe(1000);
    expect(result.games[0].playedAt).toBe(1_700_000_000_000);
    expect(result.games[999].playedAt).toBe(1_700_000_000_000 - 999 * 60_000);

    const capUrls: string[] = [];
    await fetchLichessOpponentGames("BulkUser", {
      maxGames: 50_000,
      fetchFn: async (input) => {
        capUrls.push(String(input));
        return String(input).includes("/api/user/")
          ? profileResponse()
          : new Response(lichessGameLine(0), { status: 200 });
      },
    });
    expect(new URL(capUrls[1]).searchParams.get("max")).toBe(String(MAX_IMPORT_GAMES));
  }, 30_000);

  it("reports the real count when the player has fewer games than requested", async () => {
    const progress: Array<{ fetched: number; target: number }> = [];
    const fetchFn: typeof fetch = async (input) =>
      String(input).includes("/api/user/")
        ? profileResponse()
        : new Response(Array.from({ length: 37 }, (_, i) => lichessGameLine(i)).join("\n"), {
            status: 200,
          });
    const result = await fetchLichessOpponentGames("BulkUser", {
      fetchFn,
      onProgress: (p) => progress.push({ fetched: p.fetchedCount, target: p.targetCount }),
    });
    expect(result.games).toHaveLength(37);
    expect(progress[progress.length - 1]).toEqual({ fetched: 37, target: 1000 });
  });

  it("waits a full minute after HTTP 429, then retries once with at most 300 games", async () => {
    const urls: string[] = [];
    let gameRequests = 0;
    const waits: number[] = [];
    const countdown: number[] = [];
    const fetchFn: typeof fetch = async (input) => {
      const url = String(input);
      urls.push(url);
      if (url.includes("/api/user/")) return profileResponse();
      gameRequests++;
      if (gameRequests === 1) return new Response("", { status: 429 });
      const max = Number(new URL(url).searchParams.get("max"));
      return new Response(Array.from({ length: max }, (_, i) => lichessGameLine(i)).join("\n"), {
        status: 200,
      });
    };
    const result = await fetchLichessOpponentGames("BulkUser", {
      fetchFn,
      wait: async (ms) => {
        waits.push(ms);
      },
      onProgress: (p) => {
        if (p.stage === "waiting_for_rate_limit") countdown.push(p.secondsLeft ?? -1);
      },
    });
    expect(waits.reduce((a, b) => a + b, 0)).toBe(RATE_LIMIT_WAIT_MS);
    expect(countdown[0]).toBe(60);
    expect(countdown[countdown.length - 1]).toBe(1);
    expect(new URL(urls[2]).searchParams.get("max")).toBe(String(RATE_LIMIT_FALLBACK_GAMES));
    expect(result.games).toHaveLength(RATE_LIMIT_FALLBACK_GAMES);
    expect(result.warnings.join(" ")).toContain("up to 300 games instead of 1000");
  });

  it("gives up with a rate-limit error after a second 429, and cancels cleanly during the wait", async () => {
    const always429: typeof fetch = async (input) =>
      String(input).includes("/api/user/") ? profileResponse() : new Response("", { status: 429 });
    await expect(
      fetchLichessOpponentGames("BulkUser", { fetchFn: always429, wait: async () => undefined }),
    ).rejects.toMatchObject({ code: "rate_limited", source: "lichess" });

    const controller = new AbortController();
    const pending = fetchLichessOpponentGames("BulkUser", {
      fetchFn: always429,
      signal: controller.signal,
      wait: (ms, signal) => abortableWait(ms, signal),
      onProgress: (p) => {
        if (p.stage === "waiting_for_rate_limit") controller.abort();
      },
    });
    await expect(pending).rejects.toMatchObject({ code: "aborted", canFallbackToPgn: false });
  });

  it("keeps the games that arrived when the Lichess stream breaks midway", async () => {
    const fetchFn: typeof fetch = async (input) => {
      if (String(input).includes("/api/user/")) return profileResponse();
      const encoder = new TextEncoder();
      let sent = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent < 5) {
            controller.enqueue(encoder.encode(`${lichessGameLine(sent)}\n`));
            sent++;
          } else {
            controller.error(new TypeError("network reset"));
          }
        },
      });
      return new Response(body, { status: 200 });
    };
    const result = await fetchLichessOpponentGames("BulkUser", { fetchFn });
    expect(result.games).toHaveLength(5);
    expect(result.warnings.join(" ")).toContain("Lichess stopped sending after 5 games");
  });

  it("reads older Chess.com monthly archives until it has enough games", async () => {
    const archiveUrls = Array.from(
      { length: 6 },
      (_, i) => `https://api.chess.com/pub/player/bulk/games/2026/${String(i + 1).padStart(2, "0")}`,
    );
    const fetched: string[] = [];
    const fetchFn: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/pub/player/bulk")) {
        return new Response(
          JSON.stringify({ player_id: 1, "@id": url, url, username: "Bulk", followers: 0, joined: 0, last_online: 0, status: "basic" }),
          { status: 200 },
        );
      }
      if (url.endsWith("/stats")) return new Response(JSON.stringify({}), { status: 200 });
      if (url.endsWith("/games/archives")) {
        return new Response(JSON.stringify({ archives: archiveUrls }), { status: 200 });
      }
      fetched.push(url);
      const month = archiveUrls.indexOf(url);
      return new Response(
        JSON.stringify({
          games: Array.from({ length: 10 }, (_, g) => ({
            url: `https://chess.com/game/${month}-${g}`,
            pgn: `[White "Bulk"][Black "Rival"][Result "1-0"]\n1. e4 e5 2. Nf3 Nc6 1-0`,
            time_control: "180",
            end_time: 1_700_000_000 + month * 100_000 + g,
            rated: true,
            time_class: "blitz",
            rules: "chess",
            white: { rating: 1500, result: "win", username: "Bulk", "@id": "a" },
            black: { rating: 1500, result: "resigned", username: "Rival", "@id": "b" },
          })),
        }),
        { status: 200 },
      );
    };
    const result = await fetchChessComOpponentGames("bulk", { fetchFn, maxGames: 35 });
    expect(result.games).toHaveLength(35);
    // Newest month first, and it stops as soon as it has enough games.
    expect(fetched).toEqual([archiveUrls[5], archiveUrls[4], archiveUrls[3], archiveUrls[2]]);
    expect(result.games[0].playedAt).toBe((1_700_000_000 + 5 * 100_000 + 9) * 1000);
  });

  it("lists the players in a PGN so the import can say whose games become the twin", () => {
    const pgn = [
      '[White "Anna"]\n[Black "Ben"]\n[Result "1-0"]\n\n1. e4 e5 1-0',
      '[White "ben"]\n[Black "Anna"]\n[Result "0-1"]\n\n1. d4 d5 0-1',
      '[White "Anna"]\n[Black "Cleo"]\n[Result "*"]\n\n1. c4 *',
      '[White "?"]\n[Black "White"]\n[Result "*"]\n\n1. Nf3 *',
    ].join("\n\n");
    expect(listPgnPlayers(pgn)).toEqual([
      { name: "Anna", games: 3 },
      { name: "Ben", games: 2 },
      { name: "Cleo", games: 1 },
    ]);
    expect(listPgnPlayers("1. e4 e5")).toEqual([]);
  });

  it("reports Chess.com progress month by month and while a busy month is parsed", async () => {
    const archiveUrls = [0, 1, 2].map(
      (m) => `https://api.chess.com/pub/player/busy/games/2026/${String(m + 1).padStart(2, "0")}`,
    );
    const fetchFn: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/pub/player/busy")) {
        return new Response(JSON.stringify({ username: "Busy" }), { status: 200 });
      }
      if (url.endsWith("/stats")) return new Response(JSON.stringify({}), { status: 200 });
      if (url.endsWith("/games/archives")) {
        return new Response(JSON.stringify({ archives: archiveUrls }), { status: 200 });
      }
      const month = archiveUrls.indexOf(url);
      return new Response(
        JSON.stringify({
          games: Array.from({ length: 50 }, (_, g) => ({
            url: `https://chess.com/game/${month}-${g}`,
            pgn: `[White "Busy"][Black "Rival"][Result "1-0"]\n1. e4 e5 2. Nf3 Nc6 1-0`,
            end_time: 1_700_000_000 + month * 100_000 + g,
            rules: "chess",
            white: { rating: 1500, result: "win", username: "Busy" },
            black: { rating: 1500, result: "resigned", username: "Rival" },
          })),
        }),
        { status: 200 },
      );
    };
    const progress: OpponentImportProgress[] = [];
    let yields = 0;
    const result = await fetchChessComOpponentGames("busy", {
      fetchFn,
      maxGames: 70,
      onProgress: (p) => progress.push(p),
      yieldToUi: async () => {
        yields++;
      },
    });
    expect(result.games).toHaveLength(70);
    const reading = progress.filter((p) => p.stage === "fetching_games" && p.archiveIndex !== undefined);
    // Month 1 of 3 starts at 0 games, the count rises while that month is parsed,
    // then month 2 is read; the import stops once it has 70 games.
    expect(reading[0]).toMatchObject({ archiveIndex: 1, archiveCount: 3, fetchedCount: 0, targetCount: 70 });
    expect(reading.some((p) => p.archiveIndex === 1 && p.fetchedCount === 20)).toBe(true);
    expect(reading.some((p) => p.archiveIndex === 1 && p.fetchedCount === 40)).toBe(true);
    expect(reading.some((p) => p.archiveIndex === 2 && p.fetchedCount === 50)).toBe(true);
    expect(reading.at(-1)).toMatchObject({ archiveIndex: 2, fetchedCount: 70 });
    expect(reading.some((p) => p.archiveIndex === 3)).toBe(false);
    expect(yields).toBe(2);
  });

  it("maps Lichess 404 & 429 errors to typed OpponentImportError codes", async () => {
    const fetch404: typeof fetch = async () =>
      new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
    await expect(
      fetchLichessOpponentGames("NobodyHere", { fetchFn: fetch404 }),
    ).rejects.toMatchObject({ code: "not_found", source: "lichess" });

    let profileCalls = 0;
    const fetch429: typeof fetch = async () => {
      profileCalls++;
      return new Response("", { status: 429 });
    };
    await expect(
      fetchLichessOpponentGames("BusyUser", { fetchFn: fetch429, wait: async () => undefined }),
    ).rejects.toMatchObject({ code: "rate_limited", source: "lichess" });
    // One retry after the wait, then a clear error.
    expect(profileCalls).toBe(2);
  });

  it("imports Chess.com archives serially with zero custom headers and handles Cloudflare 403 fallback", async () => {
    const seenHeaders: Array<HeadersInit | undefined> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      seenHeaders.push(init?.headers);
      const url = String(input);
      if (url.endsWith("/pub/player/hikaru")) {
        return new Response(
          JSON.stringify({
            player_id: 1,
            "@id": url,
            url,
            username: "Hikaru",
            title: "GM",
            followers: 1000,
            joined: 123,
            last_online: 456,
            status: "premium",
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/stats")) {
        return new Response(
          JSON.stringify({
            chess_blitz: { last: { rating: 2800, date: 1, rd: 20 } },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/games/archives")) {
        return new Response(
          JSON.stringify({
            archives: ["https://api.chess.com/pub/player/hikaru/games/2026/11"],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          games: [
            {
              url: "https://chess.com/game/1",
              pgn: `[White "Hikaru"][Black "Challenger"][Result "1-0"][ECO "C50"]\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 1-0`,
              time_control: "180",
              end_time: 1700000100,
              rated: true,
              time_class: "blitz",
              rules: "chess",
              white: { rating: 2800, result: "win", username: "Hikaru", "@id": "a" },
              black: { rating: 2700, result: "resigned", username: "Challenger", "@id": "b" },
            },
            {
              url: "https://chess.com/game/2",
              time_control: "180",
              end_time: 1700000050,
              rated: true,
              time_class: "blitz",
              rules: "chess960",
              white: { rating: 2800, result: "win", username: "Hikaru", "@id": "a" },
              black: { rating: 2700, result: "resigned", username: "Challenger", "@id": "b" },
            },
          ],
        }),
        { status: 200 },
      );
    };

    const res = await fetchChessComOpponentGames("Hikaru", { fetchFn: mockFetch });
    expect(seenHeaders.every((h) => h === undefined)).toBe(true);
    expect(res.games).toHaveLength(1);
    expect(res.twin.name).toBe("GM Hikaru");
    expect(res.twin.style.targetElo).toBe(2800);

    // Cloudflare HTTP 403 challenge -> cors_or_cloudflare + canFallbackToPgn: true
    const cloudflareFetch: typeof fetch = async () =>
      new Response("cf challenge", { status: 403 });
    try {
      await fetchChessComOpponentGames("Hikaru", { fetchFn: cloudflareFetch });
      expect.fail("Should have thrown OpponentImportError");
    } catch (err) {
      expect(err).toBeInstanceOf(OpponentImportError);
      const state = toOpponentImportErrorState(err, "chesscom");
      expect(state).toMatchObject({
        status: "error",
        source: "chesscom",
        code: "cors_or_cloudflare",
        canFallbackToPgn: true,
      });
    }
  });

  it("trims opening books down to maxPositions for compact storage", () => {
    const morphy = CURATED_OFFLINE_TWINS[0];
    const trimmed = trimOpeningBookForSync(morphy, 10);
    const totalPositions =
      Object.keys(trimmed.openingBookWhite).length +
      Object.keys(trimmed.openingBookBlack).length;
    expect(totalPositions).toBeLessThanOrEqual(10);
  });

  it("plays a book move seen in a single game straight from the book (single-sighting threshold)", async () => {
    expect(MIN_BOOK_SIGHTINGS).toBe(1);
    const singleGamePgn = `[White "OneGame"][Black "Rival"][Result "1-0"]\n1. e4 e5 2. Nf3 Nc6 1-0`;
    const parsed = parseMultiPgn(singleGamePgn, "OneGame");
    const twin = synthesizeOpponentTwin(parsed.games, "OneGame");
    const board = new Chess();
    board.move("e4");
    board.move("e5");

    const engineCalls: AnalyzeOptions[] = [];
    const engine = {
      async analyze(options: AnalyzeOptions): Promise<AnalysisResult> {
        engineCalls.push(options);
        const best = {
          multipv: 1,
          uci: "f1c4",
          san: "Bc4",
          from: "f1",
          to: "c4",
          pvUci: ["f1c4"],
          pvSan: ["Bc4"],
          score: { type: "cp" as const, value: 30 },
          depth: 12,
        };
        return {
          fen: options.fen,
          positionHash: "hash1234",
          bestMove: best,
          candidates: [best],
          depth: 12,
          elapsedMs: 10,
          stable: true,
          passes: 1,
        };
      },
    };

    for (const r of [0.01, 0.5, 0.99]) {
      const decision = await selectTwinMove(engine, null, twin, board.fen(), 3, { random: () => r });
      expect(decision.san).toBe("Nf3");
      expect(decision.source).toBe("opening_book");
      expect(decision.bookCount).toBe(1);
      expect(decision.bookTotal).toBe(1);
      expect(decision.rationale).toBe("Played in 1 of 1 game");
      expect(decision.probabilities).toEqual([{ uci: "g1f3", san: "Nf3", probability: 1 }]);
    }
    expect(engineCalls).toHaveLength(0);

    // A position the player never reached goes to the engine.
    board.move("Nc3");
    board.move("Nf6");
    const offBook = await selectTwinMove(engine, null, twin, board.fen(), 5, { random: () => 0.2 });
    expect(offBook.source).toBe("style_multipv");
    expect(engineCalls).toHaveLength(1);

    // Past the book horizon (ply 24) the book is never consulted, even for a known position.
    const known = new Chess();
    known.move("e4");
    known.move("e5");
    const late = await selectTwinMove(engine, null, twin, known.fen(), 25, { random: () => 0.2 });
    expect(late.source).toBe("style_multipv");
    expect(late.san).toBe("Bc4");
  });

  it("handles Chess.com CORS failure", async () => {
    // Chess.com TypeError (CORS failure) -> cors_or_cloudflare with canFallbackToPgn: true
    const corsThrowFetch: typeof fetch = async () => {
      throw new TypeError("Failed to fetch");
    };
    await expect(
      fetchChessComOpponentGames("hikaru", { fetchFn: corsThrowFetch }),
    ).rejects.toMatchObject({
      code: "cors_or_cloudflare",
      canFallbackToPgn: true,
    });
  });
});
