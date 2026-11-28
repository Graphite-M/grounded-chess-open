import { describe, expect, it } from "vitest";
import { InferenceSource } from "firebase/ai";
import {
  buildDeterministicInGameFeedbackFallback,
  buildInGameFeedbackPrompt,
  calmCoachAnswer,
  calmCoachText,
  describeRejection,
  findContradictions,
  findKeyReason,
  inGameFeedbackPromptFacts,
  IN_GAME_FEEDBACK_SYSTEM_INSTRUCTION,
  mentionsTerm,
  buildVerifiedStreamPreview,
  moveExplanationClaimContext,
  verifyInGameFeedbackAnswer,
  type ExplainInGameFeedbackInput,
} from "../src/index.js";
import {
  fetchError,
  GOOD_COACH_ANSWER,
  GROUNDED_ROOK_SELECTION,
  GROUNDED_ROOK_ANSWER,
  HANGING_ROOK,
  NANO_ANSWER_25_NOV,
  WEAK_MOVE,
  scriptedCoach,
} from "./fixtures.js";

/** 1.f3 e5 2.g4?? Qh4# */
const FOOLS_MATE = WEAK_MOVE;

/** Back-rank: Rd8 is mate, White played h3 instead. */
const MISSED_MATE: ExplainInGameFeedbackInput = {
  fenBefore: "6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1",
  playedSan: "h3",
  bestSan: "Rd8#",
  replySan: "h6",
  pawnLoss: 10,
  classification: "blunder",
  twinName: "Club",
  twinStyleLabel: "Solid Positional",
  facts: [],
  scoreBefore: { type: "mate", value: 1 },
  scoreAfter: { type: "cp", value: 500 },
};

/** Black's knight on e5 is unprotected; Qxe5 wins it, White played a3 instead. */
const MISSED_KNIGHT: ExplainInGameFeedbackInput = {
  fenBefore: "4k3/8/8/4n3/8/8/4Q3/4K3 w - - 0 1",
  playedSan: "Kd1",
  bestSan: "Qxe5+",
  replySan: "Kd7",
  pawnLoss: 3,
  classification: "blunder",
  twinName: "Club",
  twinStyleLabel: "Solid Positional",
  facts: [],
};

describe("The key reason is computed from the checked facts", () => {
  it("names the hanging rook, the bishop that takes it and the material from the owner's game", () => {
    const reason = findKeyReason(HANGING_ROOK);
    expect(reason.kind).toBe("loses_piece");
    expect(reason.statement).toBe(
      "After Bh6, your rook on h1 is unprotected, and Black's bishop on g2 takes it with Bxh1, a loss of 5 points of material.",
    );
    expect(reason.headline).toBe("Bh6 loses the rook on h1");
    expect(reason.mustMention).toEqual([["rook"], ["h1"]]);
  });

  it("states the net material loss once after a defended piece is recaptured", () => {
    const reason = findKeyReason({
      fenBefore: "1k6/8/8/7Q/8/8/P5b1/K6R w - - 0 1",
      playedSan: "a3",
      bestSan: "Rg1",
      replySan: "Bxh1",
    });
    expect(reason.statement).toContain(
      "even after you take back, you are still down 2 points of material.",
    );
    expect(reason.statement).not.toMatch(/down[^.]*down/i);
  });

  it("finds a mate the move allows, a forced mate, a missed mate and a missed piece", () => {
    expect(findKeyReason(FOOLS_MATE)).toMatchObject({
      kind: "allows_mate",
      statement: "After g4, Black has Qh4#, which is checkmate. The queen on h4 checks the king on e1 along the diagonal. White cannot block the check, take the queen or move the king to safety.",
    });
    const forced = findKeyReason({
      ...FOOLS_MATE,
      replySan: "Nc6",
      scoreAfter: { type: "mate", value: -3 },
    });
    expect(forced).toMatchObject({
      kind: "allows_forced_mate",
      statement: "After g4, Black can force checkmate in 3 moves, starting with Nc6.",
    });
    expect(findKeyReason(MISSED_MATE)).toMatchObject({
      kind: "misses_mate",
      statement: "Rd8# was checkmate.",
    });
    expect(findKeyReason(MISSED_KNIGHT)).toMatchObject({
      kind: "misses_piece",
      statement: "Qxe5+ would have won Black's unprotected knight on e5.",
      mustMention: [["knight"], ["e5"]],
    });
  });

  it("falls back to naming the better move when nothing concrete is lost", () => {
    const reason = findKeyReason({
      fenBefore: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      playedSan: "a3",
      bestSan: "e4",
      replySan: "e5",
    });
    expect(reason.kind).toBe("engine_preference");
    expect(reason.mustMention).toEqual([["e4"]]);
  });

  it("matches squares inside moves and words in any case", () => {
    expect(mentionsTerm("Black answers …Bxh1 at once.", "h1")).toBe(true);
    expect(mentionsTerm("The Rook is lost.", "rook")).toBe(true);
    expect(mentionsTerm("Play Rh2 now.", "h1")).toBe(false);
    expect(mentionsTerm("Then (Rg1) follows.", "Rg1")).toBe(true);
    expect(mentionsTerm("Then Rg1+ follows.", "Rg1")).toBe(true);
  });
});

