import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { CoachResponse } from "@grounded-chess/hybrid-ai";
import { LiveCoachFeedback, type CoachSubState, type MoveGrade } from "./LiveCoachFeedback";

const GRADE: MoveGrade = {
  turnId: 3,
  ply: 3,
  playedSan: "g4",
  playedUci: "g2g4",
  bestSan: "Nc3",
  bestUci: "b1c3",
  bestFrom: "b1",
  bestTo: "c3",
  classification: "blunder",
  cpLoss: 9900,
  fenBefore: "rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2",
  facts: [],
  replySan: "Qh4#",
};

const CLOUD_ANSWER: CoachResponse = {
  headline: "g4 lets Qh4# end the game",
  explanation: "After g4 the queen comes to h4 with mate.",
  tacticalPlan: "Take the move back and play Nc3.",
  inferenceSource: "in_cloud",
  modelId: "gemini-3.5-flash-lite",
  modelLabel: "gemini-3.5-flash-lite (cloud)",
  savedAnswer: null,
  requestedMode: "prefer_on_device",
  latencyMs: 1200,
  offlineCapable: true,
  remoteConfigPolicy: "remote_config:prefer_on_device",
  groundedCheck: { passed: true, flaggedMoves: [] },
};

const OFFLINE_ANSWER: CoachResponse = {
  ...CLOUD_ANSWER,
  inferenceSource: "deterministic_fallback",
  modelId: null,
  modelLabel: "Offline coach (no AI)",
  fallbackReason:
    "gemini-3.5-flash-lite is overloaded right now (500, 2 tries). The offline coach answered.",
};

function render(coach: CoachSubState): string {
  return renderToStaticMarkup(
    <LiveCoachFeedback
      feedback={{ status: "graded", grade: GRADE, coach }}
      canTakeBack
      onTakeBackRetry={() => undefined}
      onExplain={() => undefined}
      hasMoves
    />,
  );
}

describe("Live Coach when no move stops the mate", () => {
  it("reads \"Mate can't be stopped\" with the mating reply, not Good, and does not ask to retry", () => {
    const markup = renderToStaticMarkup(
      <LiveCoachFeedback
        feedback={{
          status: "graded",
          grade: {
            ...GRADE,
            playedSan: "a3",
            playedUci: "a2a3",
            bestSan: "a3",
            bestUci: "a2a3",
            classification: "best",
            cpLoss: 0,
            fenBefore: "8/8/8/8/8/6k1/P3q3/7K w - - 0 1",
            replySan: "Qg2#",
            scoreBefore: { type: "mate", value: -1 },
            scoreAfter: { type: "mate", value: -1 },
            mateUnstoppable: true,
          },
          coach: { status: "idle" },
        }}
        canTakeBack
        onTakeBackRetry={() => undefined}
        onExplain={() => undefined}
        hasMoves
      />,
    );
    expect(markup).toContain("Mate can&#x27;t be stopped");
    expect(markup).toContain("Every move here allows mate: after a3, Black mates with Qg2#.");
    expect(markup).not.toContain(">Best<");
    expect(markup).not.toContain(">Good<");
    expect(markup).not.toContain("Take back");
  });

  it("shows \"Allows mate\" instead of a pawn count when a move allows mate", () => {
    const markup = renderToStaticMarkup(
      <LiveCoachFeedback
        feedback={{
          status: "graded",
          grade: { ...GRADE, cpLoss: 1000, scoreBefore: { type: "cp", value: 30 }, scoreAfter: { type: "mate", value: -1 } },
          coach: { status: "idle" },
        }}
        canTakeBack
        onTakeBackRetry={() => undefined}
        onExplain={() => undefined}
        hasMoves
      />,
    );
    expect(markup).toContain("Allows mate");
    expect(markup).not.toContain("Checkmate");
  });
});

