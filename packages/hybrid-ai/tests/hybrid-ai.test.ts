import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FirebaseError } from "firebase/app";
import { InferenceMode, InferenceSource, type AI, type HybridParams } from "firebase/ai";
import {
  PRESET_AGENTS,
  type OpponentTwinProfile,
} from "@grounded-chess/chess-core";
import {
  buildCounterfactualPrompt,
  buildDeepReviewPrompt,
  buildHybridModelParams,
  buildInGameFeedbackPrompt,
  buildMoveExplanationPrompt,
  buildDeterministicCounterfactualFallback,
  buildDeterministicDeepReviewFallback,
  buildDeterministicInGameFeedbackFallback,
  buildDeterministicMoveFallback,
  buildDeterministicPuzzleHintFallback,
  buildPuzzleHintPrompt,
  buildScoutingReportPrompt,
  buildVerifiedStreamPreview,
  describeAnswerSource,
  describeLastAnswerSource,
  EMPTY_TELEMETRY_SUMMARY,
  formatMeasured,
  collectAllowedSansForCounterfactual,
  collectAllowedSansForInGameFeedback,
  verifyInGameFeedbackAnswer,
  verifyCounterfactualAnswer,
  collectAllowedSansForMove,
  collectAllowedSansForPuzzleHint,
  checkChromeNanoStatus,
  DEFAULT_RUNTIME_POLICY,
  describeAppCheckTokenFailure,
  firestoreExercisePath,
  firestoreGamePath,
  firestoreOpponentPath,
  firestoreTelemetryPath,
  GroundedSyncStore,
  MemoryOpeningBookStore,
  SYNCED_BOOK_POSITIONS,
  FullBookStorageError,
  HybridChessCoach,
  initGroundedFirebase,
  isFirebaseConfigured,
  MOVE_COACH_JSON_SCHEMA,
  MOVE_COACH_SCHEMA,
  normalizeRuntimePolicy,
  parseCoachStructuredOutput,
  parseDeepReviewStructuredOutput,
  parseScoutingReportStructuredOutput,
  readablePartialCoachPayload,
  readFirebaseConfigFromEnv,
  resetGroundedFirebaseCache,
  resolveAppCheckPlan,
  sanitizeModelName,
  setLogSink,
  resolveRoutingDecision,
  TelemetryLog,
  verifyCoachOutputGrounding,
  verifyScoutingReportGrounding,
  warmUpOnDeviceModel,
  type CoachResponse,
  type ExplainInGameFeedbackInput,
  type StreamChunkEvent,
  type GameReviewReport,
} from "../src/index.js";
import {
  SAMPLE_COUNTERFACTUAL,
  SAMPLE_EXERCISE,
  SAMPLE_FACTS,
  SAMPLE_MOVE_INPUT,
  DEEP_MODEL_POLICY,
  AGENT_CLUB_ANSWER,
  SAMPLE_SCOUTING_ANSWER,
} from "./fixtures.js";

const SAMPLE_REVIEW: GameReviewReport = {
  id: "opera-1858",
  title: "Morphy vs Duke Karl (Opera Game, 1858)",
  pgn: "1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7 8. Nc3 c6 9. Bg5 b5",
  totalPlies: 18,
  accuracyWhite: 96.4,
  accuracyBlack: 62.1,
  counts: {
    best: 10,
    good: 4,
    inaccuracy: 1,
    mistake: 1,
    blunder: 2,
  },
  plies: [
    {
      ply: 6,
      moveNumber: 3,
      color: "b",
      uci: "c8g4",
      san: "Bg4",
      bestUci: "b8d7",
      bestSan: "Nd7",
      fenBefore: "rnbqkbnr/ppp2ppp/3p4/4p3/3PP3/5N2/PPP2PPP/RNBQKB1R b KQkq - 0 3",
      fenAfter: "rn1qkbnr/ppp2ppp/3p4/4p3/3PP1b1/5N2/PPP2PPP/RNBQKB1R w KQkq - 1 4",
      evalBefore: { type: "cp", value: 55 },
      evalAfter: { type: "cp", value: 180 },
      cpLoss: 125,
      classification: "mistake",
      pvSan: ["dxe5", "Bxf3", "Qxf3"],
      facts: [],
    },
  ],
  criticalMoments: [
    {
      ply: 6,
      moveNumber: 3,
      color: "b",
      uci: "c8g4",
      san: "Bg4",
      bestUci: "b8d7",
      bestSan: "Nd7",
      fenBefore: "rnbqkbnr/ppp2ppp/3p4/4p3/3PP3/5N2/PPP2PPP/RNBQKB1R b KQkq - 0 3",
      fenAfter: "rn1qkbnr/ppp2ppp/3p4/4p3/3PP1b1/5N2/PPP2PPP/RNBQKB1R w KQkq - 1 4",
      evalBefore: { type: "cp", value: 55 },
      evalAfter: { type: "cp", value: 180 },
      cpLoss: 125,
      classification: "mistake",
      pvSan: ["dxe5", "Bxf3", "Qxf3"],
      facts: [],
    },
  ],
};

// Expected warnings (rejected models, missing App Check) stay out of the test output.
beforeEach(() => {
  setLogSink(() => undefined);
});

afterEach(() => {
  delete (globalThis as Record<string, unknown>).LanguageModel;
  resetGroundedFirebaseCache();
  setLogSink(null);
});

describe("Hybrid Prompt Builder & SDK Params Compliance", () => {
  it("builds grounded prompts containing verified FEN, PV, and anti-hallucination rules", () => {
    const movePrompt = buildMoveExplanationPrompt(SAMPLE_MOVE_INPUT);
    expect(movePrompt).toContain("Recommended move: Nf3");
    expect(movePrompt).toContain("Verified principal variation: Nf3 Nc6 Bb5");
    expect(movePrompt).toContain("[plan/chess.js] Nf3 develops the kingside knight");
    expect(movePrompt).toContain("Mention ONLY moves present");

    const cfPrompt = buildCounterfactualPrompt({ report: SAMPLE_COUNTERFACTUAL });
    expect(cfPrompt).toContain("Engine's move: Nf3");
    expect(cfPrompt).toContain("Compared move: f4");
    expect(cfPrompt).toContain("f4 is about 0.8 pawns worse");
    expect(cfPrompt).not.toMatch(/\bcp\b|centipawn/i);
    expect(cfPrompt).toContain("Opponent reply exf4");
    expect(cfPrompt).toContain(
      "Key reason (state it plainly, naming the piece and its square, or the mate): After f4, your pawn on f4 is unprotected, and Black takes it with exf4.",
    );

    const hintPrompt = buildPuzzleHintPrompt({
      exercise: SAMPLE_EXERCISE,
      hintStage: 1,
      deterministicHint: "Look for a back-rank rook motif.",
    });
    expect(hintPrompt).toContain("Do NOT reveal or name the exact solution move");

    const reviewPrompt = buildDeepReviewPrompt(SAMPLE_REVIEW);
    expect(reviewPrompt).not.toContain("Morphy vs Duke Karl");
    expect(reviewPrompt).toContain("Game length: 9 moves.");
    expect(reviewPrompt).toContain("White (9 moves): accuracy 96.4%");
    expect(reviewPrompt).toContain("Black (9 moves): accuracy 62.1%; 0 best moves, 0 good moves, 0 minor slips, 1 mistake, 0 big mistakes.");
    expect(reviewPrompt).toContain("Move 3, Black played Bg4 (mistake); better was Nd7, about 1.3 pawns better.");
    expect(reviewPrompt).not.toMatch(/\bpl(?:y|ies)\b|\bcp\b|centipawn/i);
  });

  it("enforces strict @firebase/ai HybridParams rules with no forbidden Gemini 3.x/4.x fields", () => {
    const params = buildHybridModelParams({
      mode: InferenceMode.PREFER_ON_DEVICE,
      cloudModel: "gemini-3.5-flash-lite",
      systemInstruction: "Be grounded.",
      maxOutputTokens: 320,
      responseSchema: MOVE_COACH_SCHEMA,
      responseConstraint: MOVE_COACH_JSON_SCHEMA,
    });

    expect(params.mode).toBe(InferenceMode.PREFER_ON_DEVICE);
    // Top-level cloud keys must NOT exist on HybridParams
    expect(Object.keys(params)).not.toContain("model");
    expect(Object.keys(params)).not.toContain("generationConfig");

    // Cloud config strictly inside inCloudParams without forbidden sampling params
    expect(params.inCloudParams?.model).toBe("gemini-3.5-flash-lite");
    const genCfg = params.inCloudParams?.generationConfig as Record<string, unknown>;
    expect(genCfg.maxOutputTokens).toBe(320);
    expect(genCfg.responseMimeType).toBe("application/json");
    expect(genCfg.responseSchema).toBeDefined();
    expect(genCfg.temperature).toBeUndefined();
    expect(genCfg.topP).toBeUndefined();
    expect(genCfg.topK).toBeUndefined();
    expect(genCfg.presencePenalty).toBeUndefined();
    expect(genCfg.frequencyPenalty).toBeUndefined();

    // On-device config strictly inside onDeviceParams
    expect(params.onDeviceParams?.createOptions?.expectedInputs).toEqual([
      { type: "text", languages: ["en"] },
    ]);
    expect(params.onDeviceParams?.createOptions?.expectedOutputs).toEqual([
      { type: "text", languages: ["en"] },
    ]);
    expect(params.onDeviceParams?.promptOptions?.responseConstraint).toEqual(
      MOVE_COACH_JSON_SCHEMA,
    );
  });
});

