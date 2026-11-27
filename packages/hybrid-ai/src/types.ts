import type {
  AnalysisResult,
  CandidateLine,
  CounterfactualReport,
  EngineScore,
  GameReviewReport,
  GroundedFact,
  GroundedFactCategory,
  MoveClassification,
  OpeningBookEdge,
  OpponentImportState,
  OpponentOpeningSummary,
  OpponentSourcePlatform,
  OpponentStyleVector,
  OpponentTwinProfile,
  PlayVsAgentState,
  ProgressiveHint,
  ReviewedPly,
  TrainingExercise,
  TriptychStep,
  TwinMoveDecision,
} from "@grounded-chess/chess-core";

export type {
  AnalysisResult,
  CandidateLine,
  CounterfactualReport,
  EngineScore,
  GameReviewReport,
  GroundedFact,
  GroundedFactCategory,
  MoveClassification,
  OpeningBookEdge,
  OpponentImportState,
  OpponentOpeningSummary,
  OpponentSourcePlatform,
  OpponentStyleVector,
  OpponentTwinProfile,
  PlayVsAgentState,
  ProgressiveHint,
  ReviewedPly,
  TrainingExercise,
  TriptychStep,
  TwinMoveDecision,
};

export type Side = "w" | "b";

export type PlatformKind = "web" | "extension" | "android";

export type HybridInferenceMode =
  | "prefer_on_device"
  | "only_on_device"
  | "prefer_in_cloud"
  | "only_in_cloud";

export type CoachModeOverride = "auto" | HybridInferenceMode;

export type CoachInferenceSource =
  | "on_device"
  | "in_cloud"
  | "deterministic_fallback";

/**
 * Why no cloud model may be asked right now. While one applies, the coach
 * makes no network AI call: only Gemini Nano on this device (when it is
 * already downloaded) or the offline coach answers.
 * - `offline`: the browser reports no network
 * - `simulated_offline`: the user switched on Simulate offline
 */
export type CloudBlock = "offline" | "simulated_offline";

/**
 * - `debug_token`: App Check debug token (DEV stage, the extension, or an explicit token)
 * - `recaptcha_enterprise` / `recaptcha_v3`: production web attestation
 * - `not_configured`: Firebase is set up but no App Check provider is available
 * - `failed`: App Check threw while starting
 * - `disabled`: Firebase itself is not configured (demo mode)
 */
export type AppCheckMode =
  | "debug_token"
  | "recaptcha_enterprise"
  | "recaptcha_v3"
  | "not_configured"
  | "failed"
  | "disabled";

/**
 * The first App Check token exchange, as far as the client can know. Whether
 * the server enforces App Check is not visible here: an accepted token only
 * means Firebase issued one.
 */
export type AppCheckTokenCheck =
  | { state: "none" }
  | { state: "accepted" }
  | { state: "rejected"; reason: string };

export type ChromeNanoAvailability =
  | "available"
  | "downloadable"
  | "downloading"
  | "unavailable"
  | "unsupported";

export interface FirebaseClientConfig {
  apiKey: string;
  authDomain?: string;
  projectId: string;
  storageBucket?: string;
  messagingSenderId?: string;
  appId: string;
  /** reCAPTCHA Enterprise site key (preferred for production web). */
  recaptchaEnterpriseSiteKey?: string;
  /** reCAPTCHA v3 site key (used when no Enterprise key is set). */
  recaptchaSiteKey?: string;
  appCheckDebugToken?: string | boolean;
}

export interface RuntimePolicy {
  hybridInferenceMode: HybridInferenceMode;
  cloudFallbackModel: string;
  cloudDeepReviewModel: string;
  deepReviewMinMoves: number;
  stockfishQuickMs: number;
  stockfishDeepMs: number;
  source: "remote_config" | "defaults";
}

export interface DeviceModelStatus {
  availability: ChromeNanoAvailability;
  supported: boolean;
  ready: boolean;
  canDownload: boolean;
  detail: string;
  chromeFlagsHint: string;
}

