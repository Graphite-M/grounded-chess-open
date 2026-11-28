export type SpeedProfileId = "bullet" | "blitz" | "rapid" | "full";

export interface SpeedProfile {
  id: SpeedProfileId;
  label: string;
  budgetMs: number;
  quickPassMs: number;
  multiPv: number;
}

export const SPEED_PROFILES: Record<SpeedProfileId, SpeedProfile> = {
  bullet: {
    id: "bullet",
    label: "Bullet",
    budgetMs: 800,
    quickPassMs: 300,
    multiPv: 3,
  },
  blitz: {
    id: "blitz",
    label: "Blitz",
    budgetMs: 1200,
    quickPassMs: 420,
    multiPv: 3,
  },
  rapid: {
    id: "rapid",
    label: "Rapid",
    budgetMs: 2000,
    quickPassMs: 650,
    multiPv: 3,
  },
  full: {
    id: "full",
    label: "Full",
    budgetMs: 4000,
    quickPassMs: 1100,
    multiPv: 3,
  },
};

/**
 * Engine evaluation score, ALWAYS normalized to White's perspective.
 * Positive cp/mate favors White; negative cp/mate favors Black.
 */
export interface EngineScore {
  type: "cp" | "mate";
  value: number;
}

export interface CandidateLine {
  multipv: number;
  uci: string;
  san: string;
  from: string;
  to: string;
  promotion?: string;
  pvUci: string[];
  pvSan: string[];
  score: EngineScore;
  depth: number;
  nodes?: number;
}

export interface AnalysisResult {
  fen: string;
  positionHash: string;
  bestMove: CandidateLine;
  candidates: CandidateLine[];
  depth: number;
  elapsedMs: number;
  stable: boolean;
  passes: number;
}

export type GroundedFactCategory =
  | "move"
  | "eval"
  | "tactic"
  | "plan"
  | "counterfactual"
  | "endgame";

export interface GroundedFact {
  id: string;
  category: GroundedFactCategory;
  statement: string;
  verifiedBy: "chess.js" | "stockfish-19";
}

export interface TriptychStep {
  role: "your_move" | "opponent_reply" | "continuation";
  label: string;
  uci: string;
  san: string;
  from: string;
  to: string;
  fenAfter: string;
  conditional: boolean;
}

export interface CounterfactualReport {
  fen: string;
  referenceMove: CandidateLine;
  alternativeMove: CandidateLine;
  cpLoss: number;
  opponentReplies: CandidateLine[];
  facts: GroundedFact[];
}

export type MoveClassification =
  | "best"
  | "good"
  | "inaccuracy"
  | "mistake"
  | "blunder";

export interface ReviewedPly {
  ply: number;
  moveNumber: number;
  color: "w" | "b";
  san: string;
  uci: string;
  fenBefore: string;
  fenAfter: string;
  bestSan: string;
  bestUci: string;
  evalBefore: EngineScore;
  evalAfter: EngineScore;
  cpLoss: number;
  classification: MoveClassification;
  pvSan: string[];
  facts: GroundedFact[];
  /** The engine's best answer to the move played, when the review computed it. */
  replySan?: string;
}

export interface GameReviewReport {
  id: string;
  title: string;
  pgn: string;
  totalPlies: number;
  accuracyWhite: number;
  accuracyBlack: number;
  counts: Record<MoveClassification, number>;
  plies: ReviewedPly[];
  criticalMoments: ReviewedPly[];
}

export interface TrainingExercise {
  id: string;
  fen: string;
  sideToMove: "w" | "b";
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
}

export interface BoardSnapshotMetadata {
  gameId: string | null;
  result: string | null;
  url: string;
}

export interface BoardSnapshot {
  ok: true;
  placement: string;
  moves: string[];
  historyComplete: boolean;
  selectedPly: number | null;
  fen: string | null;
  startFen: string | null;
  orientation: "w" | "b";
  boardId: string;
  metadata: BoardSnapshotMetadata;
}

export interface BoardCaptureError {
  ok: false;
  error: string;
}

export type BoardCaptureResult = BoardSnapshot | BoardCaptureError;