describe("The Live Coach tells the model the key reason and requires it", () => {
  it("puts the reply and the key reason in the prompt, in calm adult terms", () => {
    const prompt = buildInGameFeedbackPrompt(HANGING_ROOK);
    expect(prompt).toContain("Player: White. Opponent: Club (Solid Positional).");
    expect(prompt).toContain("Player's move: Bh6 (big mistake; about 6.6 pawns worse than Rg1)");
    expect(prompt).toContain("Opponent's best reply: Bxh1");
    expect(prompt).toContain(
      "Key reason (state it plainly, naming the piece and its square, or the mate): After Bh6, your rook on h1 is unprotected, and Black's bishop on g2 takes it with Bxh1, a loss of 5 points of material.",
    );
    for (const text of [prompt, IN_GAME_FEEDBACK_SYSTEM_INSTRUCTION]) {
      expect(text).not.toMatch(/encouraging|friendly/i);
    }
    expect(IN_GAME_FEEDBACK_SYSTEM_INSTRUCTION).toMatch(/no exclamation marks/);
  });

  it("never states a pawn count for a move that allows mate", () => {
    const facts = inGameFeedbackPromptFacts(FOOLS_MATE);
    expect(facts.cost).toBe("it allows mate");
    expect(buildInGameFeedbackPrompt(FOOLS_MATE)).not.toMatch(/\d+\.\d pawns/);
    const fallback = buildDeterministicInGameFeedbackFallback(FOOLS_MATE);
    expect(Object.values(fallback).join(" ")).not.toMatch(/pawns/);
  });

  it("rejects the answer Gemini Nano gave on 25 Nov: it leaves out the lost rook", () => {
    const check = verifyInGameFeedbackAnswer(calmCoachAnswer(NANO_ANSWER_25_NOV), HANGING_ROOK);
    expect(check.passed).toBe(false);
    expect(check.flaggedMoves).toEqual([]);
    expect(check.missingFacts).toEqual(["your rook on h1 is lost to Bxh1"]);
  });

  it("accepts an answer that names the rook on h1 and the capture", () => {
    const check = verifyInGameFeedbackAnswer(GROUNDED_ROOK_ANSWER, HANGING_ROOK);
    expect(check).toEqual({ passed: true, flaggedMoves: [], missingFacts: [], contradictions: [] });
  });

  it("does not count the key reason when it is only in the tactical plan the card hides", () => {
    const check = verifyInGameFeedbackAnswer(
      {
        headline: "Rg1 was better",
        explanation: "Rg1 keeps the position together.",
        tacticalPlan: "Your rook on h1 is lost to Bxh1.",
      },
      HANGING_ROOK,
    );
    expect(check.passed).toBe(false);
    expect(check.missingFacts).toHaveLength(1);
  });

  it("rejects answers that contradict the checked facts", () => {
    const wrongPiece = verifyInGameFeedbackAnswer(
      {
        ...GROUNDED_ROOK_ANSWER,
        explanation: "After Bh6 your rook on h1 is lost: Black's knight on g2 takes it with Bxh1.",
      },
      HANGING_ROOK,
    );
    expect(wrongPiece.passed).toBe(false);
    expect(wrongPiece.contradictions).toEqual(["black's knight on g2"]);

    const inventedMate = verifyInGameFeedbackAnswer(
      {
        ...GROUNDED_ROOK_ANSWER,
        explanation: "After Bh6 your rook on h1 falls to Bxh1, and Black will soon checkmate you.",
      },
      HANGING_ROOK,
    );
    expect(inventedMate.contradictions).toEqual(["a checkmate the engine did not find"]);

    const praise = verifyInGameFeedbackAnswer(
      {
        ...GROUNDED_ROOK_ANSWER,
        explanation: "Bh6 was a good move, but your rook on h1 is lost to Bxh1.",
      },
      HANGING_ROOK,
    );
    expect(praise.contradictions).toEqual(["praise for Bh6"]);
  });

  it("requires the mate when the move allows one, and accepts the fixture answer that says so", () => {
    expect(verifyInGameFeedbackAnswer(JSON.parse(GOOD_COACH_ANSWER), FOOLS_MATE).passed).toBe(true);
    const silent = verifyInGameFeedbackAnswer(
      {
        headline: "g4 weakens your king",
        explanation: "After g4 your kingside is loose. Nc3 was more solid.",
        tacticalPlan: "Take the move back and try Nc3.",
      },
      FOOLS_MATE,
    );
    expect(silent.missingFacts).toEqual(["Qh4# is checkmate"]);
  });

  it("gives offline answers that pass the same check for every kind of reason", () => {
    const inputs: ExplainInGameFeedbackInput[] = [
      HANGING_ROOK,
      FOOLS_MATE,
      { ...FOOLS_MATE, replySan: "Nc6", scoreAfter: { type: "mate", value: -3 } },
      MISSED_MATE,
      MISSED_KNIGHT,
      {
        fenBefore: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        playedSan: "a3",
        bestSan: "e4",
        replySan: "e5",
        pawnLoss: 0.6,
        classification: "inaccuracy",
        twinName: "Club",
        twinStyleLabel: "Solid Positional",
        facts: [],
      },
    ];
    for (const input of inputs) {
      const served = calmCoachAnswer(buildDeterministicInGameFeedbackFallback(input));
      const check = verifyInGameFeedbackAnswer(served, input);
      expect(check, `${input.playedSan}: ${served.headline} / ${served.explanation}`).toMatchObject({
        passed: true,
      });
      expect(served.explanation.split(/(?<=[.!?])\s+/).length).toBeLessThanOrEqual(3);
      expect(Object.values(served).join(" ")).not.toContain("!");
    }
  });

  it("shows the fact-built offline cue when Gemini Nano selects an unavailable option and the cloud cannot answer", async () => {
    const { coach } = scriptedCoach([
      { reply: JSON.stringify({ focus: "made-up", approach: "replay" }), source: InferenceSource.ON_DEVICE },
      { error: fetchError(403, "App Check token is invalid.") },
    ]);
    const answer = await coach.explainInGameFeedback(HANGING_ROOK);
    expect(answer.inferenceSource).toBe("deterministic_fallback");
    expect(answer.headline).toBe("Understand the key reason");
    expect(answer.explanation).toContain("your rook on h1 is unprotected");
    expect(answer.rejectedModelAnswer).toMatchObject({
      source: "on_device",
      contradictions: ["selected a teaching option not available for this position"],
    });
    expect(answer.fallbackReason).toContain(
      "On-device answer rejected: contradicted the checked facts (selected a teaching option not available for this position).",
    );
  });

  it("shows Gemini Nano's answer when it gives the reason", async () => {
    const { coach } = scriptedCoach([
      { reply: GROUNDED_ROOK_SELECTION, source: InferenceSource.ON_DEVICE },
    ]);
    const answer = await coach.explainInGameFeedback(HANGING_ROOK);
    expect(answer.inferenceSource).toBe("on_device");
    expect(answer.headline).toBe("Understand the key reason");
    expect(answer.groundedCheck.passed).toBe(true);
    expect(answer.liveTeachingDecision?.selected).toEqual({ focus: "key_reason", approach: "trace" });
  });
});

