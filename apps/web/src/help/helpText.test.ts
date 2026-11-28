import { describe, expect, it } from "vitest";
import { PRESET_AGENTS } from "@grounded-chess/chess-core";
import {
  costHelp,
  decisionHelp,
  depthHelp,
  gradeHelp,
  openingBookHelp,
  r9LevelHelp,
  reviewAccuracyHelp,
  scoreHelp,
  sourceHelp,
  styleBarHelp,
  styleHelp,
  twinTraitHelp,
  trainingAccuracyHelp,
} from "./helpText";

/** One plain sentence: a single full stop at the end. */
function isOneSentence(text: string): boolean {
  return /^[^.!?]+(?:\.\d[^.!?]*)*[.]$/.test(text.replace(/\b\d+\.\d+/g, "N"));
}

describe("Help tips use the values on screen, one plain sentence each", () => {
  it("explains the grade and the pawn figure next to a weaker move", () => {
    expect(costHelp("−6.6", "Bh6", "Rg1", 660)).toBe(
      "−6.6 means Bh6 gave away about 6.6 pawns of advantage compared with Rg1, counting position as well as material.",
    );
    expect(costHelp("−1.0", "a3", "e4", 100)).toContain("about one pawn of advantage");
    expect(costHelp("Allows mate", "g4", "Nc3", 1000)).toBe(
      "Allows mate: after g4 the opponent can force checkmate; Nc3 avoided it.",
    );
    expect(gradeHelp("blunder")).toMatch(/^Big mistake: /);
    expect(gradeHelp("inaccuracy")).toMatch(/^Minor slip: /);
    expect(gradeHelp("good", true)).toMatch(/^Mate can't be stopped: /);
  });

  it("explains scores, mate counts and depth", () => {
    expect(scoreHelp({ type: "mate", value: -3 })).toBe(
      "Mate in 3 means Black can force checkmate in 3 moves, whatever the other side plays.",
    );
    expect(scoreHelp({ type: "cp", value: 80 })).toBe(
      "+0.8 means White is ahead by about 0.8 pawns, counting both material and position.",
    );
    // 0.85 shows as "+0.8" on screen, so the tip says 0.8 too (it said 0.9).
    expect(scoreHelp({ type: "cp", value: 85 })).toBe(
      "+0.8 means White is ahead by about 0.8 pawns, counting both material and position.",
    );
    expect(depthHelp(16)).toMatch(/^Depth 16 is how far ahead the engine looked/);
  });

  it("explains the agent's set openings and R9 level without claiming a human rating", () => {
    expect(openingBookHelp("c5", 1, 2)).toBe(
      "The real player chose c5 in 1 of the 2 imported games that reached this position, so the twin plays it too.",
    );
    expect(r9LevelHelp("Club")).toBe(
      "Club is the selected R9 level for this built-in practice agent; it is an app setting, not a player rating or measured playing strength.",
    );
    const club = PRESET_AGENTS.find((agent) => agent.style.styleLabel === "Solid Positional");
    expect(club).toBeDefined();
    if (club) {
      expect(styleHelp({ ...club, source: "lichess" })).toBe(
        "Solid Positional: fewer checks, captures and early complications than an average player. This describes the imported games; R9 uses local search outside the opening book.",
      );
      expect(
        styleHelp({ ...club, source: "lichess", r9Style: { weights: [0.1, -0.2], moves: 14 } }),
      ).toContain("R9 uses this imported endgame style only in supported exact-table positions");
      // A built-in agent shows its R9 level, not a player rating or measured strength.
      expect(twinTraitHelp(club)).toBe(
        "Club is the selected R9 level for this built-in practice agent; it is an app setting, not a player rating or measured playing strength.",
      );
      expect(
        decisionHelp(
          {
            uci: "e7e5",
            san: "e5",
            from: "e7",
            to: "e5",
            source: "opening_book",
            bookCount: 3,
            bookTotal: 5,
            rationale: "",
            probabilities: [],
          },
          { ...club, source: "lichess" },
          "e5",
        ),
      ).toContain("in 3 of the 5 imported games");
      expect(
        decisionHelp(
          {
            uci: "e7e5",
            san: "e5",
            from: "e7",
            to: "e5",
            source: "opening_book",
            bookCount: 1,
            bookTotal: 2,
            rationale: "",
            probabilities: [],
          },
          club,
          "e5",
        ),
      ).toBe("e5 is from this agent's set openings, a few main lines written for it; no real player's games stand behind them.");
      expect(
        decisionHelp(
          {
            uci: "g8f6",
            san: "Nf6",
            from: "g8",
            to: "f6",
            source: "r9",
            r9Difficulty: "club",
            r9Profile: "A",
            rationale: "",
            probabilities: [],
          },
          club,
          "Nf6",
        ),
      ).toBe("R9 selected Nf6 after searching this position locally.");
      const personalTwin = { ...club, source: "lichess" as const, r9Style: { weights: [], moves: 14 } };
      expect(
        decisionHelp(
          {
            uci: "g8f6",
            san: "Nf6",
            from: "g8",
            to: "f6",
            source: "r9",
            r9Profile: "Personal",
            r9Proof: { winningSide: "w", plies: 9 },
            rationale: "",
            probabilities: [],
          },
          personalTwin,
          "Nf6",
        ),
      ).toBe("R9 selected Nf6 from the imported Twin's supported endgame table.");
    }
    expect(styleBarHelp("Aggression", 56)).toBe(
      "Aggression 56 of 100: how often this player checks, captures or pushes pawns into the other half of the board; 50 is about average.",
    );
  });

  it("explains accuracy figures and answer sources", () => {
    expect(reviewAccuracyHelp("White", 78.1)).toMatch(/^78\.1% for White: /);
    expect(trainingAccuracyHelp(60, 3)).toBe("60% of your drill attempts were solved; 3 drills solved so far.");
    expect(sourceHelp({ inferenceSource: "on_device", modelId: null, savedAnswer: null })).toMatch(
      /^On device: written by Gemini Nano on this computer/,
    );
    expect(sourceHelp({
      inferenceSource: "in_cloud", modelId: "gemini-test", savedAnswer: null,
      groundedCheck: { checkedFromFactSelection: true },
    })).toBe("gemini-test selected what to teach from the facts checked for this move.");
    expect(
      sourceHelp(
        {
          inferenceSource: "in_cloud",
          modelId: "gemini-3.5-flash-lite",
          savedAnswer: { savedAt: Date.UTC(2026, 10, 25, 12), modelId: "gemini-3.5-flash-lite", layer: "user" },
        },
        Date.UTC(2026, 10, 26, 12),
      ),
    ).toBe(
      "Saved answer: gemini-3.5-flash-lite wrote and passed the check for this same request on 25 Nov; it is shown because no model answered now.",
    );
    expect(sourceHelp({ inferenceSource: "deterministic_fallback", modelId: null, savedAnswer: null })).toMatch(
      /^Offline coach \(no AI\): /,
    );
  });

  it("keeps every tip to one sentence", () => {
    const tips = [
      costHelp("−6.6", "Bh6", "Rg1", 660),
      scoreHelp({ type: "cp", value: -150 }),
      depthHelp(12),
      openingBookHelp("e4", 4, 9),
      r9LevelHelp("Beginner"),
      styleBarHelp("Trades", 40),
      reviewAccuracyHelp("Black", 64.2),
      gradeHelp("mistake"),
    ];
    for (const tip of tips) expect(isOneSentence(tip), tip).toBe(true);
  });
});