describe("Live Coach after a weak move", () => {
  it("offers Ask again when the offline coach answered, so the models can be asked again", () => {
    const markup = render({ status: "ready", response: OFFLINE_ANSWER });
    expect(markup).toContain("Offline coach (no AI)");
    expect(markup).toContain("Ask again");
    expect(markup).toContain("Take back &amp; retry");
  });

  it("does not offer Ask again when a model's answer is shown", () => {
    const markup = render({ status: "ready", response: CLOUD_ANSWER });
    expect(markup).toContain("Cloud · gemini-3.5-flash-lite");
    expect(markup).not.toContain("Ask again");
  });

  it("labels a saved answer as saved, with its date, and offers Ask again", () => {
    const savedAt = new Date(2026, 10, 25, 12).getTime();
    const markup = render({
      status: "ready",
      response: {
        ...CLOUD_ANSWER,
        modelLabel: "gemini-3.5-flash-lite (cloud) · saved answer (25 Nov)",
        savedAnswer: { savedAt, modelId: "gemini-3.5-flash-lite", layer: "user" },
        latencyMs: 4_100,
        fallbackReason:
          "gemini-3.5-flash-lite did not answer within 20 s. No checked answer came back, so a saved answer from gemini-3.5-flash-lite (25 Nov) is shown.",
      },
    });
    expect(markup).toContain("Cloud · gemini-3.5-flash-lite · saved answer (25 Nov");
    expect(markup).not.toContain("4100 ms");
    expect(markup).toContain("Ask again");
  });

  it("does not mark a saved answer as rejected when a fresh reply was rejected before it", () => {
    const markup = render({
      status: "ready",
      response: {
        ...CLOUD_ANSWER,
        savedAnswer: { savedAt: new Date(2026, 10, 25, 12).getTime(), modelId: "gemini-3.5-flash-lite", layer: "public" },
        rejectedModelAnswer: { source: "in_cloud", modelLabel: "gemini-3.5-flash-lite (cloud)", flaggedMoves: ["Qh5"] },
      },
    });
    expect(markup).toContain("saved answer (25 Nov");
    expect(markup).toContain("Moves checked");
    expect(markup).not.toContain("AI reply rejected");
  });

  it("still offers Explain my move before the coach was asked", () => {
    const markup = render({ status: "idle" });
    expect(markup).toContain("Explain my move");
    expect(markup).not.toContain("Ask again");
  });
});

describe("Live Coach shows the engine's key reason under a model's answer", () => {
  it("adds the engine's sentence, labelled, under a cloud answer", () => {
    const markup = render({ status: "ready", response: CLOUD_ANSWER });
    expect(markup).toContain('data-testid="engine-key-reason"');
    expect(markup).toContain("Engine:");
    expect(markup).toContain("After g4, Black has Qh4#, which is checkmate.");
  });

  it("does not repeat it under the offline coach, whose text is the engine's own", () => {
    expect(render({ status: "ready", response: OFFLINE_ANSWER })).not.toContain("engine-key-reason");
  });

  it("names the lost piece for a rook left hanging", () => {
    const markup = renderToStaticMarkup(
      <LiveCoachFeedback
        feedback={{
          status: "graded",
          grade: {
            ...GRADE,
            playedSan: "Bh6",
            bestSan: "Rg1",
            fenBefore: "rn1qk2r/ppp2ppp/3b1n2/3p4/3P4/2N1B3/PPPQPPbP/R3KB1R w KQkq - 0 7",
            replySan: "Bxh1",
            cpLoss: 660,
          },
          coach: { status: "ready", response: CLOUD_ANSWER },
        }}
        canTakeBack
        onTakeBackRetry={() => undefined}
        onExplain={() => undefined}
        hasMoves
      />,
    );
    expect(markup).toContain("Engine:");
    expect(markup).toContain("rook on h1");
    expect(markup).toContain("Bxh1");
  });
});

describe("Live Coach while a model is choosing a lesson", () => {
  const draft = {
    headline: "g4 allows mate",
    explanation: "After g4, Black has Qh4#, which is checkmate. Better was Nc3.",
  };

  it("shows the engine's text at once with an honest status, and no model label or buttons", () => {
    const markup = render({ status: "drafting", draft, writer: "Gemini Nano" });
    expect(markup).toContain("Engine facts · Gemini Nano is choosing a lesson…");
    expect(markup).toContain("g4 allows mate");
    expect(markup).toContain("After g4, Black has Qh4#");
    expect(markup).not.toContain("On device · Gemini Nano");
    expect(markup).not.toContain("Moves checked");
    expect(markup).not.toContain("Explain my move");
    expect(markup).not.toContain("Ask again");
  });

  it("names the cloud model when it is the one writing", () => {
    expect(render({ status: "drafting", draft, writer: "gemini-3.5-flash-lite" })).toContain(
      "Engine facts · gemini-3.5-flash-lite is choosing a lesson…",
    );
  });
});