/** Every legal White move in this position allows a Black mating reply. */
const MATE_CANNOT_BE_STOPPED: ExplainInGameFeedbackInput = {
  fenBefore: "8/8/8/8/8/6k1/P3q3/7K w - - 0 1",
  playedSan: "a3",
  bestSan: "a3",
  replySan: "Qg2#",
  pawnLoss: 0,
  classification: "best",
  twinName: "Club",
  twinStyleLabel: "Solid Positional",
  facts: [],
  scoreBefore: { type: "mate", value: -1 },
  scoreAfter: { type: "mate", value: -1 },
};

describe("When no move stops the mate", () => {
  it("gives only the verifiable mating reply when another defence delays it", () => {
    const input = {
      ...MATE_CANNOT_BE_STOPPED,
      fenBefore: "3r2k1/5ppp/8/8/3q4/8/P2N1PPP/2B1KB2 w - - 0 13",
      playedSan: "Bb2", bestSan: "Bb2", replySan: "Qxd2#",
    };
    const fallback = buildDeterministicInGameFeedbackFallback(input);
    expect(fallback.headline).toBe("Bb2 allows checkmate");
    expect(fallback.explanation).toBe("After Bb2, Black has Qxd2#, which is checkmate.");
    expect(verifyInGameFeedbackAnswer(fallback, input).passed).toBe(true);
  });
  it("says so in one line with the mating reply, instead of praising the move", () => {
    const reason = findKeyReason(MATE_CANNOT_BE_STOPPED);
    expect(reason).toMatchObject({
      kind: "mate_unstoppable",
      headline: "Mate can't be stopped",
      statement: "Every move here allows mate: after a3, Black mates with Qg2#.",
    });
    const forced = findKeyReason({
      ...MATE_CANNOT_BE_STOPPED,
      replySan: "Rd3",
      scoreBefore: { type: "mate", value: -3 },
      scoreAfter: { type: "mate", value: -2 },
    });
    expect(forced.statement).toBe(
      "Every move here loses to a forced mate: after a3, Black can mate in 2 moves.",
    );
  });

  it("gives the Live Coach the same line, and the offline coach says it too", () => {
    expect(buildInGameFeedbackPrompt(MATE_CANNOT_BE_STOPPED)).toContain(
      "Player's move: a3 (best move; every move loses to mate here)",
    );
    const served = calmCoachAnswer(buildDeterministicInGameFeedbackFallback(MATE_CANNOT_BE_STOPPED));
    expect(served.headline).toBe("Mate can't be stopped");
    expect(served.explanation).toBe(
      "Every move here allows mate: after a3, Black mates with Qg2#.",
    );
    expect(verifyInGameFeedbackAnswer(served, MATE_CANNOT_BE_STOPPED).passed).toBe(true);
    const praise = verifyInGameFeedbackAnswer(
      {
        headline: "a3 is a good move",
        explanation: "a3 attacks the queen on d4.",
        tacticalPlan: "Keep developing.",
      },
      MATE_CANNOT_BE_STOPPED,
    );
    expect(praise.missingFacts).toEqual(["mate could not be stopped"]);
  });
});

