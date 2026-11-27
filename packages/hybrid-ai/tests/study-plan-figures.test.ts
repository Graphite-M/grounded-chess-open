import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CURATED_OFFLINE_TWINS, describeMoveConsequences, PRESET_AGENTS } from "@grounded-chess/chess-core";
import {
  answerCheckLabel,
  buildAiCacheRequest,
  buildDeepReviewPrompt,
  buildDeterministicDeepReviewFallback,
  buildDeterministicScoutingFallback,
  buildScoutingReportPrompt,
  DEEP_REVIEW_SYSTEM_INSTRUCTION,
  deepReviewPromptFacts,
  MemoryAiAnswerCache,
  plainDeepReviewAnswer,
  plainScoutingAnswer,
  setLogSink,
  sideReviews,
  verifyDeepReviewAnswer,
  verifyScoutingReportGrounding,
  type DeepReviewStructuredPayload,
  type CachedAiAnswer,
  type GameReviewReport,
  type MoveClassification,
  type ScoutingReportStructuredPayload,
} from "../src/index.js";
import { fetchError, ratedClubTwin, scriptedCoach } from "./fixtures.js";

/**
 * The Elephant Trap sample game: 9 moves, 18
 * half-moves; White blunders the knight with 6.Nxd5?? and loses the queen
 * line after 6…Nxd5 7.Bxd8 Bb4+. Grades as the Review tab showed them in
 * total (12 best, 5 good, 1 big mistake), split by side: White 6 best,
 * 2 good, 1 big mistake; Black 6 best, 3 good.
 */
const ELEPHANT_TRAP_SANS = [
  "d4", "d5", "c4", "e6", "Nc3", "Nf6", "Bg5", "Nbd7", "cxd5", "exd5",
  "Nxd5", "Nxd5", "Bxd8", "Bb4+", "Qd2", "Bxd2+", "Kxd2", "Kxd8",
];
const GRADES: MoveClassification[] = [
  "best", "best", "best", "good", "best", "best", "best", "good", "good", "best",
  "blunder", "best", "best", "best", "good", "best", "best", "good",
];

function elephantTrapReview(): GameReviewReport {
  let fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
  const plies: GameReviewReport["plies"] = ELEPHANT_TRAP_SANS.map((san, i) => {
    const move = describeMoveConsequences(fen, san);
    const blunder = GRADES[i] === "blunder";
    const ply: GameReviewReport["plies"][number] = {
      ply: i + 1,
      moveNumber: Math.floor(i / 2) + 1,
      color: i % 2 === 0 ? "w" : "b",
      san,
      uci: move.uci,
      fenBefore: fen,
      fenAfter: move.fenAfter,
      bestSan: blunder ? "e3" : san,
      bestUci: blunder ? "e2e3" : move.uci,
      evalBefore: { type: "cp", value: blunder ? 30 : 20 },
      evalAfter: { type: "cp", value: blunder ? -620 : GRADES[i] === "good" ? 0 : 20 },
      cpLoss: blunder ? 650 : GRADES[i] === "good" ? 20 : 0,
      classification: GRADES[i],
      pvSan: blunder ? ["e3", "c6", "Bd3"] : [san],
      facts: [],
      ...(blunder ? { replySan: "Nxd5" } : {}),
    };
    fen = move.fenAfter;
    return ply;
  });
  return {
    id: "sample-qgd-elephant-trap",
    title: "Queen's Gambit Elephant Trap",
    pgn: "",
    totalPlies: plies.length,
    accuracyWhite: 77.3,
    accuracyBlack: 99.4,
    counts: { best: 12, good: 5, inaccuracy: 0, mistake: 0, blunder: 1 },
    plies,
    criticalMoments: plies.filter((p) => p.classification === "blunder"),
  };
}

const ELEPHANT = elephantTrapReview();

function plan(overrides: Partial<DeepReviewStructuredPayload>): DeepReviewStructuredPayload {
  return {
    executiveSummary: "White lost material in the opening.",
    topWeakness: "6.Nxd5 lost the knight.",
    strength: "Black punished it.",
    studyPlan: ["Replay move 6 and compare Nxd5 with e3."],
    drillFocus: "Seeing which pieces a move leaves unprotected",
    ...overrides,
  };
}