describe("Response Parsing & Hallucination Grounding Verification", () => {
  const fallback = {
    headline: "Fallback headline",
    explanation: "Fallback explanation",
    tacticalPlan: "Fallback plan",
  };

  it("parses clean JSON and markdown-fenced JSON responses", () => {
    const clean = parseCoachStructuredOutput(
      JSON.stringify({
        headline: "Nf3 develops with tempo",
        explanation: "Nf3 attacks the e5 pawn immediately.",
        tacticalPlan: "After Nc6, continue with Bb5.",
      }),
      fallback,
    );
    expect(clean.payload.headline).toBe("Nf3 develops with tempo");
    expect(clean.payload.tacticalPlan).toBe("After Nc6, continue with Bb5.");
    expect(clean.missingFields).toEqual([]);

    const fenced = parseCoachStructuredOutput(
      "```json\n{\"headline\":\"H\",\"explanation\":\"E\",\"tacticalPlan\":\"P\"}\n```",
      fallback,
    );
    expect(fenced).toEqual({
      payload: { headline: "H", explanation: "E", tacticalPlan: "P" },
      missingFields: [],
    });
  });

  it("falls back cleanly to plain-text parsing when an on-device model emits prose", () => {
    const plain = parseCoachStructuredOutput(
      "Nf3 develops the knight cleanly.\nIt pressures the e5 pawn right away.\nAfter Nc6, White plays Bb5.",
      fallback,
    );
    expect(plain.payload.headline).toBe("Nf3 develops the knight cleanly.");
    expect(plain.payload.explanation).toBe("It pressures the e5 pawn right away.");
    expect(plain.payload.tacticalPlan).toBe("After Nc6, White plays Bb5.");
    expect(plain.missingFields).toEqual([]);
  });

  it("parses deep review JSON and falls back cleanly on malformed output", () => {
    const deepFallback = {
      executiveSummary: "Fallback summary",
      topWeakness: "Weakness",
      strength: "Strength",
      studyPlan: ["Step 1"],
      drillFocus: "Tactics",
    };
    const parsed = parseDeepReviewStructuredOutput(
      JSON.stringify({
        executiveSummary: "White dominated development.",
        topWeakness: "Black played Bg4 prematurely.",
        strength: "96.4% White accuracy.",
        studyPlan: ["Review Nd7", "Practice development"],
        drillFocus: "Opening discipline",
      }),
      deepFallback,
    );
    expect(parsed.payload.studyPlan).toEqual(["Review Nd7", "Practice development"]);
    expect(parsed.payload.drillFocus).toBe("Opening discipline");
    expect(parsed.missingFields).toEqual([]);

    // Prose keeps the summary but reports every other field as missing, so the
    // coach never shows offline text under a model's name.
    const degraded = parseDeepReviewStructuredOutput("Plain summary text.", deepFallback);
    expect(degraded.payload.executiveSummary).toBe("Plain summary text.");
    expect(degraded.missingFields).toEqual([
      "topWeakness",
      "strength",
      "studyPlan",
      "drillFocus",
    ]);
    expect(parseDeepReviewStructuredOutput("", deepFallback).missingFields).toHaveLength(5);
  });

  it("passes grounded outputs and flags hallucinated SAN moves", () => {
    const ok = verifyCoachOutputGrounding(
      "Nf3 develops the knight on f3 and pressures the e5 pawn. If Nc6, play Bb5.",
      ["Nf3", "Nc6", "Bb5"],
    );
    expect(ok.passed).toBe(true);
    expect(ok.flaggedMoves).toEqual([]);

    const hallucinated = verifyCoachOutputGrounding(
      "Play Nf3, then sacrifice with Bxf7+ and Qh5#.",
      ["Nf3", "Nc6", "Bb5"],
    );
    expect(hallucinated.passed).toBe(false);
    expect(hallucinated.flaggedMoves).toEqual(
      expect.arrayContaining(["Bxf7+", "Qh5#"]),
    );
  });
});

describe("Routing Policy Resolution & Remote Config Sanitization", () => {
  it("uses Remote Config defaults for explain_move and upgrades deep_review to cloud when online & >= minMoves", () => {
    const moveRoute = resolveRoutingDecision({
      task: "explain_move",
      overrideMode: "auto",
      policy: DEFAULT_RUNTIME_POLICY,
      isOnline: true,
    });
    expect(moveRoute.sdkMode).toBe(InferenceMode.PREFER_ON_DEVICE);
    expect(moveRoute.cloudModel).toBe("gemini-3.5-flash-lite");

    const deepOnline = resolveRoutingDecision({
      task: "deep_review",
      overrideMode: "auto",
      policy: DEFAULT_RUNTIME_POLICY,
      isOnline: true,
      totalPlies: 18,
    });
    expect(deepOnline.sdkMode).toBe(InferenceMode.PREFER_IN_CLOUD);
    expect(deepOnline.cloudModel).toBe("gemini-3.5-flash-lite");

    const deepOffline = resolveRoutingDecision({
      task: "deep_review",
      overrideMode: "auto",
      policy: DEFAULT_RUNTIME_POLICY,
      isOnline: false,
      totalPlies: 18,
    });
    // Offline, a cloud-preferring task never gets a mode that can reach the network.
    expect(deepOffline.sdkMode).toBe(InferenceMode.ONLY_ON_DEVICE);
    expect(deepOffline.cloudAllowed).toBe(false);
    expect(deepOffline.offlineCapable).toBe(true);

    const shortGame = resolveRoutingDecision({
      task: "deep_review",
      overrideMode: "auto",
      policy: DEFAULT_RUNTIME_POLICY,
      isOnline: true,
      totalPlies: 4,
    });
    expect(shortGame.sdkMode).toBe(InferenceMode.PREFER_ON_DEVICE);
    expect(shortGame.cloudModel).toBe("gemini-3.5-flash-lite");
  });

  it("respects explicit user mode override and rejects deprecated gemini-2.5 models", () => {
    const override = resolveRoutingDecision({
      task: "explain_move",
      overrideMode: "only_on_device",
      policy: DEFAULT_RUNTIME_POLICY,
      isOnline: true,
    });
    expect(override.sdkMode).toBe(InferenceMode.ONLY_ON_DEVICE);
    expect(override.requestedModeLabel).toBe("only_on_device");

    const noDeviceApi = resolveRoutingDecision({
      task: "explain_move",
      overrideMode: "auto",
      policy: DEFAULT_RUNTIME_POLICY,
      isOnline: true,
      onDeviceApiAvailable: false,
    });
    expect(noDeviceApi.requestedModeLabel).toBe("prefer_in_cloud");
    const noDeviceApiOffline = resolveRoutingDecision({
      task: "explain_move",
      overrideMode: "auto",
      policy: DEFAULT_RUNTIME_POLICY,
      isOnline: false,
      onDeviceApiAvailable: false,
    });
    expect(noDeviceApiOffline.requestedModeLabel).toBe("only_on_device");

    const sanitized = normalizeRuntimePolicy({
      hybrid_inference_mode: "prefer_in_cloud",
      cloud_fallback_model: "gemini-2.5-flash",
      cloud_deep_review_model: "gemini-2.5-pro",
      deep_review_min_moves: "12",
    });
    expect(sanitized.hybridInferenceMode).toBe("prefer_in_cloud");
    expect(sanitized.cloudFallbackModel).toBe("gemini-3.5-flash-lite");
    expect(sanitized.cloudDeepReviewModel).toBe("gemini-3.5-flash-lite");
    expect(sanitized.deepReviewMinMoves).toBe(12);
    expect(
      normalizeRuntimePolicy({ cloud_deep_review_model: "gemini-4-hydrogen" }).cloudDeepReviewModel,
    ).toBe("gemini-4-hydrogen");
  });
});