describe("Claims are checked against every position the engine's lines reach", () => {
  it("accepts a correct claim about the better move's line and blocks a wrong one in a streamed preview", () => {
    const withLines: ExplainInGameFeedbackInput = {
      ...HANGING_ROOK,
      bestLineSan: ["Rg1", "Bc6", "Bh6"],
      replyLineSan: ["Bxh1", "Bxh1"],
    };
    const later = verifyInGameFeedbackAnswer(
      {
        ...GROUNDED_ROOK_ANSWER,
        tacticalPlan: "After Rg1 Bc6, your bishop on h6 joins the attack.",
      },
      withLines,
    );
    expect(later.contradictions).toEqual([]);

    const context = moveExplanationClaimContext({
      fen: HANGING_ROOK.fenBefore,
      sideToMove: "w",
      bestMoveSan: "Rg1",
      evalDisplay: "-0.40",
      pvSan: ["Rg1", "Bc6", "Bh6"],
      facts: [],
    });
    const allowed = ["Rg1", "Bc6", "Bh6"];
    expect(
      buildVerifiedStreamPreview('{"headline":"Rg1 saves the rook on h1 and hits the bishop on g2 now', allowed, undefined, context),
    ).toBe("Rg1 saves the rook on h1 and hits the bishop on g2");
    expect(
      buildVerifiedStreamPreview('{"headline":"Rg1 hits the knight on g2 right', allowed, undefined, context),
    ).toBeNull();
  });
});