/** The cloud check as the app runs it: plain units first, then the check. */
function checkAsShown(payload: DeepReviewStructuredPayload, report = ELEPHANT) {
  return verifyDeepReviewAnswer(plainDeepReviewAnswer(payload), report);
}

beforeEach(() => {
  setLogSink(() => undefined);
});

afterEach(() => {
  setLogSink(null);
});

describe("The study-plan prompt speaks in moves and pawns, per side", () => {
  it("gives each side its own counts and accuracy, the game length in moves, and the key reason", () => {
    expect(sideReviews(ELEPHANT).map((s) => [s.side, s.moves, s.counts.best, s.counts.good, s.counts.blunder])).toEqual([
      ["White", 9, 6, 2, 1],
      ["Black", 9, 6, 3, 0],
    ]);
    const prompt = buildDeepReviewPrompt(ELEPHANT);
    expect(prompt).toContain("Game length: 9 moves.");
    expect(buildDeepReviewPrompt({ ...ELEPHANT, title: "Private Alice vs Private Bob" })).not.toContain("Private");
    expect(prompt).toContain(
      "White (9 moves): accuracy 77.3%; 6 best moves, 2 good moves, 0 minor slips, 0 mistakes, 1 big mistake.",
    );
    expect(prompt).toContain(
      "Black (9 moves): accuracy 99.4%; 6 best moves, 3 good moves, 0 minor slips, 0 mistakes, 0 big mistakes.",
    );
    const [moment] = deepReviewPromptFacts(ELEPHANT).moments;
    expect(moment).toMatchObject({ moveNumber: 6, side: "White", played: "Nxd5", grade: "big mistake", better: "e3", loss: "about 6.5 pawns" });
    expect(prompt).toContain(`Key reason: ${moment.keyReason}`);
    expect(moment.keyReason).toMatch(/Nxd5/);
    expect(prompt).toContain("Positions Add to Training will create: 1.");
    expect(prompt).not.toMatch(/\bpl(?:y|ies)\b|\bcp\b|centipawn/i);
    expect(DEEP_REVIEW_SYSTEM_INSTRUCTION).toContain("never write ply, plies, cp, centipawns or search depth");
  });

  it("passes its own offline study plan", () => {
    const offline = buildDeterministicDeepReviewFallback(ELEPHANT);
    expect(offline.executiveSummary).toBe(
      "Queen's Gambit Elephant Trap lasted 9 moves. White: 77.3% accuracy, 1 big mistake, 0 mistakes, 0 minor slips. Black: 99.4% accuracy, 0 big mistakes, 0 mistakes, 0 minor slips.",
    );
    expect(verifyDeepReviewAnswer(offline, ELEPHANT)).toMatchObject({ passed: true, contradictions: [] });
  });
});

