import { describe, expect, it } from "vitest";
import { InferenceSource } from "firebase/ai";
import {
  NANO_CHECK_CASES,
  buildLiveTeachingPrompt,
  defaultLiveTeachingSelection,
  inGameKeyReason,
  liveTeachingOptions,
  parseLiveTeachingSelection,
  renderLiveTeachingSelection,
  verifyLiveTeachingSelection,
  type LiveTeachingSelection,
} from "../src/index.js";
import { HANGING_ROOK, NANO_ANSWER_25_NOV, scriptedCoach } from "./fixtures.js";

describe("The Live Coach shows only a model-selected, fact-built teaching cue", () => {
  it("offers more than one grounded focus and approach for the hanging-rook position", () => {
    const options = liveTeachingOptions(HANGING_ROOK);
    expect(options.focuses).toEqual(["engine_choice", "key_reason", "opponent_reply"]);
    expect(options.approaches).toEqual(["reflect", "trace", "compare", "replay"]);
    const prompt = buildLiveTeachingPrompt(HANGING_ROOK);
    expect(prompt).toContain("After Bh6, your rook on h1 is unprotected");
    expect(prompt).toContain("Engine line's reply to the move played: Bxh1.");
    expect(prompt).toContain("opponent_reply (the reply supplied in the engine line)");
    expect(prompt).not.toContain("strongest reply");
    expect(prompt).toContain("Choose exactly one available focus and one available approach");
    expect(prompt).not.toContain("Return JSON with keys: headline, explanation, tacticalPlan");
  });

  it("renders distinct useful lessons from the same checked facts", () => {
    const replay = renderLiveTeachingSelection(
      { focus: "key_reason", approach: "replay" },
      HANGING_ROOK,
    );
    const reflection = renderLiveTeachingSelection(
      { focus: "opponent_reply", approach: "reflect" },
      HANGING_ROOK,
    );

    expect(replay.headline).toBe("Understand the key reason");
    expect(replay.explanation).toContain("your rook on h1 is unprotected");
    expect(replay.explanation).toContain("try Rg1, then check the board change described above");
    const trace = renderLiveTeachingSelection(
      { focus: "key_reason", approach: "trace" },
      HANGING_ROOK,
    );
    expect(trace.explanation).toContain("Trace Bxh1 and count what each side keeps.");
    expect(reflection.headline).toBe("Read the opponent's reply");
    expect(reflection.explanation.match(/Bxh1/g)).toHaveLength(1);
    expect(reflection.explanation).toContain("Is your rook on h1 protected?");
    expect(reflection.explanation).not.toBe(replay.explanation);
  });

  it("rejects a made-up focus and any response containing free-form coaching text", () => {
    expect(
      verifyLiveTeachingSelection(
        { focus: "false_material_claim", approach: "replay" } as unknown as LiveTeachingSelection,
        HANGING_ROOK,
      ).passed,
    ).toBe(false);

    const parsed = parseLiveTeachingSelection(
      JSON.stringify({
        focus: "key_reason",
        approach: "replay",
        explanation: "That does not cost material.",
      }),
      defaultLiveTeachingSelection(HANGING_ROOK),
    );
    expect(parsed.missingFields).toEqual(["focus and approach in the required JSON format"]);
  });

  it("checks an alleged unavoidable mate against the legal alternatives", () => {
    const testCase = NANO_CHECK_CASES.find((item) => item.id === "mate-cannot-be-stopped");
    expect(testCase).toBeDefined();
    const shown = renderLiveTeachingSelection(
      { focus: "key_reason", approach: "replay" },
      testCase!.input,
    );
    const traced = renderLiveTeachingSelection(
      { focus: "key_reason", approach: "trace" },
      testCase!.input,
    );
    expect(shown.explanation).toContain("Qxd2#, which is checkmate");
    expect(shown.explanation).not.toContain("Every move");
    expect(shown.explanation).not.toContain("try ");
    expect(shown.explanation).not.toContain("preferred move");
    expect(traced.explanation).toContain("Trace Qxd2# and identify which king is mated.");
  });

  it("traces the player's missed alternative for mate and fork lessons", () => {
    const missedMate = NANO_CHECK_CASES.find((item) => item.id === "mate-missed-back-rank");
    expect(missedMate).toBeDefined();
    const mateCue = renderLiveTeachingSelection(
      { focus: "key_reason", approach: "trace" },
      missedMate!.input,
    );
    expect(mateCue.explanation).toContain("Trace Rd8# and identify which king would be mated.");
    expect(mateCue.explanation).not.toContain("Trace h6");

    const missedForkInput = {
      fenBefore: "r3k2r/ppp2ppp/2n5/1N1q4/8/8/PPP2PPP/R2Q1RK1 w kq - 0 1",
      playedSan: "a3",
      bestSan: "Nxc7+",
      replySan: "a6",
      pawnLoss: 4,
      classification: "mistake" as const,
      twinName: "Club",
      twinStyleLabel: "Solid Positional",
      facts: [],
    };
    expect(inGameKeyReason(missedForkInput)?.kind).toBe("misses_double_attack");
    const forkCue = renderLiveTeachingSelection(
      { focus: "key_reason", approach: "trace" },
      missedForkInput,
    );
    expect(forkCue.explanation).toContain(
      "Trace Nxc7+ and name the two pieces it attacks.",
    );
    expect(forkCue.explanation).not.toContain("Trace a6");
  });

  it("describes the fixed diagnostic reply as the supplied line continuation", () => {
    const testCase = NANO_CHECK_CASES.find((item) => item.id === "best-develop");
    expect(testCase).toBeDefined();

    const prompt = buildLiveTeachingPrompt(testCase!.input);
    const shown = renderLiveTeachingSelection(
      { focus: "opponent_reply", approach: "reflect" },
      testCase!.input,
    );

    expect(prompt).toContain("Engine line's reply to the move played: Bb4.");
    expect(prompt).not.toContain("strongest reply");
    expect(shown.explanation).toContain("After Bb5, the line continues with Bb4.");
    expect(shown.explanation).not.toContain("strongest");
  });

  it("never renders the old free-form Nano explanation on the fresh-answer path", async () => {
    const { coach } = scriptedCoach([
      { reply: JSON.stringify(NANO_ANSWER_25_NOV), source: InferenceSource.ON_DEVICE },
    ]);
    const shown = await coach.explainInGameFeedback(HANGING_ROOK);
    expect(shown.inferenceSource).toBe("deterministic_fallback");
    expect(shown.explanation).toContain("your rook on h1 is unprotected");
    expect(shown.explanation).not.toContain("gave Black some good space");
    expect(shown.explanation).not.toContain("keeps things more solid");
    expect(shown.fallbackReason).toContain("returned an answer in an unsupported format");
  });

  it("gives a clear reflection when a good move has no key reason or reply line", () => {
    const input = {
      ...HANGING_ROOK,
      playedSan: "Rg1",
      bestSan: "Rg1",
      replySan: undefined,
      classification: "best" as const,
    };
    const shown = renderLiveTeachingSelection(
      { focus: "engine_choice", approach: "replay" },
      input,
    );
    expect(shown.explanation).toContain("Rg1 moves your rook to g1");
    expect(shown.explanation).toContain("attacks Black's bishop on g2");
    expect(shown.explanation).toContain("Replay Rg1 and compare the position before and after.");
    expect(shown.explanation).not.toContain("checked reason");
  });

  it("keeps every fixed Nano position on the same checked rendering path", () => {
    expect(NANO_CHECK_CASES).toHaveLength(24);
    for (const testCase of NANO_CHECK_CASES) {
      const choice = defaultLiveTeachingSelection(testCase.input);
      const check = verifyLiveTeachingSelection(choice, testCase.input);
      const shown = renderLiveTeachingSelection(choice, testCase.input);
      expect(check.passed, testCase.id).toBe(true);
      expect(shown.headline.length, testCase.id).toBeGreaterThan(0);
      expect(shown.explanation.length, testCase.id).toBeGreaterThan(0);
      if (testCase.input.classification === "inaccuracy" || testCase.input.classification === "mistake" || testCase.input.classification === "blunder") {
        expect(shown.explanation, testCase.id).toContain(testCase.input.playedSan);
      }
    }
  });
});