describe("Coach answers read calm and adult", () => {
  it("drops childish filler and exclamation marks but keeps chess notation", () => {
    expect(calmCoachText(NANO_ANSWER_25_NOV.explanation)).toBe(
      "That bishop move (Bh6) gave Black some good space. Instead, moving the Rook to g1 (Rg1) seems like a better idea. It helps protect your pawns and keeps things more solid.",
    );
    expect(calmCoachText("Bh6!? looks bold. After 1...e5 the e-file opens!")).toBe(
      "Bh6!? looks bold. After 1...e5 the e-file opens.",
    );
    expect(calmCoachText("Okay, g4 weakens the king.")).toBe("g4 weakens the king.");
  });

  it("explains what was rejected in plain words", () => {
    expect(
      describeRejection("on_device", "in_game_feedback", [], {
        missingFacts: ["your rook on h1 is lost to Bxh1"],
        contradictions: ["black's knight on g2"],
      }),
    ).toBe(
      "On-device answer rejected: left out the key reason (your rook on h1 is lost to Bxh1) and contradicted the checked facts (black's knight on g2).",
    );
  });

  it("rejects a piece moving along a line it cannot use (owner's Chrome 158 run, 26 Nov)", () => {
    const context = { fens: ["4k3/8/8/8/8/8/8/R3K3 w - - 0 1"], player: "w" as const, mateInFacts: false, weakMove: null };
    expect(
      findContradictions(
        "e4 is a common and principled opening move, controlling central squares. Nxe4 is a typical and strong response capturing on the diagonal.",
        context,
      ),
    ).toEqual(["a knight moving along a diagonal"]);
    expect(findContradictions("Rxh7 slides along the long diagonal.", context)).toEqual(["a rook moving along a diagonal"]);
    expect(findContradictions("The knight jumps down the open file.", context)).toEqual(["a knight moving along a file or rank"]);
    expect(findContradictions("Bb5 moves along the e-file.", context)).toEqual(["a bishop moving along a file or rank"]);
  });

  it("keeps lines a piece can use, and sentences that name the piece using them", () => {
    const context = { fens: ["4k3/8/8/8/8/8/8/R3K3 w - - 0 1"], player: "w" as const, mateInFacts: false, weakMove: null };
    for (const fine of [
      "Bc4 attacks along the a2-g8 diagonal.",
      "Rd1 moves up the open file.",
      "Nf3 develops the knight and the bishop now slides along the long diagonal.",
      "exd5 captures on the diagonal.",
      "The knight blocks the diagonal.",
      "Qh5 moves along the diagonal toward f7.",
    ]) {
      expect(findContradictions(fine, context)).toEqual([]);
    }
  });

  it("checks claims against every position the answer may describe", () => {
    const fens = ["4k3/8/8/8/8/8/8/R3K3 w - - 0 1"];
    expect(
      findContradictions("Your rook on a1 is fine; the a1 rook stays.", {
        fens,
        player: "w",
        mateInFacts: false,
        weakMove: null,
      }),
    ).toEqual([]);
    expect(
      findContradictions("Their rook on a1 is loose.", {
        fens,
        player: "w",
        mateInFacts: false,
        weakMove: null,
      }),
    ).toEqual(["their rook on a1"]);
  });
});
