import {
  AIError,
  AIErrorCode,
  InferenceSource,
  type AI,
  type HybridParams,
} from "firebase/ai";
import { PRESET_AGENTS, type OpponentTwinProfile } from "@grounded-chess/chess-core";
import {
  DEFAULT_RUNTIME_POLICY,
  HybridChessCoach,
  TelemetryLog,
  type CounterfactualReport,
  type ExplainInGameFeedbackInput,
  type ExplainMoveInput,
  type GameReviewReport,
  type GroundedFact,
  type HybridChessCoachOptions,
  type RuntimePolicy,
  type TrainingExercise,
} from "../src/index.js";

/** The policy with the deep model Remote Config selects in production. */
export const DEEP_MODEL_POLICY: RuntimePolicy = {
  ...DEFAULT_RUNTIME_POLICY,
  cloudDeepReviewModel: "gemini-4-hydrogen",
};

/** Inputs and synthetic model answers shared by the coach tests. */

export const SAMPLE_FACTS: GroundedFact[] = [
  {
    id: "knight_develop",
    category: "plan",
    statement: "Nf3 develops the kingside knight and attacks the e5 pawn.",
    verifiedBy: "chess.js",
  },
  {
    id: "pv_gap",
    category: "eval",
    statement: "Nf3 leads the second-best move Bc4 by +0.35.",
    verifiedBy: "stockfish-19",
  },
];

export const SAMPLE_MOVE_INPUT: ExplainMoveInput = {
  fen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
  sideToMove: "w",
  bestMoveSan: "Nf3",
  bestMoveUci: "g1f3",
  evalDisplay: "+0.40",
  pvSan: ["Nf3", "Nc6", "Bb5"],
  facts: SAMPLE_FACTS,
  secondBestSan: "Bc4",
};

export const SAMPLE_COUNTERFACTUAL: CounterfactualReport = {
  fen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
  referenceMove: {
    uci: "g1f3",
    san: "Nf3",
    from: "g1",
    to: "f3",
    score: { type: "cp", value: 40 },
    depth: 16,
    pvUci: ["g1f3", "b8c6", "f1b5"],
    pvSan: ["Nf3", "Nc6", "Bb5"],
    multipv: 1,
  },
  alternativeMove: {
    uci: "f2f4",
    san: "f4",
    from: "f2",
    to: "f4",
    score: { type: "cp", value: -35 },
    depth: 16,
    pvUci: ["f2f4", "e5f4", "g1f3"],
    pvSan: ["f4", "exf4", "Nf3"],
    multipv: 2,
  },
  cpLoss: 75,
  opponentReplies: [
    {
      multipv: 1,
      uci: "e5f4",
      san: "exf4",
      from: "e5",
      to: "f4",
      depth: 14,
      score: { type: "cp", value: -35 },
      pvUci: ["e5f4", "g1f3", "d7d5"],
      pvSan: ["exf4", "Nf3", "d5"],
    },
  ],
  facts: [
    {
      id: "king_diagonal",
      category: "counterfactual",
      statement: "f4 opens the e1-h4 diagonal around White's king.",
      verifiedBy: "chess.js",
    },
  ],
};

export const SAMPLE_EXERCISE: TrainingExercise = {
  id: "starter-1",
  fen: "6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1",
  sideToMove: "w",
  solutionUci: "d1d8",
  solutionSan: "Rd8#",
  altSolutionsUci: [],
  theme: "Back-Rank Mate",
  source: "starter",
  dueAt: 1_700_000_000_000,
  intervalIndex: 0,
  attempts: 0,
  solved: 0,
};

export const fakeAI = {} as AI;

export const clubTwin: OpponentTwinProfile = PRESET_AGENTS.find((a) => a.id === "preset-club")!;

/** Synthetic imported-twin fixture used to exercise measured-rating checks. */
export const ratedClubTwin: OpponentTwinProfile = {
  ...clubTwin,
  id: "synthetic-lichess-club-1650",
  source: "lichess",
  style: { ...clubTwin.style, targetElo: 1650, ratingSource: "player_games" },
};

/** Synthetic scouting reply for tests; it is not a recorded model response or player data. */
export const SAMPLE_SCOUTING_ANSWER = JSON.stringify({
  headline: "Sample 1650-level opponent report",
  styleSummary:
    "The example player has a solid positional style and an average game length of 36.0 moves across 4 games in this synthetic sample. The sample games show kingside castling in 75% of games, queenside castling in 12%, and no castling in 13%.",
  keyOpenings:
    "Sample openings include the C84 Ruy Lopez: Closed with 1 game, the D37 Queen's Gambit Declined with 1 game, the B90 Sicilian Defense: Najdorf with 1 game, and the B12 Caro-Kann Defense with 1 game.",
  weaknessToTarget:
    "Their tactical sharpness of 58 out of 100 suggests steady play that can be challenged with patient pressure.",
  gamePlan: [
    "Prepare for the sample 1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 Ruy Lopez line.",
    "Review the sample Caro-Kann Defense line and its recorded score.",
    "Expect an average sample game length near 36 moves with frequent kingside castling.",
  ],
});

/** A synthetic scouting answer for tests; it avoids claiming measured strength or player statistics. */
export const AGENT_CLUB_ANSWER = JSON.stringify({
  headline: "Club R9 practice agent",
  styleSummary:
    "This built-in R9 opponent uses the Club level. The level is an app setting, not a player rating or measured playing-strength estimate.",
  keyOpenings:
    "It plays the Ruy Lopez and the Queen's Gambit Declined as White, and the Sicilian Najdorf and the Caro-Kann as Black.",
  weaknessToTarget: "No measured player weakness is available for this built-in agent.",
  gamePlan: [
    "Prepare for 1. e4 e5 2. Nf3 Nc6 3. Bb5 a6.",
    "Study the listed set openings before play.",
    "Outside those lines, R9 selects moves with local search.",
  ],
});