describe("Recorded cloud study plans that misstate figures are rejected", () => {
  it("rejects an answer that assigns both players' counts to White and reports plies", () => {
    const check = checkAsShown(
      plan({
        executiveSummary:
          "White finished with 77.3% accuracy, finding 12 best moves and 5 good moves across 18 plies, but lost material after Nxd5.",
        strength: "Black kept control, maintaining solid pawn structures during the first 18 plies.",
      }),
    );
    expect(check.passed).toBe(false);
    expect(check.contradictions).toEqual(
      expect.arrayContaining([
        "12 best moves (White had 6)",
        "5 good moves (White had 2)",
        "engine units (18 plies)",
      ]),
    );
  });

  it("rejects the answer in the old screenshot: an 8-ply game and centipawn advice", () => {
    const check = checkAsShown(
      plan({
        executiveSummary: "This 8-ply game turned on Nxd5, losing 100 centipawns.",
        studyPlan: ["Analyze centipawn loss patterns in the opening."],
      }),
    );
    expect(check.passed).toBe(false);
    expect(check.contradictions).toEqual(
      expect.arrayContaining(["engine units (8-ply)", "engine units (centipawn)", "1 pawn (no move in this review lost that much)"]),
    );
  });

  it("turns a centipawn swing into pawns, and still rejects plies and a wrong accuracy owner", () => {
    const shown = plainDeepReviewAnswer(
      plan({ topWeakness: "In this 18-ply game, Nxd5 resulted in a −650 cp swing." }),
    );
    expect(shown.topWeakness).toBe("In this 18-ply game, Nxd5 resulted in a 6.5 pawns swing.");
    const check = checkAsShown(
      plan({
        topWeakness: "Nxd5 resulted in a −650 cp swing.",
        strength: "Study engine lines to keep up with White's 99.4% accuracy.",
      }),
    );
    expect(check.contradictions).toEqual(expect.arrayContaining(["99.4% (White's accuracy was 77.3%)"]));
  });

  it("rejects a game length, a move number or a drill count that the review does not have", () => {
    const check = checkAsShown(
      plan({
        executiveSummary: "Over 12 moves White fell for a trap on move 14.",
        studyPlan: ["Add the 3 mistake positions to Training."],
      }),
    );
    expect(check.contradictions).toEqual([
      "12 moves (the game had 9 moves)",
      "move 14 (the game had 9 moves)",
      "3 mistake positions (Add to Training creates 1)",
    ]);
  });

  it("rejects accuracies given to the wrong side, whether the side comes before or after the figure", () => {
    const reversed = checkAsShown(
      plan({ executiveSummary: "Accuracy was 99.4% for White and 77.3% for Black." }),
    );
    expect(reversed.passed).toBe(false);
    expect(reversed.contradictions).toEqual([
      "99.4% (White's accuracy was 77.3%)",
      "77.3% (Black's accuracy was 99.4%)",
    ]);
    const before = checkAsShown(plan({ executiveSummary: "White reached 99.4% accuracy and Black 77.3%." }));
    expect(before.contradictions).toEqual([
      "99.4% (White's accuracy was 77.3%)",
      "77.3% (Black's accuracy was 99.4%)",
    ]);
    for (const text of [
      "Accuracy was 77.3% for White and 99.4% for Black.",
      "White had 77.3% accuracy and Black had 99.4%.",
      "Black's 99.4% accuracy beat White's 77.3%.",
      "Accuracy: 77.3% (White) and 99.4% (Black).",
    ]) {
      expect(checkAsShown(plan({ executiveSummary: text })).passed, text).toBe(true);
    }
  });

  it("rejects a tactical claim about a piece that was never on that square", () => {
    const invented = checkAsShown(plan({ topWeakness: "White lost the queen on h1 after Nxd5." }));
    expect(invented.passed).toBe(false);
    expect(invented.contradictions).toEqual(expect.arrayContaining(["queen on h1"]));
    const real = checkAsShown(plan({ topWeakness: "White's knight on d5 was taken by Black's knight on f6 with Nxd5." }));
    expect(real.contradictions).toEqual([]);
    expect(checkAsShown(plan({
      topWeakness: "Move 6 Nxd5 cost White a knight on d5.",
      strength: "White's queen on d1 was never in danger.",
    })).passed).toBe(true);
    expect(checkAsShown(plan({ strength: "Black's bishop on h1 pinned the king." })).contradictions).toEqual(["black's bishop on h1"]);
    expect(checkAsShown(plan({ executiveSummary: "White got mated on move 9." })).contradictions).toEqual([
      "a checkmate the engine did not find",
    ]);
  });

  it("accepts a plain, correct plan and marks that its figures were checked", () => {
    const check = checkAsShown(
      plan({
        executiveSummary:
          "In this 9-move game White had 77.3% accuracy with 6 best moves and 1 big mistake; Black had 99.4% and no mistakes.",
        topWeakness: "Move 6, Nxd5 instead of e3, cost about 6.5 pawns: after Nxd5 Black's knight takes on d5.",
        strength: "Black found 6 best moves and 3 good moves.",
        studyPlan: [
          "Replay move 6 and compare Nxd5 with e3.",
          "Add the 1 mistake position from this game to Training.",
          "Before each capture, check what it leaves unprotected.",
        ],
      }),
    );
    expect(check).toMatchObject({ passed: true, flaggedMoves: [], contradictions: [], checkedFigures: true });
    expect(
      answerCheckLabel({ inferenceSource: "in_cloud", savedAnswer: null, groundedCheck: check }),
    ).toBe("Moves and figures checked");
  });

  it("binds a capture claim to a real move and the pieces that actually made it", () => {
    const invented = checkAsShown(
      plan({
        topWeakness: "Move 6 Nxd5 cost White a knight on d5.",
        studyPlan: ["White's queen on d1 captured Black's knight on d5 after move 6."],
      }),
    );
    expect(invented.passed).toBe(false);
    expect(invented.contradictions).toEqual(
      expect.arrayContaining(["unverified capture (White's queen on d1 captured Black's knight on d5)"]),
    );

    const grounded = checkAsShown(
      plan({
        topWeakness: "Move 6 Nxd5 cost White a knight on d5.",
        studyPlan: ["Black's knight on f6 took White's knight on d5 with Nxd5."],
      }),
    );
    expect(grounded).toMatchObject({ passed: true, contradictions: [] });
  });

  it("uses the actual full-move number for captures later in a checked line", () => {
    const sourceMoment = ELEPHANT.criticalMoments[0];
    if (!sourceMoment) throw new Error("Elephant Trap blunder missing");
    const lineMoment = { ...sourceMoment, pvSan: ["Nxd5", "Nxd5", "Bxd8", "Bb4+"] };
    const report: GameReviewReport = {
      ...ELEPHANT,
      plies: ELEPHANT.plies.map((ply) => ply === sourceMoment ? lineMoment : ply),
      criticalMoments: [lineMoment],
    };
    const topWeakness = buildDeterministicDeepReviewFallback(report).topWeakness;
    const correctMoveNumber = verifyDeepReviewAnswer(
      plan({
        topWeakness,
        studyPlan: ["On move 7, White's bishop on g5 captured Black's queen on d8."],
      }),
      report,
    );
    expect(correctMoveNumber).toMatchObject({ passed: true, contradictions: [] });

    const wrongMoveNumber = verifyDeepReviewAnswer(
      plan({
        topWeakness,
        studyPlan: ["On move 6, White's bishop on g5 captured Black's queen on d8."],
      }),
      report,
    );
    expect(wrongMoveNumber.passed).toBe(false);
    expect(wrongMoveNumber.contradictions).toContain(
      "unverified capture (White's bishop on g5 captured Black's queen on d8)",
    );
  });

  it("rejects a fresh cloud study plan that gives the real capture to the wrong piece", async () => {
    const answer = JSON.stringify(
      plan({
        topWeakness: "Move 6 Nxd5 cost White a knight on d5.",
        studyPlan: ["White's queen on d1 captured Black's knight on d5 after move 6."],
      }),
    );
    const { coach } = scriptedCoach([{ reply: answer }, { reply: answer }]);
    const review = await coach.generateDeepGameReview(ELEPHANT);

    expect(review.inferenceSource).toBe("deterministic_fallback");
    expect(review.rejectedModelAnswer?.contradictions).toContain(
      "unverified capture (White's queen on d1 captured Black's knight on d5)",
    );
    expect(review.executiveSummary).toBe(buildDeterministicDeepReviewFallback(ELEPHANT).executiveSummary);
  });

  it("rechecks older saved study plans with the current capture verifier", async () => {
    const request = await buildAiCacheRequest({
      task: "deep_review",
      systemInstruction: DEEP_REVIEW_SYSTEM_INSTRUCTION,
      facts: deepReviewPromptFacts(ELEPHANT),
    });
    const stale: CachedAiAnswer = {
      ...request,
      modelId: "gemini-3.5-flash-lite",
      source: "in_cloud",
      payload: { ...plan({
        topWeakness: "Move 6 Nxd5 cost White a knight on d5.",
        studyPlan: ["White's queen on d1 captured Black's knight on d5 after move 6."],
      }) },
      savedAt: Date.UTC(2026, 10, 25, 12),
      schemaVersion: 1,
    };
    const cache = new MemoryAiAnswerCache({ user: [stale] });
    const { coach } = scriptedCoach(
      [
        { error: fetchError(429, "Resource has been exhausted.") },
        { error: fetchError(400, "Request contains an invalid argument.") },
      ],
      undefined,
      { answerCache: cache },
    );
    const review = await coach.generateDeepGameReview(ELEPHANT);

    expect(review.inferenceSource).toBe("deterministic_fallback");
    expect(review.savedAnswer).toBeNull();
    expect(review.executiveSummary).toBe(buildDeterministicDeepReviewFallback(ELEPHANT).executiveSummary);
    expect(review.fallbackReason).toContain("A saved answer failed the check against this game or the engine's review");
  });

  it("shows the offline study plan when the cloud answer misstates the figures", async () => {
    const recorded = JSON.stringify(
      plan({
        executiveSummary:
          "White finished with 77.3% accuracy, finding 12 best moves and 5 good moves across 18 plies.",
      }),
    );
    const { coach } = scriptedCoach([{ reply: recorded }, { reply: recorded }]);
    const review = await coach.generateDeepGameReview(ELEPHANT);
    expect(review.inferenceSource).toBe("deterministic_fallback");
    expect(review.executiveSummary).toBe(buildDeterministicDeepReviewFallback(ELEPHANT).executiveSummary);
    expect(review.rejectedModelAnswer?.contradictions).toEqual(
      expect.arrayContaining(["engine units (18 plies)", "12 best moves (White had 6)"]),
    );
    expect(review.fallbackReason).toContain(
      "Cloud answer rejected: contradicted the checked facts (engine units (18 plies), 12 best moves (White had 6), 5 good moves (White had 2)).",
    );
  });
});