export interface AutomaticOutcome {
  result: "1-0" | "0-1" | "1/2-1/2";
  reason:
    | "checkmate"
    | "stalemate"
    | "insufficient-material"
    | "seventy-five-moves"
    | "fivefold-repetition";
  label: string;
  scope: "current-position" | "known-history";
}

export interface DescribedMove {
  san: string;
  uci: string;
  from: string;
  to: string;
  color: "w" | "b";
  piece: string;
  promotion: string | null;
  after: string;
}

export interface PieceOnSquare {
  /** Lowercase piece letter: p, n, b, r, q or k. */
  piece: "p" | "n" | "b" | "r" | "q" | "k";
  /** Plain English name, lowercase: pawn, knight, bishop, rook, queen, king. */
  name: string;
  square: string;
  /** Usual material value in points (pawn 1, knight 3, bishop 3, rook 5, queen 9). */
  value: number;
}

/**
 * What one move does, computed by chess.js on the real board. Every field is a
 * checked fact, so explanations built from it cannot invent anything.
 */
export interface MoveConsequences {
  san: string;
  uci: string;
  color: "w" | "b";
  piece: PieceOnSquare["piece"];
  pieceName: string;
  from: string;
  to: string;
  captured: PieceOnSquare | null;
  /** The other side has a legal immediate recapture on the capturing piece’s landing square. */
  capturedWasDefended: boolean;
  /** Name of the new piece when the move promotes a pawn. */
  promotion: string | null;
  castle: "kingside" | "queenside" | null;
  enPassant: boolean;
  givesCheck: boolean;
  givesMate: boolean;
  givesStalemate: boolean;
  /** Mover's immediate material change in points (captures and promotion). */
  materialDelta: number;
  /** Enemy pieces the moved piece now attacks that are worth more than it or undefended. */
  attackedTargets: PieceOnSquare[];
  /** Mover's own pieces (not the king) left attacked and either undefended or attacked by a cheaper piece. */
  hangingAfter: PieceOnSquare[];
  /** Mover's pieces that were hanging before the move and are safe after it (not the moved piece). */
  protectedPieces: PieceOnSquare[];
  /** The moved piece was hanging on its old square and is safe on the new one. */
  escapedAttack: boolean;
  /** Position after the move. */
  fenAfter: string;
}

export interface ForcingMoveCount {
  checks: number;
  captures: number;
}

export interface HallucinationCheckResult {
  grounded: boolean;
  hallucinatedMoves: string[];
}

export interface ProgressiveHint {
  stage: 1 | 2 | 3;
  text: string;
  piece?: string;
  fromSquare?: string;
  moveSan?: string;
  moveUci?: string;
}

/**
 * Who the user is playing on a Chess.com page:
 * - `computer`: a game against the computer or a Chess.com coach bot
 * - `analysis`: the free analysis board
 * - `game_analysis`: the analysis view of a specific live or daily game
 * - `human_game`: a live or daily game against a person
 */
export type ChessComPageKind =
  | "computer"
  | "analysis"
  | "game_analysis"
  | "human_game"
  | "unsupported";

/**
 * - `full_help`: engine, arrows and coach are allowed
 * - `paused`: a game against a person is in progress; nothing is computed
 * - `review_offer`: that game has ended; review is offered but not started
 * - `review`: the user asked to review the finished game
 * - `unsupported`: not a page the extension helps on
 */
export type LiveAssistMode =
  | "full_help"
  | "paused"
  | "review_offer"
  | "review"
  | "unsupported";

export interface LiveAssistContext {
  /** Positive game-over evidence read from the page (never assumed). */
  gameOver: boolean;
  /** The user clicked "Review game" after the game ended. */
  reviewRequested?: boolean;
}

export interface LiveAssistPolicy {
  /** The engine and the coach may run at all. */
  allowed: boolean;
  mode: LiveAssistMode;
  kind: ChessComPageKind;
  /** Analyse only when it is the user's turn (games against the computer). */
  turnGated: boolean;
  /** Save the user's mistakes from moves they play (games against the computer). */
  trackLiveMistakes: boolean;
  message: string | null;
}

export interface ChessComGameOverEvidence {
  over: boolean;
  result: "1-0" | "0-1" | "1/2-1/2" | null;
  source: "game-over-dialog" | "move-list" | null;
}

export interface SampleGame {
  id: string;
  title: string;
  pgn: string;
  description: string;
}