describe("HybridChessCoach Execution & Telemetry", () => {
  const fakeAI = {} as AI;

  it("routes on_device and in_cloud responses, reads result.response.inferenceSource, and records telemetry", async () => {
    const capturedParams: HybridParams[] = [];
    const telemetry = new TelemetryLog(10);

    const coach = new HybridChessCoach({
      firstOnDeviceDeadlineMs: 0,
      ai: fakeAI,
      policy: DEEP_MODEL_POLICY,
      telemetry,
      isOnline: () => true,
      onDeviceApiAvailable: () => true,
      modelFactory: (ai, params) => {
        capturedParams.push(params);
        return {
          async generateContent() {
            const isDeep = params.inCloudParams?.model === "gemini-4-hydrogen";
            if (isDeep) {
              return {
                response: {
                  text: () =>
                    JSON.stringify({
                      executiveSummary: "White dominated with 96.4% accuracy.",
                      topWeakness: buildDeterministicDeepReviewFallback(SAMPLE_REVIEW).topWeakness,
                      strength: "Rapid piece development.",
                      studyPlan: ["Compare Nd7 vs Bg4"],
                      drillFocus: "Opening development",
                    }),
                  inferenceSource: InferenceSource.IN_CLOUD,
                  usageMetadata: { totalTokenCount: 210 },
                },
              };
            }
            return {
              response: {
                text: () =>
                  JSON.stringify({
                    headline: "Nf3 develops with pressure on e5",
                    explanation: "Nf3 brings the knight out and targets the e5 pawn.",
                    tacticalPlan: "If Black replies Nc6, continue with Bb5.",
                  }),
                inferenceSource: InferenceSource.ON_DEVICE,
                usageMetadata: { totalTokenCount: 64 },
              },
            };
          },
        };
      },
    });

    const moveRes = await coach.explainMove(SAMPLE_MOVE_INPUT);
    expect(moveRes.inferenceSource).toBe("on_device");
    expect(moveRes.modelLabel).toBe("Gemini Nano (on device)");
    expect(moveRes.modelId).toBeNull();
    expect(moveRes.groundedCheck.passed).toBe(true);
    expect(moveRes.tokenCount).toBe(64);
    expect(capturedParams[0].mode).toBe(InferenceMode.PREFER_ON_DEVICE);

    const deepRes = await coach.generateDeepGameReview(SAMPLE_REVIEW);
    expect(deepRes.inferenceSource).toBe("in_cloud");
    expect(deepRes.modelLabel).toBe("gemini-4-hydrogen (cloud review)");
    expect(deepRes.modelId).toBe("gemini-4-hydrogen");
    expect(deepRes.studyPlan).toEqual(["Compare Nd7 vs Bg4"]);
    expect(capturedParams[1].mode).toBe(InferenceMode.PREFER_IN_CLOUD);
    expect(capturedParams[1].inCloudParams?.model).toBe("gemini-4-hydrogen");

    const summary = telemetry.getSummary();
    expect(summary.totalCalls).toBe(2);
    expect(summary.onDeviceCalls).toBe(1);
    expect(summary.inCloudCalls).toBe(1);
    expect(summary.deterministicFallbackCalls).toBe(0);
    expect(summary.moveCheckPassRate).toBe(1);
  });

  it("streams chunks via explainMoveStream and prevents puzzle spoilers before stage 3", async () => {
    const chunks: string[] = [];
    const coach = new HybridChessCoach({
      firstOnDeviceDeadlineMs: 0,
      ai: fakeAI,
      isOnline: () => true,
      modelFactory: () => ({
        async generateContent() {
          return {
            response: {
              text: () =>
                JSON.stringify({
                  headline: "Back-rank idea",
                  explanation: "Look closely — Rd8# wins immediately on the eighth rank.",
                  tacticalPlan: "Check the rook file.",
                }),
              inferenceSource: InferenceSource.ON_DEVICE,
            },
          };
        },
        async generateContentStream() {
          const parts = [
            '{"headline":"Nf3 leads",',
            '"explanation":"Nf3 attacks e5.",',
            '"tacticalPlan":"Continue with Bb5 after Nc6."}',
          ];
          return {
            stream: (async function* () {
              for (const p of parts) {
                yield { text: () => p, inferenceSource: InferenceSource.ON_DEVICE };
              }
            })(),
            response: Promise.resolve({
              text: () => parts.join(""),
              inferenceSource: InferenceSource.ON_DEVICE,
            }),
          };
        },
      }),
    });

    const streamed = await coach.explainMoveStream(SAMPLE_MOVE_INPUT, (evt) => {
      chunks.push(evt.verifiedPreview);
    });
    expect(chunks.length).toBeGreaterThan(0);
    // Previews are readable text, never raw JSON, and hold back the unfinished last word.
    expect(chunks.every((c) => !c.includes("{") && !c.includes('"'))).toBe(true);
    expect(chunks[chunks.length - 1]).toContain("Nf3 attacks");
    expect(streamed.inferenceSource).toBe("on_device");
    expect(streamed.headline).toBe("Nf3 leads");

    const hintStage1 = await coach.explainPuzzleHint({
      exercise: SAMPLE_EXERCISE,
      hintStage: 1,
      deterministicHint: "Look at the weak back rank.",
    });
    expect(hintStage1.explanation).not.toContain("Rd8#");
  });

  it("falls back gracefully to verified deterministic grounding when inference throws or Firebase is unconfigured", async () => {
    const failingCoach = new HybridChessCoach({
      firstOnDeviceDeadlineMs: 0,
      ai: fakeAI,
      isOnline: () => false,
      modelFactory: () => ({
        async generateContent() {
          throw new Error("Offline and on-device model unavailable");
        },
      }),
    });

    const cfRes = await failingCoach.explainCounterfactual({
      report: SAMPLE_COUNTERFACTUAL,
    });
    expect(cfRes.inferenceSource).toBe("deterministic_fallback");
    expect(cfRes.fallbackReason).toContain("Offline");
    expect(cfRes.headline).toContain("Nf3 is better");
    expect(cfRes.explanation).toContain("0.8 pawns");
    expect(cfRes.groundedCheck.passed).toBe(true);

    // Zero-config local mode without Chrome Prompt API
    const demoCoach = new HybridChessCoach({ firstOnDeviceDeadlineMs: 0, ai: null, isOnline: () => false });
    const demoRes = await demoCoach.explainMove(SAMPLE_MOVE_INPUT);
    expect(demoRes.inferenceSource).toBe("deterministic_fallback");
    expect(demoRes.groundedCheck.passed).toBe(true);
  });

  it("maintains ring buffer capacity and notifies subscribers in TelemetryLog", () => {
    const log = new TelemetryLog(2);
    const seenCounts: number[] = [];
    const unsub = log.subscribe((entries) => seenCounts.push(entries.length));

    log.record({
      task: "explain_move",
      source: "on_device",
      modelSource: "on_device",
      rejected: false,
      modelId: null,
      modelLabel: "Gemini Nano",
      savedAnswer: null,
      requestedMode: "prefer_on_device",
      latencyMs: 120,
      online: true,
      groundedPassed: true,
    });
    log.record({
      task: "counterfactual",
      source: "in_cloud",
      modelSource: "in_cloud",
      rejected: false,
      modelId: "gemini-3.5-flash-lite",
      modelLabel: "gemini-3.5-flash-lite",
      savedAnswer: null,
      requestedMode: "prefer_on_device",
      latencyMs: 340,
      online: true,
      groundedPassed: true,
    });
    log.record({
      task: "puzzle_hint",
      source: "on_device",
      modelSource: "on_device",
      rejected: false,
      modelId: null,
      modelLabel: "Gemini Nano",
      savedAnswer: null,
      requestedMode: "prefer_on_device",
      latencyMs: 90,
      online: false,
      groundedPassed: true,
    });
    unsub();

    expect(log.list()).toHaveLength(2);
    expect(log.list()[0].task).toBe("counterfactual");
    expect(log.list()[1].task).toBe("puzzle_hint");
    expect(seenCounts).toEqual([0, 1, 2, 2]);
  });
});