describe("Scouting reports call style scores scores, not percentages", () => {
  const scouting = (overrides: Partial<ScoutingReportStructuredPayload>): ScoutingReportStructuredPayload => ({
    headline: "Solid positional player",
    styleSummary: "Plays steady chess.",
    keyOpenings: "Ruy Lopez as White.",
    weaknessToTarget: "Few trades.",
    gamePlan: ["Prepare 1. e4 e5.", "Castle early.", "Keep pieces on."],
    ...overrides,
  });

  it("does not call a style score a percentage in the prompt", () => {
    const prompt = buildScoutingReportPrompt(ratedClubTwin);
    expect(prompt).toContain("Scores out of 100 (50 = average): aggression 56, trades 52, sharpness 58.");
    expect(prompt).not.toMatch(/aggression \d+%|trades \d+%|sharpness \d+%/i);
  });

  it("rewrites a recorded '83 percent aggression' style claim into 'out of 100', and keeps real percentages", () => {
    // Live, 25 Nov: "sharpness at 58%" (a 0–100 score) next to "kingside castling at 75%" (a real share of games).
    const shown = plainScoutingAnswer(
      scouting({ styleSummary: "Tactical sharpness at 58% and kingside castling at 75%." }),
      ratedClubTwin,
    );
    expect(shown.styleSummary).toBe("Tactical sharpness at 58 out of 100 and kingside castling at 75%.");
    expect(verifyScoutingReportGrounding(shown, ratedClubTwin)).toMatchObject({ passed: true, checkedFigures: true });
  });

  it("rejects a percentage or a score the imported games do not have", () => {
    const check = verifyScoutingReportGrounding(
      scouting({ styleSummary: "Castles kingside in 90% of games; aggression 71 out of 100." }),
      ratedClubTwin,
    );
    expect(check.passed).toBe(false);
    expect(check.contradictions).toEqual([
      "90% (kingside castling was 75%)",
      "71 out of 100 (not one of the style scores)",
    ]);
  });

  it("binds each percentage to its statistic: queenside is not kingside, and an opening is not its neighbor", () => {
    const morphy = CURATED_OFFLINE_TWINS.find((twin) => twin.id === "curated-morphy-1858");
    if (!morphy) throw new Error("Morphy pack missing");
    // Morphy's pack records kingside 60%, queenside 20%, uncastled 20%.
    const wrong = verifyScoutingReportGrounding(scouting({ styleSummary: "He castles queenside in 60% of games." }), morphy);
    expect(wrong.passed).toBe(false);
    expect(wrong.contradictions).toEqual(["60% (queenside castling was 20%)"]);
    for (const text of [
      "He castles kingside in 60% of games.",
      "He castles queenside in 20% of games.",
      "Kingside castling is 60%, queenside 20% and uncastled 20%.",
      "He castles kingside in 60% of games, queenside in 20%.",
      "He rarely castles queenside (20%).",
    ]) {
      expect(verifyScoutingReportGrounding(scouting({ styleSummary: text }), morphy), text).toMatchObject({ passed: true });
    }
    const swapped = verifyScoutingReportGrounding(
      scouting({ styleSummary: "He castles kingside in 20% of games and queenside in 60%." }),
      morphy,
    );
    expect(swapped.contradictions).toEqual(["20% (kingside castling was 60%)", "60% (queenside castling was 20%)"]);
    const opening = verifyScoutingReportGrounding(
      scouting({ keyOpenings: "He scores 60% with the Sicilian Defense." }),
      morphy,
    );
    expect(opening.contradictions).toEqual(["60% (that opening's score was 100%)"]);
    expect(
      verifyScoutingReportGrounding(scouting({ keyOpenings: "He scores 100% with the Sicilian Defense." }), morphy).passed,
    ).toBe(true);
    const drawn = verifyScoutingReportGrounding(scouting({ keyOpenings: "He draws 20% of games with the Evans Gambit." }), morphy);
    expect(drawn.contradictions?.[0]).toMatch(/^20% \(/);
  });

  it("checks average game length, opening names and which side played them", () => {
    const wrong = verifyScoutingReportGrounding(
      scouting({
        styleSummary: "The average game lasts 2.0 moves. He often chooses the French Defense.",
        keyOpenings: "The player chooses the Ruy Lopez as Black, scoring 50%.",
      }),
      ratedClubTwin,
    );
    expect(wrong.passed).toBe(false);
    expect(wrong.contradictions).toEqual(
      expect.arrayContaining([
        "2.0 (average game length was 36.0 moves)",
        "French Defense (this opening is not in the player's recorded openings)",
        "Ruy Lopez (ruy lopez was played as White)",
      ]),
    );
  });

  it("binds side claims to each opening in coordinated clauses", () => {
    const swapped = verifyScoutingReportGrounding(
      scouting({
        keyOpenings: "He plays the Ruy Lopez as Black, and the Sicilian as White.",
      }),
      ratedClubTwin,
    );
    expect(swapped.passed).toBe(false);
    expect(swapped.contradictions).toEqual(
      expect.arrayContaining([
        "Ruy Lopez (ruy lopez was played as White)",
        "Sicilian (sicilian was played as Black)",
      ]),
    );

    const coordinated = verifyScoutingReportGrounding(
      scouting({
        keyOpenings:
          "He plays the Ruy Lopez as Black and the Sicilian Defense: Najdorf as White.",
      }),
      ratedClubTwin,
    );
    expect(coordinated.passed).toBe(false);
    expect(coordinated.contradictions).toEqual(
      expect.arrayContaining([
        "Ruy Lopez (ruy lopez was played as White)",
        "Sicilian Defense: Najdorf (sicilian defense: najdorf was played as Black)",
      ]),
    );

    const subjectMarkersSwapped = verifyScoutingReportGrounding(
      scouting({
        keyOpenings:
          "As Black, he plays the Ruy Lopez, whereas as White, he plays the Sicilian Najdorf.",
      }),
      ratedClubTwin,
    );
    expect(subjectMarkersSwapped.passed).toBe(false);
    expect(subjectMarkersSwapped.contradictions).toEqual(
      expect.arrayContaining([
        "Ruy Lopez (ruy lopez was played as White)",
        "Sicilian (sicilian was played as Black)",
      ]),
    );

    const subjectMarkersCorrect = verifyScoutingReportGrounding(
      scouting({
        keyOpenings:
          "As White, he plays the Ruy Lopez, whereas as Black, he plays the Sicilian Najdorf.",
      }),
      ratedClubTwin,
    );
    expect(subjectMarkersCorrect).toMatchObject({ passed: true, contradictions: [] });

    const correct = verifyScoutingReportGrounding(
      scouting({
        keyOpenings:
          "As White he plays the Ruy Lopez, as Black the Sicilian Defense: Najdorf.",
      }),
      ratedClubTwin,
    );
    expect(correct).toMatchObject({ passed: true, contradictions: [] });

    const correctPair = verifyScoutingReportGrounding(
      scouting({ keyOpenings: "He plays the Ruy Lopez as White, and the Sicilian as Black." }),
      ratedClubTwin,
    );
    expect(correctPair).toMatchObject({ passed: true, contradictions: [] });

    const unspecified = verifyScoutingReportGrounding(
      scouting({ keyOpenings: "He plays the Ruy Lopez and the Sicilian Defense: Najdorf." }),
      ratedClubTwin,
    );
    expect(unspecified).toMatchObject({ passed: true, contradictions: [] });
  });

  it("passes every built-in offline scouting report", () => {
    for (const twin of PRESET_AGENTS) {
      const offline = buildDeterministicScoutingFallback(twin);
      expect(verifyScoutingReportGrounding(offline, twin), twin.id).toMatchObject({ passed: true });
    }
  });
});