export const GOOD_REVIEW_ANSWER = JSON.stringify({
  executiveSummary: "Black's Bg4 let White win time with dxe5.",
  topWeakness: "Bg4 instead of Nd7.",
  strength: "White developed quickly.",
  studyPlan: ["Compare Nd7 and Bg4", "Replay dxe5 Bxf3 Qxf3"],
  drillFocus: "Development before pins",
});

export const REVIEW: GameReviewReport = {
  id: "opera-1858",
  title: "Morphy vs Duke Karl",
  pgn: "1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5",
  totalPlies: 18,
  accuracyWhite: 96.4,
  accuracyBlack: 62.1,
  counts: { best: 10, good: 4, inaccuracy: 1, mistake: 1, blunder: 2 },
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
  criticalMoments: [],
};

export const WEAK_MOVE: ExplainInGameFeedbackInput = {
  fenBefore: "rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2",
  playedSan: "g4",
  bestSan: "Nc3",
  pawnLoss: 99,
  classification: "blunder",
  twinName: "Club",
  twinStyleLabel: "Solid Positional",
  facts: [],
  replySan: "Qh4#",
};

/**
 * The owner's live test on 25 Nov: White played Bh6 and the white rook on h1
 * was left to Black's bishop on g2 (…Bxh1). Gemini Nano said the move "gave
 * Black some good space" and never mentioned the rook.
 */
export const HANGING_ROOK: ExplainInGameFeedbackInput = {
  fenBefore: "rn1qk2r/ppp2ppp/3b1n2/3p4/3P4/2N1B3/PPPQPPbP/R3KB1R w KQkq - 0 7",
  playedSan: "Bh6",
  bestSan: "Rg1",
  replySan: "Bxh1",
  pawnLoss: 6.6,
  classification: "blunder",
  twinName: "Club",
  twinStyleLabel: "Solid Positional",
  facts: [],
  scoreBefore: { type: "cp", value: -40 },
  scoreAfter: { type: "cp", value: -700 },
};

/** The answer Gemini Nano gave in that test, word for word. */
export const NANO_ANSWER_25_NOV = {
  headline: "Rg1 keeps things more solid",
  explanation:
    "Almost! Let's try to keep our pieces safe. Okay, that bishop move (Bh6) gave Black some good space! Instead, moving the Rook to g1 (Rg1) seems like a better idea. It helps protect your pawns and keeps things more solid. The Rook can help attack later, and you'll keep more of your pawns for doing good stuff!",
  tacticalPlan: "Take the move back and try Rg1.",
};

export const GROUNDED_ROOK_ANSWER = {
  headline: "Bh6 loses the rook on h1",
  explanation:
    "After Bh6 your rook on h1 has no defender, so Black's bishop on g2 takes it with Bxh1. Rg1 moves the rook out of the attack and hits that bishop.",
  tacticalPlan: "Take the move back and try Rg1.",
};

export const GROUNDED_ROOK_SELECTION = JSON.stringify({
  focus: "key_reason",
  approach: "trace",
});

export const GOOD_LIVE_TEACHING_SELECTION = JSON.stringify({
  focus: "engine_choice",
  approach: "replay",
});

export const GOOD_COACH_ANSWER = JSON.stringify({
  headline: "g4 lets Qh4# end the game",
  explanation: "After g4 the queen comes to h4 with mate. Nc3 kept the king safe.",
  tacticalPlan: "Take the move back and play Nc3.",
});

export function fetchError(status: number, serverMessage: string, retryDelay?: string): AIError {
  return new AIError(
    AIErrorCode.FETCH_ERROR,
    `Error fetching from https://firebasevertexai.googleapis.com/v1beta/models/x:generateContent: [${status} ] ${serverMessage}`,
    {
      status,
      statusText: "",
      errorDetails: retryDelay
        ? [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay }]
        : [],
    },
  );
}

export type Step =
  | { reply: string; source?: InferenceSource; finishReason?: string }
  | { error: unknown };

/** A model factory that answers each call with the next scripted step. */
export function scriptedCoach(
  steps: Step[],
  telemetry = new TelemetryLog(20),
  overrides: Partial<HybridChessCoachOptions> = {},
) {
  const calls: HybridParams[] = [];
  const waits: number[] = [];
  const coach = new HybridChessCoach({
    firstOnDeviceDeadlineMs: 0,
    ai: fakeAI,
    policy: DEEP_MODEL_POLICY,
    telemetry,
    isOnline: () => true,
    onDeviceApiAvailable: () => true,
    wait: async (ms) => {
      waits.push(ms);
    },
    // Mid-range jitter: each backoff wait is exactly its base (1.5 s, then 4 s).
    random: () => 0.5,
    modelFactory: (ai, params) => {
      calls.push(params);
      const step = steps[calls.length - 1];
      return {
        async generateContent() {
          if (!step) throw new Error("No scripted step left");
          if ("error" in step) throw step.error;
          return {
            response: {
              text: () => step.reply,
              inferenceSource: step.source ?? InferenceSource.IN_CLOUD,
              candidates: [{ finishReason: step.finishReason ?? "STOP" }],
            },
          };
        },
      };
    },
    ...overrides,
  });
  return { coach, calls, waits, telemetry };
}