describe("Device Status, Firebase Config & Sync Store", () => {
  it("reports Chrome Gemini Nano availability states and supports local warm-up progress", async () => {
    const unsupported = await checkChromeNanoStatus();
    expect(unsupported.availability).toBe("unsupported");
    expect(unsupported.ready).toBe(false);

    let progressEvents: number[] = [];
    (globalThis as Record<string, unknown>).LanguageModel = {
      availability: vi
        .fn()
        .mockResolvedValueOnce("downloadable")
        .mockResolvedValueOnce("downloadable")
        .mockResolvedValueOnce("available"),
      create: vi.fn().mockImplementation(async (opts) => {
        const listeners: Array<(e: { loaded: number }) => void> = [];
        opts?.monitor?.({
          addEventListener: (eventType: string, cb: (e: { loaded: number }) => void) => {
            listeners.push(cb);
          },
        });
        for (const cb of listeners) {
          cb({ loaded: 0.4 });
          cb({ loaded: 0.9 });
        }
        return { destroy: vi.fn() };
      }),
    };

    const before = await checkChromeNanoStatus();
    expect(before.availability).toBe("downloadable");
    expect(before.canDownload).toBe(true);

    const after = await warmUpOnDeviceModel(null, (p) => progressEvents.push(p));
    expect(progressEvents).toEqual([0.4, 0.9, 1]);
    expect(after.availability).toBe("available");
    expect(after.ready).toBe(true);
  });

  it("never fakes warm-up progress and starts a download only after a click", async () => {
    const progress: number[] = [];
    const missing = await warmUpOnDeviceModel({} as AI, (p) => progress.push(p));
    expect(missing.availability).toBe("unsupported");
    expect(missing.chromeFlagsHint).toContain("Chrome 148");
    expect(missing.chromeFlagsHint).toContain("chrome://on-device-internals");
    expect(progress).toEqual([]);

    const create = vi.fn();
    (globalThis as Record<string, unknown>).LanguageModel = {
      availability: vi.fn().mockResolvedValue("downloadable"),
      create,
    };
    vi.stubGlobal("navigator", { userActivation: { isActive: false } });
    try {
      await expect(warmUpOnDeviceModel(null)).rejects.toThrow("Click Warm Up Gemini Nano");
      expect(create).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("handles unconfigured env cleanly in Demo / Local-Only mode", async () => {
    const emptyCfg = readFirebaseConfigFromEnv({});
    expect(isFirebaseConfigured(emptyCfg)).toBe(false);

    const services = await initGroundedFirebase(emptyCfg);
    expect(services.configured).toBe(false);
    expect(services.ai).toBeNull();
    expect(services.configStatusLabel).toContain("Demo / Local Only");
  });

  it("persists games, exercises, and telemetry via local fallback and exposes Android-compatible Firestore paths", async () => {
    expect(firestoreGamePath("uid123", "g1")).toBe("users/uid123/games/g1");
    expect(firestoreExercisePath("uid123", "ex1")).toBe("users/uid123/exercises/ex1");
    expect(firestoreTelemetryPath("uid123")).toBe("users/uid123/telemetry/latest");

    const store = new GroundedSyncStore({
      db: null,
      auth: null,
      platform: "web",
    });
    const init = await store.init();
    expect(init.mode).toBe("local_storage");

    const observedGames: number[] = [];
    const unsub = store.subscribeGames((games) => observedGames.push(games.length));

    await store.saveGame({
      id: "opera-1858",
      title: "Opera Game",
      pgn: "1. e4 e5",
      accuracyWhite: 96,
      accuracyBlack: 62,
      criticalCount: 3,
      deepReviewSummary: "Rapid development wins.",
    });
    await store.saveExercise(SAMPLE_EXERCISE);
    await store.syncTelemetry({ onDeviceCalls: 5, inCloudCalls: 2 });
    unsub();

    const games = await store.listGames();
    expect(games).toHaveLength(1);
    expect(games[0].platform).toBe("web");

    const exercises = await store.listExercises();
    expect(exercises).toHaveLength(1);
    expect(exercises[0].solutionSan).toBe("Rd8#");

    const tel = await store.getLatestTelemetry();
    expect(tel?.totalOnDeviceCalls).toBe(5);
    expect(tel?.totalCloudCalls).toBe(2);
    expect(tel?.lastPlatform).toBe("web");
    expect(observedGames).toEqual([0, 1]);
  });
});

describe("Opponent Twin Scouting, In-Game Prep Coach & Opponent Persistence", () => {
  const fakeAI = {} as AI;
  const clubTwin: OpponentTwinProfile = PRESET_AGENTS.find(
    (a) => a.name === "Club",
  )!;

  it("generates grounded Scouting Reports via PREFER_IN_CLOUD (gemini-4-hydrogen) online and falls back cleanly offline", async () => {
    const capturedParams: HybridParams[] = [];
    const prompt = buildScoutingReportPrompt(clubTwin);
    expect(prompt).not.toMatch(/1650|9%|Lichess|blunder rate/i);
    expect(prompt).toContain("Scout Club: built-in R9 practice agent, no real player or game history behind it.");
    expect(prompt).toContain(
      "R9 level Club is an app setting, not an Elo rating or measured playing strength.",
    );
    expect(prompt).toContain("Rules: no human rating, statistics, style or weakness for this agent.");
    // The preset's stub games and hand-set style are not facts about any player.
    expect(prompt.replace(/^Rules:.*$/m, "")).not.toMatch(/\d+ games?\b|Solid Positional|castling|aggression/i);

    const coachOnline = new HybridChessCoach({
      firstOnDeviceDeadlineMs: 0,
      ai: fakeAI,
      policy: DEEP_MODEL_POLICY,
      isOnline: () => true,
      modelFactory: (ai, params) => {
        capturedParams.push(params);
        return {
          async generateContent() {
            return {
              response: {
                text: () => AGENT_CLUB_ANSWER,
                inferenceSource: InferenceSource.IN_CLOUD,
                usageMetadata: { totalTokenCount: 180 },
              },
            };
          },
        };
      },
    });

    const onlineReport = await coachOnline.generateScoutingReport(clubTwin);
    expect(capturedParams[0].mode).toBe(InferenceMode.PREFER_IN_CLOUD);
    expect(capturedParams[0].inCloudParams?.model).toBe("gemini-4-hydrogen");
    expect(onlineReport.inferenceSource).toBe("in_cloud");
    expect(onlineReport.modelLabel).toBe("gemini-4-hydrogen (cloud scouting)");
    expect(onlineReport.groundedCheck.passed).toBe(true);
    expect(onlineReport.gamePlan).toHaveLength(3);

    // Offline deterministic fallback stays 100% grounded
    const coachOffline = new HybridChessCoach({ firstOnDeviceDeadlineMs: 0, ai: null, isOnline: () => false });
    const offlineReport = await coachOffline.generateScoutingReport(clubTwin);
    expect(offlineReport.inferenceSource).toBe("deterministic_fallback");
    expect(offlineReport.groundedCheck.passed).toBe(true);
    expect(offlineReport.headline).toBe("Club — built-in R9 practice agent, Club setting");
    expect(JSON.stringify(offlineReport)).not.toMatch(/\d+ games?\b|castl|\d+\s*Elo|\d+%|Lichess/i);

    // A report with sample game counts and castling rates is rejected for a built-in agent.
    const invented = verifyScoutingReportGrounding(
      parseScoutingReportStructuredOutput(SAMPLE_SCOUTING_ANSWER, offlineReport).payload,
      clubTwin,
    );
    expect(invented.passed).toBe(false);
    expect(invented.flaggedMoves).toEqual(expect.arrayContaining(["games:4", "games:1"]));
    expect(invented.contradictions).toEqual(
      expect.arrayContaining(["75% (this agent has no measured percentages)"]),
    );

    // The former Lichess-fit claims are not facts about an R9 level and stay rejected.
    const obsoleteAgentStats = verifyScoutingReportGrounding(
      {
        headline: "Club, 1650 Elo",
        styleSummary: "A Lichess blitz player who blunders on about 9% of moves.",
        keyOpenings: "The Ruy Lopez and the Sicilian Najdorf.",
        weaknessToTarget: "It makes a mistake on 9% of moves.",
        gamePlan: ["Prepare for the Ruy Lopez.", "Study the Sicilian Najdorf.", "Keep it tactical."],
      },
      clubTwin,
    );
    expect(obsoleteAgentStats.passed).toBe(false);
    expect(obsoleteAgentStats.flaggedMoves).toContain("Elo:1650");
    expect(obsoleteAgentStats.contradictions).toContain("9% (this agent has no measured percentages)");

    // Hallucination guard catches fabricated Elo, game count, and ungrounded SAN moves
    const badGrounding = verifyScoutingReportGrounding(
      {
        headline: "2400 Elo Grandmaster across 250 games",
        styleSummary: "Always sacrifices immediately with Qh7#.",
        keyOpenings: "Plays strange lines.",
        weaknessToTarget: "None.",
        gamePlan: ["Play Qh7#."],
      },
      clubTwin,
    );
    expect(badGrounding.passed).toBe(false);
    expect(badGrounding.flaggedMoves).toEqual(
      expect.arrayContaining(["Elo:2400", "games:250", "Qh7#"]),
    );

    // A preset has no rating, so even its own engine setting may not be stated as one.
    const presetRating = verifyScoutingReportGrounding(
      { ...onlineReport, headline: "Club (1650 Elo) — Solid" },
      clubTwin,
    );
    expect(presetRating.flaggedMoves).toContain("Elo:1650");

    // An imported twin's measured rating may be cited (within 50), and is labelled measured.
    const importedTwin: OpponentTwinProfile = {
      ...clubTwin,
      id: "lichess-alex",
      name: "Alex",
      source: "lichess",
      style: { ...clubTwin.style, targetElo: 1712, ratingSource: "player_games" },
    };
    expect(buildScoutingReportPrompt(importedTwin)).toContain("Measured rating: 1712 Elo");
    expect((await coachOffline.generateScoutingReport(importedTwin)).headline).toContain("(rated about 1712)");
    const importedCheck = verifyScoutingReportGrounding(
      { ...onlineReport, headline: "Alex (1700 Elo) — Solid", styleSummary: "Rated 2100 Elo online." },
      importedTwin,
    );
    expect(importedCheck.flaggedMoves).toContain("Elo:2100");
    expect(importedCheck.flaggedMoves).not.toContain("Elo:1700");
  });

  it("delivers zero-jargon in-game feedback on device without exposing raw cp or plies", async () => {
    const capturedParams: HybridParams[] = [];
    const input = {
      fenBefore: "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 2 4",
      playedSan: "Ng5",
      bestSan: "d3",
      pawnLoss: 1.4,
      classification: "mistake" as const,
      twinName: "Club",
      twinStyleLabel: "Solid Positional",
      facts: [
        {
          id: "f1",
          category: "eval" as const,
          statement: "d3 outperforms Ng5 by 140 cp over 3 plies.",
          verifiedBy: "stockfish-19" as const,
        },
      ],
    };

    const builtPrompt = buildInGameFeedbackPrompt(input);
    expect(builtPrompt).not.toMatch(/\bcp\b/i);
    expect(builtPrompt).not.toMatch(/\bplies?\b/i);
    expect(builtPrompt).toContain("1.4 pawns");

    const coach = new HybridChessCoach({
      firstOnDeviceDeadlineMs: 0,
      ai: fakeAI,
      isOnline: () => false,
      onDeviceReady: async () => true,
      modelFactory: (ai, params) => {
        capturedParams.push(params);
        return {
          async generateContent() {
            return {
              response: {
                text: () =>
                  JSON.stringify({ focus: "engine_choice", approach: "replay" }),
                inferenceSource: InferenceSource.ON_DEVICE,
              },
            };
          },
        };
      },
    });

    const feedback = await coach.explainInGameFeedback(input);
    // Offline: on device only, so the SDK has no cloud to fall back to.
    expect(capturedParams[0].mode).toBe(InferenceMode.ONLY_ON_DEVICE);
    expect(feedback.inferenceSource).toBe("on_device");
    expect(feedback.modelLabel).toBe("Gemini Nano (on device)");
    expect(feedback.groundedCheck.passed).toBe(true);
    expect(feedback.explanation).not.toMatch(/\bcp\b/i);
    expect(feedback.explanation).not.toMatch(/\bplies?\b/i);
    expect(feedback.explanation).toContain("The engine prefers d3 to Ng5.");

    // Deterministic offline fallback also has zero jargon
    const offlineCoach = new HybridChessCoach({ firstOnDeviceDeadlineMs: 0, ai: null, isOnline: () => false });
    const offlineFeedback = await offlineCoach.explainInGameFeedback(input);
    expect(offlineFeedback.inferenceSource).toBe("deterministic_fallback");
    expect(offlineFeedback.groundedCheck.passed).toBe(true);
    expect(offlineFeedback.explanation).not.toMatch(/\bcp\b/i);
    expect(offlineFeedback.explanation).not.toMatch(/\bplies?\b/i);
  });

  it("syncs a trimmed opening book but plays from the full book kept on the device, also after a reload", async () => {
    expect(firestoreOpponentPath("uid123", "twin-1")).toBe(
      "users/uid123/opponents/twin-1",
    );

    const storage = new Map<string, string>();
    const storageLike = {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
    };
    const bookStore = new MemoryOpeningBookStore();
    const store = new GroundedSyncStore({
      db: null,
      auth: null,
      platform: "web",
      storage: storageLike,
      bookStore,
    });
    await store.init();

    const positions = SYNCED_BOOK_POSITIONS + 250;
    const bigBookWhite: OpponentTwinProfile["openingBookWhite"] = {};
    for (let i = 0; i < positions; i++) {
      bigBookWhite[`pos-${i} w KQkq -`] = [
        { uci: "e2e4", san: "e4", count: i + 1, wins: i, draws: 0, losses: 1 },
      ];
    }
    const largeTwin: OpponentTwinProfile = {
      ...clubTwin,
      id: "large-club-twin",
      r9Style: {
        weights: [0.1, -0.2, 0.3, -0.4, 0.5, -0.6, 0.7, -0.8, 0.9, -1],
        moves: 14,
      },
      openingBookWhite: bigBookWhite,
      openingBookBlack: {},
    };

    const observed: number[][] = [];
    const unsub = store.subscribeOpponentTwins((list) =>
      observed.push(list.map((t) => Object.keys(t.openingBookWhite).length)),
    );
    const saved = await store.saveOpponentTwin(largeTwin);
    unsub();

    // The synced record (localStorage / Firestore) is trimmed, keeping the most-played positions.
    expect(Object.keys(saved.openingBookWhite)).toHaveLength(SYNCED_BOOK_POSITIONS);
    expect(saved.r9Style).toEqual(largeTwin.r9Style);
    expect(saved.openingBookWhite[`pos-${positions - 1} w KQkq -`]).toBeDefined();
    expect(saved.openingBookWhite["pos-0 w KQkq -"]).toBeUndefined();
    const rawLocal = [...storage.entries()].find(([key]) => key.endsWith(":opponents"));
    expect(rawLocal).toBeDefined();
    const localDoc = JSON.parse(rawLocal![1])["large-club-twin"];
    expect(Object.keys(localDoc.openingBookWhite)).toHaveLength(SYNCED_BOOK_POSITIONS);
    expect(localDoc.r9Style).toEqual(largeTwin.r9Style);

    // Every read the app uses sees the full book.
    expect(observed).toEqual([[], [positions]]);
    const listed = await store.listOpponentTwins();
    expect(listed).toHaveLength(1);
    expect(listed[0].r9Style).toEqual(largeTwin.r9Style);
    expect(Object.keys(listed[0].openingBookWhite)).toHaveLength(positions);

    // A fresh store over the same device storage (a page reload) restores the full book.
    const reloaded = new GroundedSyncStore({
      db: null,
      auth: null,
      platform: "web",
      storage: storageLike,
      bookStore,
    });
    const afterReload: number[][] = [];
    const unsubReloaded = reloaded.subscribeOpponentTwins((list) =>
      afterReload.push(list.map((t) => Object.keys(t.openingBookWhite).length)),
    );
    await reloaded.init();
    unsubReloaded();
    expect(afterReload[0]).toEqual([SYNCED_BOOK_POSITIONS]);
    expect(afterReload[afterReload.length - 1]).toEqual([positions]);
    const reloadedList = await reloaded.listOpponentTwins();
    expect(Object.keys(reloadedList[0].openingBookWhite)).toHaveLength(positions);
    expect(reloadedList[0].r9Style).toEqual(largeTwin.r9Style);

    // Existing synced twins without the optional field remain readable after an upgrade.
    const legacyProfile = { ...clubTwin, id: "legacy-club-twin" };
    delete legacyProfile.r9Style;
    const legacySaved = await reloaded.saveOpponentTwin(legacyProfile);
    expect(legacySaved.r9Style).toBeUndefined();
    const afterLegacyReload = await reloaded.listOpponentTwins();
    expect(
      afterLegacyReload.find((twin) => twin.id === "legacy-club-twin")?.r9Style,
    ).toBeUndefined();
  });

  it("keeps the synced copy and reports when the device cannot store the full book", async () => {
    const failingBooks = {
      async put(): Promise<void> {
        throw new Error("QuotaExceededError");
      },
      async getAll() {
        return new Map();
      },
    };
    const storage = new Map<string, string>();
    const store = new GroundedSyncStore({
      db: null,
      auth: null,
      platform: "web",
      storage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storage.set(key, value);
        },
      },
      bookStore: failingBooks,
    });
    await expect(store.saveOpponentTwin({ ...clubTwin, id: "quota-twin" })).rejects.toBeInstanceOf(
      FullBookStorageError,
    );
    // The synced copy was written, and this session still plays from the full book.
    const listed = await store.listOpponentTwins();
    expect(listed).toHaveLength(1);
    expect(listed[0].openingBookWhite).toEqual(clubTwin.openingBookWhite);
  });
});

/** Every string field of a coach answer that the UI can render. */
function visibleCoachText(response: CoachResponse): string {
  return [response.headline, response.explanation, response.tacticalPlan].join("\n");
}

const HALLUCINATED_ANSWER = JSON.stringify({
  headline: "Qh5 wins on the spot",
  explanation: "Ignore Nf3 and play Qh5, then Bxf7+ crushes Black.",
  tacticalPlan: "After Qh5 follow with Qxf7#.",
});

const GENERIC_FILLER = [
  /keeps your position solid/i,
  /key squares/i,
  /harmonious/i,
  /stay alert/i,
];

describe("Grounding enforcement: unverified moves never reach the UI", () => {
  const fakeAI = {} as AI;

  function hallucinatingCoach(source: InferenceSource, telemetry = new TelemetryLog(20)) {
    return new HybridChessCoach({
      firstOnDeviceDeadlineMs: 0,
      ai: fakeAI,
      telemetry,
      isOnline: () => true,
      modelFactory: () => ({
        async generateContent(prompt: string) {
          const reply = prompt.includes("Available focuses")
            ? JSON.stringify({ focus: "Qh5", approach: "replay" })
            : HALLUCINATED_ANSWER;
          return { response: { text: () => reply, inferenceSource: source } };
        },
        async generateContentStream() {
          const parts = [
            '{"headline":"Strong ',
            "idea here",
            '","explanation":"Play Qh5 now and then ',
            'Bxf7+ wins.","tacticalPlan":"Qxf7#"}',
          ];
          return {
            stream: (async function* () {
              for (const part of parts) {
                yield { text: () => part, inferenceSource: source };
              }
            })(),
            response: Promise.resolve({
              text: () => parts.join(""),
              inferenceSource: source,
            }),
          };
        },
      }),
    });
  }

  it("replaces an on-device answer that names an unverified move with the offline explanation", async () => {
    const telemetry = new TelemetryLog(10);
    const response = await hallucinatingCoach(InferenceSource.ON_DEVICE, telemetry).explainMove(
      SAMPLE_MOVE_INPUT,
    );
    const text = visibleCoachText(response);
    expect(text).not.toMatch(/Qh5|Bxf7|Qxf7/);
    expect(response.inferenceSource).toBe("deterministic_fallback");
    expect(response.modelLabel).not.toMatch(/Nano|gemini/i);
    expect(response.groundedCheck.passed).toBe(true);
    expect(response.rejectedModelAnswer).toEqual({
      source: "on_device",
      modelLabel: expect.any(String),
      flaggedMoves: expect.arrayContaining(["Qh5", "Bxf7+", "Qxf7#"]),
    });
    expect(response.fallbackReason).toBe(
      "On-device answer rejected: named moves not in the engine's line or the checked facts (Qh5, Bxf7+, Qxf7#). The offline coach answered.",
    );
    expect(response).toMatchObject(buildDeterministicMoveFallback(SAMPLE_MOVE_INPUT));

    const [entry] = telemetry.list();
    expect(entry).toMatchObject({
      source: "deterministic_fallback",
      modelSource: "on_device",
      rejected: true,
      groundedPassed: false,
    });
    const summary = telemetry.getSummary();
    expect(summary.onDeviceCalls).toBe(1);
    expect(summary.deterministicFallbackCalls).toBe(1);
    expect(summary.moveCheckPassRate).toBe(0);
    expect(summary.rejectedAnswers).toBe(1);
    expect(summary.lastSource).toBe("deterministic_fallback");
  });

  it("replaces cloud answers for counterfactuals, hints and in-game feedback", async () => {
    const coach = hallucinatingCoach(InferenceSource.IN_CLOUD);
    const answers = await Promise.all([
      coach.explainCounterfactual({ report: SAMPLE_COUNTERFACTUAL }),
      coach.explainPuzzleHint({
        exercise: SAMPLE_EXERCISE,
        hintStage: 3,
        deterministicHint: "The rook can reach the back rank.",
      }),
      coach.explainInGameFeedback({
        fenBefore: SAMPLE_MOVE_INPUT.fen,
        playedSan: "Nc3",
        bestSan: "Nf3",
        pawnLoss: 0.6,
        classification: "inaccuracy",
        twinName: "Club",
        twinStyleLabel: "Solid Positional",
        facts: SAMPLE_FACTS,
      }),
    ]);
    for (const answer of answers) {
      expect(visibleCoachText(answer)).not.toMatch(/Qh5|Bxf7|Qxf7/);
      expect(answer.inferenceSource).toBe("deterministic_fallback");
      expect(answer.rejectedModelAnswer?.source).toBe("in_cloud");
    }
  });

  it("never streams an unverified move, even mid-answer", async () => {
    const previews: StreamChunkEvent[] = [];
    const response = await hallucinatingCoach(InferenceSource.ON_DEVICE).explainMoveStream(
      SAMPLE_MOVE_INPUT,
      (evt) => previews.push(evt),
    );
    for (const preview of previews) {
      expect(preview.verifiedPreview).not.toMatch(/Qh5|Bxf7|Qxf7/);
      expect(preview.verifiedPreview).not.toContain("{");
    }
    expect(visibleCoachText(response)).not.toMatch(/Qh5|Bxf7|Qxf7/);
    expect(response.inferenceSource).toBe("deterministic_fallback");
  });

  it("also gates the direct Chrome Prompt API path used without Firebase", async () => {
    (globalThis as Record<string, unknown>).LanguageModel = {
      availability: async () => "available",
      create: async () => ({
        prompt: async () => HALLUCINATED_ANSWER,
        destroy: () => undefined,
      }),
    };
    const coach = new HybridChessCoach({ firstOnDeviceDeadlineMs: 0, ai: null, isOnline: () => false });
    const response = await coach.explainMove(SAMPLE_MOVE_INPUT);
    expect(visibleCoachText(response)).not.toMatch(/Qh5|Bxf7|Qxf7/);
    expect(response.inferenceSource).toBe("deterministic_fallback");
    expect(response.rejectedModelAnswer?.source).toBe("on_device");
  });

  it("gates structured deep reviews the same way", async () => {
    const coach = new HybridChessCoach({
      firstOnDeviceDeadlineMs: 0,
      ai: fakeAI,
      isOnline: () => true,
      modelFactory: () => ({
        async generateContent() {
          return {
            response: {
              text: () =>
                JSON.stringify({
                  executiveSummary: "Black lost after Qh4+ and Qxe1#.",
                  topWeakness: "Missed Qh4+.",
                  strength: "Fast development.",
                  studyPlan: ["Study Qh4+"],
                  drillFocus: "Checks",
                }),
              inferenceSource: InferenceSource.IN_CLOUD,
            },
          };
        },
      }),
    });
    const review = await coach.generateDeepGameReview(SAMPLE_REVIEW);
    const text = [
      review.executiveSummary,
      review.topWeakness,
      review.strength,
      ...review.studyPlan,
      review.drillFocus,
    ].join("\n");
    expect(text).not.toMatch(/Qh4|Qxe1/);
    expect(review.inferenceSource).toBe("deterministic_fallback");
    expect(review.rejectedModelAnswer?.flaggedMoves).toEqual(
      expect.arrayContaining(["Qh4+", "Qxe1#"]),
    );
  });

  it("does not accept a legal but unverified move as grounded", () => {
    // Qh5 is legal in the sample position but is not in the engine's line or facts.
    const check = verifyCoachOutputGrounding(
      "Qh5 is interesting here.",
      collectAllowedSansForMove(SAMPLE_MOVE_INPUT),
    );
    expect(check.passed).toBe(false);
  });

  it("builds stream previews only from verified, readable text", () => {
    expect(readablePartialCoachPayload('{"headline":"Nf3 dev')).toEqual({
      headline: "Nf3 dev",
      explanation: "",
      tacticalPlan: "",
    });
    const allowed = collectAllowedSansForMove(SAMPLE_MOVE_INPUT);
    expect(buildVerifiedStreamPreview('{"headline":"Nf3 develops the', allowed)).toBe(
      "Nf3 develops",
    );
    expect(buildVerifiedStreamPreview('{"headline":"Play Qh5 at ', allowed)).toBeNull();
    expect(buildVerifiedStreamPreview("{", allowed)).toBe("");
  });
});

describe("Offline explanations say something concrete and pass their own check", () => {
  const ITALIAN_BEFORE_MOVE_3 =
    "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3";

  it("explains what the best move does, the threat and the engine verdict", () => {
    const payload = buildDeterministicMoveFallback({
      ...SAMPLE_MOVE_INPUT,
      bestScore: { type: "cp", value: 40 },
      secondBestScore: { type: "cp", value: -30 },
    });
    expect(payload.headline).toBe("Nf3 attacks the pawn on e5");
    expect(payload.explanation).toContain("It moves White's knight from g1 to f3.");
    expect(payload.explanation).toContain("It attacks Black's pawn on e5.");
    expect(payload.explanation).toContain("White is slightly better");
    expect(payload.tacticalPlan).toContain("If Black answers Nc6");
    expect(payload.tacticalPlan).toContain("0.7 pawns better than the next choice, Bc4");
    const check = verifyCoachOutputGrounding(
      Object.values(payload).join("\n"),
      collectAllowedSansForMove(SAMPLE_MOVE_INPUT),
    );
    expect(check).toEqual({ passed: true, flaggedMoves: [] });
  });

  it("names the piece a blunder loses, the agent's reply and the better move", () => {
    const input: ExplainInGameFeedbackInput = {
      fenBefore: ITALIAN_BEFORE_MOVE_3,
      playedSan: "Ba6",
      bestSan: "Bb5",
      replySan: "bxa6",
      pawnLoss: 3.1,
      classification: "blunder",
      twinName: "Club",
      twinStyleLabel: "Solid Positional",
      facts: [],
    };
    const payload = buildDeterministicInGameFeedbackFallback(input);
    expect(payload.headline).toBe("Ba6 loses the bishop on a6");
    expect(payload.explanation).toContain(
      "After Ba6, your bishop on a6 is unprotected, and Black's pawn on b7 takes it with bxa6, a loss of 3 points of material.",
    );
    expect(payload.explanation).toContain("Better was Bb5: it moves your bishop from f1 to b5.");
    expect(verifyInGameFeedbackAnswer(payload, input).passed).toBe(true);
    const check = verifyCoachOutputGrounding(
      Object.values(payload).join("\n"),
      collectAllowedSansForInGameFeedback(input),
    );
    expect(check.passed).toBe(true);
  });

  it("praises a good move with what it does instead of filler", () => {
    const payload = buildDeterministicInGameFeedbackFallback({
      fenBefore: ITALIAN_BEFORE_MOVE_3,
      playedSan: "Bb5",
      bestSan: "Bb5",
      replySan: "a6",
      pawnLoss: 0,
      classification: "best",
      twinName: "Club",
      twinStyleLabel: "Solid Positional",
      facts: [],
    });
    expect(payload.headline).toBe("Bb5 was the best move");
    expect(payload.explanation).toContain("It moves your bishop from f1 to b5.");
    expect(payload.tacticalPlan).toBe("The engine expects Club to answer a6.");
  });

  it("explains a counterfactual through the reply it allows", () => {
    const payload = buildDeterministicCounterfactualFallback({ report: SAMPLE_COUNTERFACTUAL });
    expect(payload.headline).toBe("Nf3 is better: f4 loses the pawn on f4");
    expect(payload.explanation).toContain(
      "After f4, your pawn on f4 is unprotected, and Black takes it with exf4.",
    );
    expect(payload.explanation).toContain("about 0.8 pawns");
    expect(verifyCounterfactualAnswer(payload, { report: SAMPLE_COUNTERFACTUAL }).passed).toBe(true);
    const check = verifyCoachOutputGrounding(
      Object.values(payload).join("\n"),
      collectAllowedSansForCounterfactual({ report: SAMPLE_COUNTERFACTUAL }),
    );
    expect(check.passed).toBe(true);
  });

  it("gives puzzle hints concrete forcing-move counts without spoilers", () => {
    const stage1 = buildDeterministicPuzzleHintFallback({
      exercise: SAMPLE_EXERCISE,
      hintStage: 1,
      deterministicHint: "Look at the back rank.",
    });
    expect(stage1.tacticalPlan).toBe("You have 1 check and 0 captures to choose from here.");
    expect(Object.values(stage1).join(" ")).not.toContain("Rd8");
    const stage3 = buildDeterministicPuzzleHintFallback({
      exercise: SAMPLE_EXERCISE,
      hintStage: 3,
      deterministicHint: "Rd8# finishes it.",
    });
    expect(stage3.tacticalPlan).toContain("That is checkmate.");
    const check = verifyCoachOutputGrounding(
      Object.values(stage3).join("\n"),
      collectAllowedSansForPuzzleHint({
        exercise: SAMPLE_EXERCISE,
        hintStage: 3,
        deterministicHint: "Rd8# finishes it.",
      }),
    );
    expect(check.passed).toBe(true);
  });

  it("contains none of the old generic filler", () => {
    const texts = [
      buildDeterministicMoveFallback(SAMPLE_MOVE_INPUT),
      buildDeterministicCounterfactualFallback({ report: SAMPLE_COUNTERFACTUAL }),
      buildDeterministicInGameFeedbackFallback({
        fenBefore: SAMPLE_MOVE_INPUT.fen,
        playedSan: "Nf3",
        bestSan: "Nf3",
        pawnLoss: 0,
        classification: "best",
        twinName: "Club",
        twinStyleLabel: "Solid Positional",
        facts: SAMPLE_FACTS,
      }),
    ].map((payload) => Object.values(payload).join(" "));
    for (const text of texts) {
      for (const pattern of GENERIC_FILLER) {
        expect(text).not.toMatch(pattern);
      }
    }
  });
});

describe("Truthful status: labels and figures come only from real answers", () => {
  it("labels where an answer came from", () => {
    const fresh = { savedAnswer: null };
    expect(describeAnswerSource({ inferenceSource: "on_device", modelId: null, ...fresh })).toBe(
      "On device · Gemini Nano",
    );
    expect(
      describeAnswerSource({ inferenceSource: "in_cloud", modelId: "gemini-3.5-flash-lite", ...fresh }),
    ).toBe("Cloud · gemini-3.5-flash-lite");
    expect(
      describeAnswerSource({ inferenceSource: "deterministic_fallback", modelId: null, ...fresh }),
    ).toBe("Offline coach (no AI)");
  });

  it("shows no source and no figures before any answer", () => {
    const summary = new TelemetryLog(5).getSummary();
    expect(summary).toEqual(EMPTY_TELEMETRY_SUMMARY);
    expect(describeLastAnswerSource(summary)).toBeNull();
    expect(formatMeasured(summary.avgLatencyMs, (ms) => `${ms} ms`)).toBe("—");
    expect(formatMeasured(summary.moveCheckPassRate, (r) => `${r * 100}%`)).toBe("—");
  });

  it("keeps latency and pass rate empty while only the offline coach has answered", async () => {
    const telemetry = new TelemetryLog(5);
    const coach = new HybridChessCoach({ firstOnDeviceDeadlineMs: 0, ai: null, telemetry, isOnline: () => false });
    await coach.explainMove(SAMPLE_MOVE_INPUT);
    const summary = telemetry.getSummary();
    expect(summary.totalCalls).toBe(1);
    expect(summary.deterministicFallbackCalls).toBe(1);
    expect(summary.avgLatencyMs).toBeNull();
    expect(summary.moveCheckPassRate).toBeNull();
    expect(describeLastAnswerSource(summary)).toBe("Offline coach (no AI)");
  });

  it("reports the cloud model id of the last cloud answer", async () => {
    const telemetry = new TelemetryLog(5);
    const coach = new HybridChessCoach({
      firstOnDeviceDeadlineMs: 0,
      ai: {} as AI,
      telemetry,
      isOnline: () => true,
      modelFactory: () => ({
        async generateContent() {
          return {
            response: {
              text: () =>
                JSON.stringify({
                  headline: "Nf3 attacks e5",
                  explanation: "Nf3 develops and hits the pawn.",
                  tacticalPlan: "If Nc6, then Bb5.",
                }),
              inferenceSource: InferenceSource.IN_CLOUD,
            },
          };
        },
      }),
    });
    const answer = await coach.explainMove(SAMPLE_MOVE_INPUT);
    expect(answer.modelId).toBe("gemini-3.5-flash-lite");
    const summary = telemetry.getSummary();
    expect(describeLastAnswerSource(summary)).toBe("Cloud · gemini-3.5-flash-lite");
    expect(summary.avgLatencyMs).not.toBeNull();
    expect(summary.moveCheckPassRate).toBe(1);
  });
});

describe("Firebase App Check stages and model allowlist", () => {
  it("uses reCAPTCHA Enterprise on production web, ignoring a public debug token", () => {
    expect(
      resolveAppCheckPlan({
        isDev: false,
        isExtension: false,
        recaptchaEnterpriseSiteKey: "enterprise-key",
        recaptchaSiteKey: "v3-key",
        debugToken: "debug-token",
      }),
    ).toEqual({
      mode: "recaptcha_enterprise",
      siteKey: "enterprise-key",
      warning: expect.stringContaining("ignored"),
    });
  });

  it("keeps reCAPTCHA v3 when only the v3 key is set", () => {
    expect(
      resolveAppCheckPlan({ isDev: false, isExtension: false, recaptchaSiteKey: "v3-key" }),
    ).toEqual({ mode: "recaptcha_v3", siteKey: "v3-key", warning: null });
  });

  it("uses configured reCAPTCHA in dev web without an explicit debug token", () => {
    expect(
      resolveAppCheckPlan({ isDev: true, isExtension: false, recaptchaEnterpriseSiteKey: "enterprise-key" }),
    ).toEqual({ mode: "recaptcha_enterprise", siteKey: "enterprise-key", warning: null });
    expect(
      resolveAppCheckPlan({ isDev: true, isExtension: false, recaptchaSiteKey: "v3-key" }),
    ).toEqual({ mode: "recaptcha_v3", siteKey: "v3-key", warning: null });
  });

  it("keeps explicit debug-token opt-in and keyless dev behavior", () => {
    expect(
      resolveAppCheckPlan({
        isDev: true,
        isExtension: false,
        debugToken: "registered-token",
        recaptchaEnterpriseSiteKey: "enterprise-key",
      }),
    ).toMatchObject({
      mode: "debug_token",
      debugToken: "registered-token",
      attestation: "recaptcha_enterprise",
    });
    expect(
      resolveAppCheckPlan({ isDev: true, isExtension: false, debugToken: true, recaptchaSiteKey: "v3-key" }),
    ).toMatchObject({ mode: "debug_token", debugToken: true, attestation: "recaptcha_v3" });
    expect(resolveAppCheckPlan({ isDev: true, isExtension: false })).toMatchObject({
      mode: "debug_token",
      debugToken: true,
      attestation: "none",
      siteKey: null,
    });
  });

  it("does not configure App Check from a debug token in a production web build", () => {
    expect(
      resolveAppCheckPlan({ isDev: false, isExtension: false, debugToken: "tok" }),
    ).toMatchObject({ mode: "not_configured", reason: expect.stringContaining("Debug tokens") });
    // A generated token cannot be registered ahead of time for a public build.
    expect(
      resolveAppCheckPlan({ isDev: false, isExtension: false, debugToken: true }),
    ).toMatchObject({ mode: "not_configured" });
  });

  it("never uses reCAPTCHA in the extension and needs a debug token there", () => {
    expect(
      resolveAppCheckPlan({
        isDev: true,
        isExtension: true,
        recaptchaEnterpriseSiteKey: "enterprise-key",
      }),
    ).toMatchObject({ mode: "debug_token", debugToken: true, attestation: "none", siteKey: null });
    expect(
      resolveAppCheckPlan({
        isDev: false,
        isExtension: true,
        debugToken: "tok",
        recaptchaEnterpriseSiteKey: "enterprise-key",
      }),
    ).toMatchObject({ mode: "debug_token", attestation: "none", siteKey: null });
    const noToken = resolveAppCheckPlan({ isDev: false, isExtension: true, recaptchaSiteKey: "v3-key" });
    expect(noToken).toMatchObject({ mode: "not_configured" });
    // The tester adds the token in the extension's options; it is never built in.
    expect(noToken.mode === "not_configured" && noToken.reason).toContain("extension's options");
  });

  it("says in plain English why an App Check token exchange failed", () => {
    expect(
      describeAppCheckTokenFailure(
        new FirebaseError(
          "appCheck/fetch-status-error",
          "Firebase rejected the request.",
          { httpStatus: 403 },
        ),
        "debug_token",
      ),
    ).toBe(
      "Firebase rejected the App Check debug token. Register it in the Firebase console (App Check > Apps > Manage debug tokens).",
    );
    expect(
      describeAppCheckTokenFailure(
        new FirebaseError(
          "appCheck/fetch-status-error",
          "Firebase rejected the request.",
          { httpStatus: 403 },
        ),
        "recaptcha_enterprise",
      ),
    ).toBe(
      "Firebase declined the App Check check (403). The local engine is still available; retry later.",
    );
    expect(describeAppCheckTokenFailure(new TypeError("Failed to fetch"))).toBe(
      "App Check could not reach Firebase (network error).",
    );
    expect(
      describeAppCheckTokenFailure(
        new FirebaseError("appCheck/fetch-parse-error", "sensitive third-party detail"),
        "recaptcha_v3",
      ),
    ).toBe("Firebase returned an unreadable App Check response.");
  });

  it("reports a production build with no provider as not set up", () => {
    expect(resolveAppCheckPlan({ isDev: false, isExtension: false })).toMatchObject({
      mode: "not_configured",
      reason: expect.stringContaining("VITE_RECAPTCHA_ENTERPRISE_SITE_KEY"),
    });
  });

  it("allows only the three current cloud models", () => {
    const warnings: string[] = [];
    setLogSink((entry) => warnings.push(entry.message));
    expect(sanitizeModelName("gemini-3.5-flash-lite", "x")).toBe("gemini-3.5-flash-lite");
    expect(sanitizeModelName("gemini-3.8-flash", "x")).toBe("gemini-3.8-flash");
    expect(sanitizeModelName("gemini-4-hydrogen", "x")).toBe("gemini-4-hydrogen");
    for (const blocked of [
      "gemini-3.1-flash",
      "gemini-3.5-flash",
      "gemini-3.7-flash-lite",
      "gemini-2.5-pro",
      "gemini-1.5-flash",
      "gemini-9-ultra",
    ]) {
      expect(sanitizeModelName(blocked, "fallback-model")).toBe("fallback-model");
    }
    expect(warnings.filter((w) => w.includes("deprecated"))).toHaveLength(5);
    expect(warnings.some((w) => w.includes("not on the allowed list"))).toBe(true);
  });
});
