import { describe, expect, it } from "vitest";
import {
  describeMoveConsequences,
  positionFromText,
} from "@grounded-chess/chess-core";
import {
  defaultLiveTeachingSelection,
  findKeyReason,
  liveTeachingOptions,
  renderLiveTeachingSelection,
  type ExplainInGameFeedbackInput,
  type LiveTeachingFocus,
  type LiveTeachingApproach,
} from "../src/index.js";

function legalMoveInput(
  openingPgn: string,
  playedSan: string,
  bestSan: string,
  replySan: string,
  classification: ExplainInGameFeedbackInput["classification"],
): ExplainInGameFeedbackInput {
  return legalMoveInputFromFen(
    positionFromText(openingPgn).fen(),
    playedSan,
    bestSan,
    replySan,
    classification,
  );
}

function legalMoveInputFromFen(
  fenBefore: string,
  playedSan: string,
  bestSan: string,
  replySan: string,
  classification: ExplainInGameFeedbackInput["classification"],
): ExplainInGameFeedbackInput {
  const played = describeMoveConsequences(fenBefore, playedSan);
  describeMoveConsequences(fenBefore, bestSan);
  describeMoveConsequences(played.fenAfter, replySan);

  return {
    fenBefore,
    playedSan,
    bestSan,
    replySan,
    pawnLoss: classification === "best" ? 0 : 0.7,
    classification,
    twinName: "Club",
    twinStyleLabel: "Sharp Attacker",
    facts: [],
  };
}

function renderedText(
  input: ExplainInGameFeedbackInput,
  focus: LiveTeachingFocus,
  approach: LiveTeachingApproach,
): string {
  const answer = renderLiveTeachingSelection({ focus, approach }, input);
  return `${answer.headline} ${answer.explanation} ${answer.tacticalPlan}`;
}

function expectAllSelectionsToExplain(
  input: ExplainInGameFeedbackInput,
  assertWhy: (text: string) => void,
): void {
  const options = liveTeachingOptions(input);
  for (const focus of options.focuses) {
    for (const approach of options.approaches) {
      const answer = renderLiveTeachingSelection({ focus, approach }, input);
      expect(answer.explanation, `${focus}/${approach}`).not.toBe("");
      assertWhy(answer.explanation);
    }
  }

  const fallback = defaultLiveTeachingSelection(input);
  assertWhy(renderLiveTeachingSelection(fallback, input).explanation);
}

describe("beginner Live Coach explanations use the played position", () => {
  it("explains 3.Nf3 in the Twin game from the knight's real square and attacks", () => {
    // The public-demo game: 1.e4 g6 2.a3 c5 3.Nf3.
    const input = legalMoveInput("1. e4 g6 2. a3 c5", "Nf3", "Nf3", "Bg7", "best");
    expect(input.fenBefore).toContain(" w ");

    expectAllSelectionsToExplain(input, (text) => {
      expect(text).toMatch(/g1.{0,24}f3/i);
      expect(text).toMatch(/develop/i);
      expect(text).toContain("d4 with Black's pawn on c5");
      expect(text).toContain("controls e5");
    });
  });

  it("explains why 2.a3 is slow by contrasting a real developing choice", () => {
    // The Twin played 1...g6. White chose 2.a3 instead of Nc3; Black replied c5.
    const input = legalMoveInput("1. e4 g6", "a3", "Nc3", "c5", "mistake");

    expectAllSelectionsToExplain(input, (text) => {
      expect(text).toContain("Nc3");
      expect(text).toMatch(/knight/i);
      expect(text).toMatch(/d5|e4|center/i);
      expect(text).not.toMatch(/a3[^.]{0,50}(?:controls|attacks|takes) the center/i);
      expect(text).not.toMatch(/a3[^.]{0,50}(?:loses|drops) (?:a )?piece/i);
    });
  });

  it("keeps the checked loss explanation ahead of positional commentary after Nxd7?", () => {
    // 1.Nf3 f5 2.Ne5 b5 3.Nxd7? Bxd7.
    const input = legalMoveInput(
      "1. Nf3 f5 2. Ne5 b5",
      "Nxd7",
      "e4",
      "Bxd7",
      "blunder",
    );
    const checkedReason = findKeyReason(input);

    expect(checkedReason.kind).toBe("loses_piece");
    expectAllSelectionsToExplain(input, (text) => {
      expect(text).toContain(checkedReason.statement);
      expect(text).toMatch(/knight/i);
      expect(text).toContain("d7");
      expect(text).toContain("Bxd7");
    });
  });

  it("explains a sound Black bishop move by its actual diagonal into the center", () => {
    const input = legalMoveInput(
      "1. e4 e5 2. Nf3 Nc6 3. Bc4",
      "Bc5",
      "Bc5",
      "O-O",
      "best",
    );

    expectAllSelectionsToExplain(input, (text) => {
      expect(text).toContain("Bc5");
      expect(text).toMatch(/bishop/i);
      expect(text).toContain("d4");
    });
  });

  it("describes Black's castle only when the king's route is really clear", () => {
    const canCastle = legalMoveInput(
      "1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 4. O-O Be7 5. d3",
      "O-O",
      "O-O",
      "Nxe5",
      "best",
    );
    expectAllSelectionsToExplain(canCastle, (text) => {
      expect(text).toContain("O-O");
      expect(text).toContain("g8");
      expect(text).toContain("f8");
      expect(text).not.toMatch(/which central squares they control/i);
    });

    const blockedRoute = legalMoveInput(
      "1. e4 e5 2. Nf3 Nc6 3. Bc4",
      "Nf6",
      "Bc5",
      "d3",
      "good",
    );
    expectAllSelectionsToExplain(blockedRoute, (text) => {
      expect(text).not.toMatch(/\bO-O\b|castle/i);
    });
  });

  it("does not call the bishop on d5 lost when Ne7 is pinned to its king", () => {
    // Ne7 geometrically attacks d5, but moving it would expose Ke8 to Re1.
    const input = legalMoveInputFromFen(
      "4k3/4n3/8/3B4/8/8/8/4R1K1 w - - 0 1",
      "Bc4",
      "Bc4",
      "Kd8",
      "best",
    );

    expectAllSelectionsToExplain(input, (text) => {
      expect(text).toMatch(/Bc4|bishop/i);
      expect(text).not.toMatch(/bishop.{0,40}(?:won|lost|captured)|(?:win|take|capture).{0,35}bishop/i);
      expect(text).not.toMatch(/Ne7.{0,40}(?:takes|captures|wins).{0,30}(?:bishop|d5)/i);
    });
  });
});