export interface GroundedCheckResult {
  passed: boolean;
  /** The shown lesson was rendered from trusted facts selected by the model. */
  checkedFromFactSelection?: boolean;
  /** Moves (or numbers) the answer named that are not in what the feature checks against. */
  flaggedMoves: string[];
  /** Key facts the answer had to state and left out, e.g. "your rook on h1 is lost to Bxh1". */
  missingFacts?: string[];
  /** Statements that contradict the checked facts, e.g. "knight on g2". */
  contradictions?: string[];
  /**
   * The check also covered the answer's figures (counts per side, accuracies,
   * pawn losses, percentages, engine units), not only its moves.
   */
  checkedFigures?: boolean;
}

/**
 * A model answer that failed the move check and was therefore not shown.
 * The deterministic explanation was shown instead.
 */
export interface RejectedModelAnswer {
  source: "on_device" | "in_cloud";
  modelLabel: string;
  flaggedMoves: string[];
  missingFacts?: string[];
  contradictions?: string[];
}

/**
 * Where a saved answer was read from: this account's own earlier answers
 * (`user`) or the shared, read-only demo answers (`public`).
 */
export type SavedAnswerLayer = "user" | "public";

/**
 * A verified model answer saved earlier for the same request and shown again
 * because no model answered now. It is never presented as a fresh answer.
 */
export interface SavedAnswerInfo {
  /** When the model produced the answer (milliseconds since the epoch). */
  savedAt: number;
  /** The cloud model id that produced it, or "gemini-nano" for Gemini Nano on a device. */
  modelId: string;
  layer: SavedAnswerLayer;
}

/** Where a shown answer came from and how it was checked. */
export interface AnswerProvenance {
  inferenceSource: CoachInferenceSource;
  /** Cloud model id when the cloud answered; null on device and for the offline coach. */
  modelId: string | null;
  modelLabel: string;
  /**
   * Set when no model answered now and a saved answer for the same request is
   * shown instead (`inferenceSource` and `modelId` then describe the model that
   * produced it then); null for a fresh model answer and for the offline coach.
   */
  savedAnswer: SavedAnswerInfo | null;
  requestedMode: string;
  latencyMs: number;
  offlineCapable: boolean;
  remoteConfigPolicy: string;
  groundedCheck: GroundedCheckResult;
  /** Present when a model answered but its text failed the move check. */
  rejectedModelAnswer?: RejectedModelAnswer;
  tokenCount?: number;
  /**
   * Plain-English account of every attempt that did not produce the shown
   * answer (a busy model, a cut-off answer, a rejected move), or undefined when
   * the first choice answered.
   */
  fallbackReason?: string;
}

export interface CoachResponse extends AnswerProvenance {
  headline: string;
  explanation: string;
  tacticalPlan: string;
  /** What Gemini selected for Live Coach, compared with the checked local default. */
  liveTeachingDecision?: import("./live-teaching.js").LiveTeachingDecisionEvidence;
}

export interface ExplainMoveInput {
  fen: string;
  sideToMove?: Side;
  bestMoveSan: string;
  bestMoveUci?: string;
  evalDisplay: string;
  /** Engine score of the best move (White's perspective). */
  bestScore?: EngineScore;
  pvSan: string[];
  facts: GroundedFact[];
  secondBestSan?: string;
  /** Engine score of the second-best move (White's perspective). */
  secondBestScore?: EngineScore;
  signal?: AbortSignal;
}

export interface ExplainCounterfactualInput {
  report: CounterfactualReport;
  signal?: AbortSignal;
}

export interface ExplainPuzzleHintInput {
  exercise: TrainingExercise;
  hintStage: 1 | 2 | 3;
  deterministicHint: string;
  facts?: GroundedFact[];
  signal?: AbortSignal;
}

export interface ExplainInGameFeedbackInput {
  fenBefore: string;
  playedSan: string;
  bestSan: string;
  pawnLoss: number;
  classification: MoveClassification;
  twinName: string;
  twinStyleLabel: string;
  /** Facts about the engine's best move in `fenBefore`. */
  facts: GroundedFact[];
  /** The engine's best reply to the move actually played, when known. */
  replySan?: string;
  /** Engine score of the best move before the played move (White's point of view). */
  scoreBefore?: EngineScore;
  /** Engine score after the played move (White's point of view). */
  scoreAfter?: EngineScore;
  /** The engine's line from the position before the move (starts with `bestSan`); for checking piece claims only. */
  bestLineSan?: string[];
  /** The engine's line after the move played (starts with `replySan`); for checking piece claims only. */
  replyLineSan?: string[];
  signal?: AbortSignal;
}

