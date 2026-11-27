import { describe, expect, it } from "vitest";
import {
  buildDeterministicDeepReviewFallback,
  collectAllowedSansForDeepReview,
  verifyCoachOutputGrounding,
  verifyDeepReviewAnswer,
  type GameReviewReport,
} from "../src/index.js";
import { REVIEW } from "./fixtures.js";

/** The QA game: 13 plies, no mistakes, one minor slip. */
const ONE_SLIP: GameReviewReport = {
  id: "qa-one-slip",
  title: "QA game",
  pgn: "",
  totalPlies: 13,
  accuracyWhite: 91.2,
  accuracyBlack: 88.4,
  counts: { best: 8, good: 4, inaccuracy: 1, mistake: 0, blunder: 0 },
  plies: [
    {
      ply: 5,
      moveNumber: 3,
      color: "w",
      uci: "a2a3",
      san: "a3",
      bestUci: "b1c3",
      bestSan: "Nc3",
      fenBefore: "rnbqkbnr/ppp2ppp/3p4/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 3",
      fenAfter: "rnbqkbnr/ppp2ppp/3p4/4p3/4P3/P4N2/1PPP1PPP/RNBQKB1R b KQkq - 0 3",
      evalBefore: { type: "cp", value: 40 },
      evalAfter: { type: "cp", value: -15 },
      cpLoss: 55,
      classification: "inaccuracy",
      pvSan: ["Nc3", "Nf6", "d4"],
      facts: [],
    },
  ],
  criticalMoments: [],
};

/** A blunder that leaves the rook on h1 to …Bxh1 (the owner's Live Coach case, in a review). */
const HANGING_ROOK_REVIEW: GameReviewReport = {
  id: "qa-hanging-rook",
  title: "Club vs You",
  pgn: "",
  totalPlies: 26,
  accuracyWhite: 61.5,
  accuracyBlack: 84.0,
  counts: { best: 12, good: 10, inaccuracy: 2, mistake: 1, blunder: 1 },
  plies: [],
  criticalMoments: [],
};
const ROOK_PLY: GameReviewReport["plies"][number] = {
  ply: 13,
  moveNumber: 7,
  color: "w",
  uci: "e3h6",
  san: "Bh6",
  bestUci: "h1g1",
  bestSan: "Rg1",
  fenBefore: "rn1qk2r/ppp2ppp/3b1n2/3p4/3P4/2N1B3/PPPQPPbP/R3KB1R w KQkq - 0 7",
  fenAfter: "rn1qk2r/ppp2ppp/3b1n1B/3p4/3P4/2N5/PPPQPPbP/R3KB1R b KQkq - 1 7",
  evalBefore: { type: "cp", value: -40 },
  evalAfter: { type: "cp", value: -700 },
  cpLoss: 660,
  classification: "blunder",
  pvSan: ["Rg1", "Bc6", "Bh6"],
  replySan: "Bxh1",
  facts: [],
};
HANGING_ROOK_REVIEW.plies = [ROOK_PLY];
HANGING_ROOK_REVIEW.criticalMoments = [ROOK_PLY];

describe("The offline study plan matches the review's real figures", () => {
  it("does not ask to drill mistakes a game did not have, and counts in words that agree", () => {
    const plan = buildDeterministicDeepReviewFallback(ONE_SLIP);
    const text = [plan.executiveSummary, plan.topWeakness, plan.strength, ...plan.studyPlan, plan.drillFocus].join(" ");
    expect(plan.executiveSummary).toBe(
      "QA game lasted 7 moves. White: 91.2% accuracy, 0 big mistakes, 0 mistakes, 1 minor slip. Black: 88.4% accuracy, 0 big mistakes, 0 mistakes, 0 minor slips.",
    );
    expect(plan.topWeakness).toBe(
      "No mistakes; the largest minor slip was move 3, a3, where Nc3 was about 0.6 pawns better.",
    );
    expect(plan.studyPlan).toEqual([
      "Replay move 3: compare a3 with Nc3.",
      "Nothing from this game to drill: no move lost a pawn or more.",
    ]);
    expect(text).not.toMatch(/Drill 3|1 games|1 minor slips|1 mistakes/);
    expect(plan.strength).toBe("White played 0 of 7 moves within half a pawn of the engine's choice (91.2% accuracy).");
    expect(verifyDeepReviewAnswer(plan, ONE_SLIP)).toMatchObject({ passed: true, contradictions: [] });
  });

  it("names the costliest move and its key reason by colour, and drills exactly the positions Training will get", () => {
    const plan = buildDeterministicDeepReviewFallback(HANGING_ROOK_REVIEW);
    // Either side may have made the costliest move, so the plan never says "your".
    expect([plan.topWeakness, ...plan.studyPlan].join(" ")).not.toMatch(/\byour\b/i);
    expect(plan.topWeakness).toBe(
      "White made 1 big mistake; the costliest was move 7, Bh6 instead of Rg1: After Bh6, White's rook on h1 is unprotected, and Black's bishop on g2 takes it with Bxh1, a loss of 5 points of material.",
    );
    expect(plan.studyPlan).toEqual([
      "Replay move 7: set up the position before Bh6 and find why Rg1 was better.",
      "Add the 1 mistake position from this game to Training and solve it until the right move comes at once.",
      "Before each move, check what it leaves unprotected: on move 7, Bh6 did not.",
    ]);
    expect(plan.drillFocus).toBe("Seeing which pieces a move leaves unprotected");
    const check = verifyCoachOutputGrounding(
      [plan.executiveSummary, plan.topWeakness, plan.strength, ...plan.studyPlan, plan.drillFocus].join("\n"),
      collectAllowedSansForDeepReview(HANGING_ROOK_REVIEW),
    );
    expect(check.passed).toBe(true);
    expect(verifyDeepReviewAnswer(plan, HANGING_ROOK_REVIEW)).toMatchObject({ passed: true, contradictions: [] });
  });

  it("keeps the older fixture's plan free of generic advice", () => {
    const plan = buildDeterministicDeepReviewFallback(REVIEW);
    const text = [plan.executiveSummary, plan.topWeakness, plan.strength, ...plan.studyPlan, plan.drillFocus].join(" ");
    expect(text).not.toMatch(/verify checks, captures, and threats|opening transition|prophylaxis/i);
    expect(plan.executiveSummary).toContain("lasted 9 moves");
    expect(verifyDeepReviewAnswer(plan, REVIEW)).toMatchObject({ passed: true, contradictions: [] });
  });
});