export interface OpponentScoutingReport extends AnswerProvenance {
  headline: string;
  styleSummary: string;
  keyOpenings: string;
  weaknessToTarget: string;
  gamePlan: string[];
}

export interface DeepGameReviewReport extends AnswerProvenance {
  executiveSummary: string;
  topWeakness: string;
  strength: string;
  studyPlan: string[];
  drillFocus: string;
}

export type TelemetryTask =
  | "explain_move"
  | "explain_move_stream"
  | "counterfactual"
  | "puzzle_hint"
  | "deep_review"
  | "scouting_report"
  | "in_game_feedback";

export interface TelemetryEntry {
  id: string;
  timestamp: number;
  task: TelemetryTask;
  /** Source of the answer that was shown. */
  source: CoachInferenceSource;
  /** Model that actually produced text, or null when no model answered. */
  modelSource: "on_device" | "in_cloud" | null;
  /** The model's text failed the move check and the offline coach was shown. */
  rejected: boolean;
  /** Cloud model id when the cloud model ran (or produced the saved answer shown), otherwise null. */
  modelId: string | null;
  modelLabel: string;
  /** The answer shown was a saved one; `modelSource` is then null unless a fresh reply was rejected. */
  savedAnswer: SavedAnswerInfo | null;
  requestedMode: string;
  latencyMs: number;
  online: boolean;
  /** Move check result of the model's text (or of the offline text when no model answered). */
  groundedPassed: boolean;
  /**
   * Gemini Nano answered first and its answer was rejected, so the cloud was
   * asked after it; `modelSource` and `rejected` describe the cloud's reply.
   */
  onDeviceRejectedFirst?: boolean;
  fallbackReason?: string;
}

/**
 * Figures are null until a real model answer exists, so the UI shows "—"
 * instead of a number no run produced.
 */
export interface TelemetrySummary {
  totalCalls: number;
  /** Answers produced by Gemini Nano on this device (including rejected ones). */
  onDeviceCalls: number;
  /** Answers produced by a cloud model (including rejected ones). */
  inCloudCalls: number;
  /** Answers shown from the offline coach (no AI). */
  deterministicFallbackCalls: number;
  /** Model answers whose text failed the move check and were not shown. */
  rejectedAnswers: number;
  /** Mean latency of model answers in ms; null until a model has answered. */
  avgLatencyMs: number | null;
  /** Share of model answers that passed the move check; null until a model has answered. */
  moveCheckPassRate: number | null;
  /** Source of the last answer shown; null before the first answer. */
  lastSource: CoachInferenceSource | null;
  /** Cloud model id of the last answer shown, when it came from the cloud. */
  lastModelId: string | null;
  lastModelLabel: string | null;
  /** Set when the last answer shown was a saved one. */
  lastSavedAnswer: SavedAnswerInfo | null;
}

export interface SyncedGameDoc {
  id: string;
  title: string;
  pgn: string;
  accuracyWhite: number;
  accuracyBlack: number;
  criticalCount: number;
  deepReviewSummary?: string;
  updatedAt: number;
  platform: PlatformKind;
}

export interface SyncedExerciseDoc {
  id: string;
  fen: string;
  sideToMove: Side;
  solutionUci: string;
  solutionSan: string;
  altSolutionsUci: string[];
  theme: string;
  source: "starter" | "game_mistake";
  gameTitle?: string;
  evalGainCp?: number;
  dueAt: number;
  intervalIndex: number;
  attempts: number;
  solved: number;
  lastResult?: "correct" | "wrong";
  updatedAt: number;
}

export interface SyncedTelemetryDoc {
  totalOnDeviceCalls: number;
  totalCloudCalls: number;
  lastPlatform: PlatformKind;
  updatedAt: number;
}

export type SyncedOpponentTwinDoc = OpponentTwinProfile & {
  updatedAt: number;
  platform?: PlatformKind;
};

export interface AuthUserSummary {
  uid: string;
  isAnonymous: boolean;
  displayName: string | null;
  email: string | null;
  photoURL: string | null;
}
