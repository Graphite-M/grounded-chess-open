import { Chess, DEFAULT_POSITION, type Move, type PieceSymbol } from "chess.js";
import { repetitionKey, uciOf, validateBoard } from "./position.js";
import type {
  AnalysisResult,
  CandidateLine,
  EngineScore,
  MoveClassification,
} from "./types.js";
import type { AnalyzeOptions, AnalysisQueue } from "./uci-engine.js";
import {
  BLUNDER_WIN_PERCENT_LOSS,
  interpolateStrengthModel,
  moveLossesWinPercent,
  strengthModelProbabilities,
  type StrengthBandFit,
  type StrengthModelParams,
} from "./strength-model.js";
import strengthFit from "./strength-fit.json" with { type: "json" };
import { fitR9StyleForGames } from "./r9-style.js";

export type OpponentSourcePlatform = "lichess" | "chesscom" | "pgn" | "preset";

export interface OpeningBookEdge {
  uci: string;
  san: string;
  count: number;
  wins: number;
  draws: number;
  losses: number;
}

export interface OpponentCastlingBias {
  kingsideRate: number;
  queensideRate: number;
  uncastledRate: number;
}

/**
 * Where `targetElo` comes from:
 * - "player_games": average rating in the player's imported games (measured);
 * - "player_profile": the player's current site rating, when games carry none (measured);
 * - "strength_setting": an engine setting on the same scale, used to pick a strength band.
 *   It is not a rating and is never shown as one.
 * Twins saved before this field existed are treated as measured unless they are presets.
 */
export type TwinRatingSource = "player_games" | "player_profile" | "strength_setting";

export interface OpponentStyleVector {
  /** Picks the strength band; a measured rating only when `ratingSource` says so. */
  targetElo: number;
  ratingSource?: TwinRatingSource;
  aggression: number;
  tradeTendency: number;
  tacticalSharpness: number;
  castlingBias: OpponentCastlingBias;
  averageGameLength: number;
  styleLabel: string;
}

export interface OpponentOpeningSummary {
  name: string;
  color: "w" | "b";
  games: number;
  winRate: number;
  moves: string;
}

export interface OpponentTwinProfile {
  id: string;
  name: string;
  handle?: string;
  source: OpponentSourcePlatform;
  gameCount: number;
  createdAt: number;
  style: OpponentStyleVector;
  topOpenings: OpponentOpeningSummary[];
  openingBookWhite: Record<string, OpeningBookEdge[]>;
  openingBookBlack: Record<string, OpeningBookEdge[]>;
  /** On-device middlegame fit. Older imports store the network vector alone. */
  movePolicy?: { vector: number[]; examples: number } & (
    | { version: 1 }
    | { version: 2; traits: { coefficients: string; examples: number } }
  );
  /** Aggregate R9 endgame style, when imported games contain eligible positions. */
  r9Style?: { weights: number[]; moves: number };
  scoutingSummary?: string;
}

export interface TwinMoveProbability {
  uci: string;
  san: string;
  probability: number;
}

export interface TwinMoveDecision {
  uci: string;
  san: string;
  from: string;
  to: string;
  promotion?: string;
  source: "opening_book" | "style_multipv" | "r9";
  r9Difficulty?: "beginner" | "casual" | "club" | "strong";
  r9Profile?: "A" | "B" | "General" | "Personal";
  policyCandidates?: number;
  styleExamples?: number;
  r9Proof?: {
    winningSide: "w" | "b";
    /** Exact distance from the search root in half-moves, as returned by R9. */
    plies: number | null;
    terminal?: "mate" | "stalemate" | "fifty" | null;
  };
  bookCount?: number;
  bookTotal?: number;
  rationale: string;
  evalBefore?: EngineScore;
  candidatesConsidered?: number;
  /**
   * The twin's own move distribution in this position, highest first. Sampling and
   * prediction draw from this exact list; moves not listed have probability 0.
   */
  probabilities: TwinMoveProbability[];
}

export type OpponentImportErrorCode =
  | "not_found"
  | "rate_limited"
  | "cors_or_cloudflare"
  | "no_standard_games"
  | "invalid_pgn"
  | "aborted"
  | "network";

export type OpponentImportState =
  | { status: "idle" }
  | {
      status: "selecting_games";
      platform: "lichess" | "chesscom";
      username: string;
      requestId: number;
      games: OpponentGameChoice[];
      warnings: string[];
    }
  | {
      status: "fetching_profile";
      platform: "lichess" | "chesscom";
      username: string;
      requestId: number;
    }
  | {
      status: "fetching_games";
      platform: "lichess" | "chesscom";
      username: string;
      requestId: number;
      fetchedCount: number;
      targetCount: number;
      /** Chess.com: the monthly archive being read (1 = newest). */
      archiveIndex?: number;
      /** Chess.com: monthly archives that may be read. */
      archiveCount?: number;
    }
  | {
      status: "waiting_for_rate_limit";
      platform: "lichess" | "chesscom";
      username: string;
      requestId: number;
      secondsLeft: number;
      targetCount: number;
    }
  | {
      status: "synthesizing_twin";
      source: OpponentSourcePlatform;
      label: string;
      requestId: number;
      gameCount: number;
    }
  | {
      status: "ready";
      twin: OpponentTwinProfile;
      warnings: string[];
    }
  | {
      status: "error";
      source: OpponentSourcePlatform;
      code: OpponentImportErrorCode;
      message: string;
      canFallbackToPgn: boolean;
    };

/** Public fields used to identify a recent source game before cloning it. */
export interface OpponentGameChoice {
  id: string;
  white: string;
  black: string;
  result: ParsedOpponentGame["result"];
  whiteElo?: number;
  blackElo?: number;
  opening?: string;
  eco?: string;
  playedAt?: number;
  moveCount: number;
  previewMoves: string;
}

export interface PostMoveCoachPayload {
  headline: string;
  explanation: string;
  tacticalPlan: string;
  inferenceSource?: string;
  modelLabel?: string;
  groundedCheck?: { passed: boolean; flaggedMoves: string[] };
}

export type PlayVsAgentState<TCoachResponse = PostMoveCoachPayload> =
  | {
      status: "setup";
      selectedTwin: OpponentTwinProfile;
      playerColor: "w" | "b";
    }
  | {
      status: "awaiting_human_move";
      turnId: number;
      fen: string;
      playerColor: "w" | "b";
      lastTwinDecision: TwinMoveDecision | null;
      postMoveCoach:
        | { status: "idle" }
        | { status: "streaming"; preview: string }
        | {
            status: "ready";
            response: TCoachResponse;
            cpLoss: number;
            classification: MoveClassification;
          }
        | { status: "error"; message: string };
    }
  | {
      status: "agent_thinking";
      turnId: number;
      fen: string;
      phase:
        | "checking_opening_book"
        | "running_multipv_search"
        | "running_r9_search"
        | "sampling_style_move";
      provisionalCandidates: CandidateLine[];
    }
  | {
      status: "game_over";
      fen: string;
      result: "1-0" | "0-1" | "1/2-1/2";
      reason: string;
      winner: "human" | "twin" | "draw";
      reviewHandOffPgn: string;
    };

export interface ParsedGameMove {
  ply: number;
  color: "w" | "b";
  san: string;
  uci: string;
  from: string;
  to: string;
  piece: PieceSymbol;
  captured?: PieceSymbol;
  promotion?: PieceSymbol;
  flags: string;
  isCheck: boolean;
  isCheckmate: boolean;
  fenBefore: string;
  fenAfter: string;
  repetitionKeyBefore: string;
}

export interface ParsedOpponentGame {
  id?: string;
  white: string;
  black: string;
  result: "1-0" | "0-1" | "1/2-1/2" | "*";
  whiteElo?: number;
  blackElo?: number;
  opening?: string;
  eco?: string;
  variant?: string;
  /** When the game was played (Unix ms), if the source records it. */
  playedAt?: number;
  pgn: string;
  moves: ParsedGameMove[];
}

export interface ParseMultiPgnResult {
  games: ParsedOpponentGame[];
  detectedPlayerName: string | null;
  playerCounts: Record<string, number>;
  skippedNonStandard: number;
  skippedInvalid: number;
  warnings: string[];
}

export interface SynthesizeTwinMeta {
  id?: string;
  name?: string;
  handle?: string;
  source?: OpponentSourcePlatform;
  fallbackElo?: number;
  createdAt?: number;
  scoutingSummary?: string;
  maxBookPlies?: number;
  /** Engine strength setting used when neither the games nor the profile give a rating. */
  strengthSetting?: number;
}

export interface LichessUserResponse {
  id: string;
  username: string;
  title?: string;
  perfs?: Partial<
    Record<
      "bullet" | "blitz" | "rapid" | "classical" | "correspondence",
      {
        games: number;
        rating: number;
        rd: number;
        prog: number;
        prov?: boolean;
      }
    >
  >;
  count?: {
    all: number;
    rated: number;
    win: number;
    loss: number;
    draw: number;
  };
}

export interface LichessNdjsonGame {
  id: string;
  rated: boolean;
  variant: string;
  speed: string;
  perf: string;
  createdAt: number;
  lastMoveAt: number;
  status: string;
  winner?: "white" | "black";
  players: {
    white: {
      user?: { id: string; name: string; title?: string };
      rating?: number;
      ratingDiff?: number;
      aiLevel?: number;
    };
    black: {
      user?: { id: string; name: string; title?: string };
      rating?: number;
      ratingDiff?: number;
      aiLevel?: number;
    };
  };
  opening?: { eco: string; name: string; ply: number };
  moves?: string;
  pgn?: string;
}

export interface ChessComPlayerProfile {
  player_id: number;
  "@id": string;
  url: string;
  username: string;
  name?: string;
  title?: string;
  avatar?: string;
  followers: number;
  joined: number;
  last_online: number;
  status: string;
}

export interface ChessComTimeClassStat {
  last?: { rating: number; date: number; rd: number };
  best?: { rating: number; date: number; game: string };
  record?: { win: number; loss: number; draw: number };
}

export interface ChessComStatsResponse {
  chess_rapid?: ChessComTimeClassStat;
  chess_blitz?: ChessComTimeClassStat;
  chess_bullet?: ChessComTimeClassStat;
  chess_daily?: ChessComTimeClassStat;
}

export interface ChessComArchivesResponse {
  archives: string[];
}

export interface ChessComMonthlyArchiveResponse {
  games: Array<{
    url: string;
    pgn?: string;
    time_control: string;
    end_time: number;
    rated: boolean;
    accuracies?: { white: number; black: number };
    time_class: "bullet" | "blitz" | "rapid" | "daily";
    rules: string;
    white: { rating: number; result: string; username: string; "@id": string };
    black: { rating: number; result: string; username: string; "@id": string };
  }>;
}

export interface OpponentImportProgress {
  stage: "fetching_profile" | "fetching_games" | "waiting_for_rate_limit";
  fetchedCount: number;
  /** Games requested; the player may have fewer. */
  targetCount: number;
  /** Only while waiting after a rate limit. */
  secondsLeft?: number;
  /** Chess.com: the monthly archive being read (1 = newest). */
  archiveIndex?: number;
  /** Chess.com: monthly archives that may be read, newest first. */
  archiveCount?: number;
}

export interface FetchOpponentGamesOptions {
  signal?: AbortSignal;
  maxGames?: number;
  fetchFn?: typeof fetch;
  onProgress?: (progress: OpponentImportProgress) => void;
  /** Abortable delay; injectable so tests do not wait out a real rate limit. */
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Lets the page repaint between batches of parsed games (Chess.com). */
  yieldToUi?: () => Promise<void>;
}

/** Games a new import asks for. */
export const DEFAULT_IMPORT_GAMES = 1000;
/** Upper bound for one import. */
export const MAX_IMPORT_GAMES = 2000;
/** After a rate limit, the retry asks for this many games instead. */
export const RATE_LIMIT_FALLBACK_GAMES = 300;
/** Lichess asks API clients to wait a full minute after HTTP 429. */
export const RATE_LIMIT_WAIT_MS = 60_000;

function abortError(message: string): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

/** Resolves after `ms`, or rejects with an AbortError as soon as `signal` aborts. */
export function abortableWait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError("Wait cancelled"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, Math.max(0, ms));
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError("Wait cancelled"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Waits out a rate limit in one-second steps so the UI can show an honest countdown. */
async function waitOutRateLimit(
  opts: FetchOpponentGamesOptions,
  fetchedCount: number,
  targetCount: number,
  totalMs: number,
): Promise<void> {
  const wait = opts.wait ?? abortableWait;
  let remainingMs = totalMs;
  while (remainingMs > 0) {
    opts.onProgress?.({
      stage: "waiting_for_rate_limit",
      fetchedCount,
      targetCount,
      secondsLeft: Math.ceil(remainingMs / 1000),
    });
    const step = Math.min(1000, remainingMs);
    await wait(step, opts.signal);
    remainingMs -= step;
  }
}

function clampImportCount(requested: number | undefined): number {
  return Math.max(1, Math.min(MAX_IMPORT_GAMES, Math.floor(requested ?? DEFAULT_IMPORT_GAMES)));
}

export interface ImportedOpponentResult {
  username: string;
  fallbackElo?: number;
  games: ParsedOpponentGame[];
  twin: OpponentTwinProfile;
  warnings: string[];
}

export class OpponentImportError extends Error {
  readonly source: OpponentSourcePlatform;
  readonly code: OpponentImportErrorCode;
  readonly canFallbackToPgn: boolean;
  readonly status?: number;

  constructor(options: {
    source: OpponentSourcePlatform;
    code: OpponentImportErrorCode;
    message: string;
    canFallbackToPgn?: boolean;
    status?: number;
  }) {
    super(options.message);
    this.name = "OpponentImportError";
    this.source = options.source;
    this.code = options.code;
    this.canFallbackToPgn = options.canFallbackToPgn ?? true;
    this.status = options.status;
  }
}

export function toOpponentImportErrorState(
  error: unknown,
  fallbackSource: OpponentSourcePlatform = "pgn",
): Extract<OpponentImportState, { status: "error" }> {
  if (error instanceof OpponentImportError) {
    return {
      status: "error",
      source: error.source,
      code: error.code,
      message: error.message,
      canFallbackToPgn: error.canFallbackToPgn,
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  const isAborted =
    error instanceof Error &&
    (error.name === "AbortError" || message.toLowerCase().includes("abort"));
  return {
    status: "error",
    source: fallbackSource,
    code: isAborted ? "aborted" : "network",
    message: message || "Failed to import opponent games.",
    canFallbackToPgn: !isAborted,
  };
}

const STANDARD_START_KEY = DEFAULT_POSITION.split(" ").slice(0, 4).join(" ");
const MAX_BOOK_PLY = 24;
/** A position seen once in the player's games is enough to play from their book. */
export const MIN_BOOK_SIGHTINGS = 1;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function sigmoid(x: number): number {
  if (x >= 30) return 1;
  if (x <= -30) return 0;
  return 1 / (1 + Math.exp(-x));
}

function slugifyId(text: string): string {
  const cleaned = text
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "opponent";
}

function normalizeResult(raw?: string): "1-0" | "0-1" | "1/2-1/2" | "*" {
  if (raw === "1-0" || raw === "0-1" || raw === "1/2-1/2") return raw;
  return "*";
}

function parseElo(raw?: string | number): number | undefined {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw >= 300 && raw <= 3500
      ? Math.round(raw)
      : undefined;
  }
  if (typeof raw !== "string") return undefined;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(parsed) && parsed >= 300 && parsed <= 3500
    ? parsed
    : undefined;
}

/**
 * Reads when a PGN game was played from its UTCDate/UTCTime (or Date/Time) headers.
 * Returns undefined when the date is missing or only partly known ("2024.??.??").
 */
function parsePgnTimestamp(
  headers: Record<string, string | undefined>,
): number | undefined {
  const date = (headers.UTCDate ?? headers.Date ?? "").trim();
  const dateMatch = /^(\d{4})\.(\d{2})\.(\d{2})$/.exec(date);
  if (!dateMatch) return undefined;
  const time = (headers.UTCTime ?? headers.Time ?? "").trim();
  const timeMatch = /^(\d{2}):(\d{2}):(\d{2})$/.exec(time);
  const [hours, minutes, seconds] = timeMatch
    ? [Number(timeMatch[1]), Number(timeMatch[2]), Number(timeMatch[3])]
    : [0, 0, 0];
  const millis = Date.UTC(
    Number(dateMatch[1]),
    Number(dateMatch[2]) - 1,
    Number(dateMatch[3]),
    hours,
    minutes,
    seconds,
  );
  return Number.isFinite(millis) ? millis : undefined;
}

function extractOpeningFromHeaders(
  headers: Record<string, string | undefined>,
): string | undefined {
  const rawOpening = headers.Opening?.trim();
  if (rawOpening && rawOpening !== "?") {
    return rawOpening;
  }
  const ecoUrl = headers.ECOUrl?.trim();
  if (ecoUrl) {
    const slug = ecoUrl.split("/openings/")[1] ?? ecoUrl.split("/").pop();
    if (slug) {
      return slug
        .replace(/[-_]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    }
  }
  return undefined;
}

function inferStandardOpeningName(moves: ParsedGameMove[]): string {
  const line = moves
    .slice(0, 6)
    .map((m) => m.san)
    .join(" ");
  if (line.startsWith("e4 e5 Nf3 Nc6 Bc4")) return "Italian Game";
  if (line.startsWith("e4 e5 Nf3 Nc6 Bb5")) return "Ruy Lopez";
  if (line.startsWith("e4 e5 Nf3 d6")) return "Philidor Defense";
  if (line.startsWith("e4 e5 Nf3 Nf6")) return "Petrov's Defense";
  if (line.startsWith("e4 e5 f4")) return "King's Gambit";
  if (line.startsWith("e4 c5")) return "Sicilian Defense";
  if (line.startsWith("e4 e6")) return "French Defense";
  if (line.startsWith("e4 c6")) return "Caro-Kann Defense";
  if (line.startsWith("d4 d5 c4 e6")) return "Queen's Gambit Declined";
  if (line.startsWith("d4 d5 c4 c6")) return "Slav Defense";
  if (line.startsWith("d4 d5 c4")) return "Queen's Gambit";
  if (line.startsWith("d4 Nf6 c4 g6")) return "King's Indian Defense";
  if (line.startsWith("d4 f5")) return "Dutch Defense";
  if (line.startsWith("c4")) return "English Opening";
  if (line.startsWith("Nf3")) return "Réti Opening";
  if (moves.length >= 2) {
    return `Opening (${moves[0].san} ${moves[1].san})`;
  }
  return moves[0] ? `Opening (${moves[0].san})` : "Unclassified Opening";
}

function formatOpeningMoves(moves: ParsedGameMove[], maxPlies = 6): string {
  const slice = moves.slice(0, maxPlies);
  const parts: string[] = [];
  for (let i = 0; i < slice.length; i++) {
    const m = slice[i];
    if (i % 2 === 0) {
      parts.push(`${Math.floor(i / 2) + 1}. ${m.san}`);
    } else {
      parts.push(m.san);
    }
  }
  return parts.join(" ");
}

function buildParsedMovesFromHistory(verboseHistory: Move[]): ParsedGameMove[] {
  const replay = new Chess();
  const parsed: ParsedGameMove[] = [];
  for (let i = 0; i < verboseHistory.length; i++) {
    const step = verboseHistory[i];
    const fenBefore = replay.fen();
    const repKeyBefore = repetitionKey(replay);
    const applied = replay.move(step.san);
    parsed.push({
      ply: i + 1,
      color: applied.color,
      san: applied.san,
      uci: uciOf(applied),
      from: applied.from,
      to: applied.to,
      piece: applied.piece,
      ...(applied.captured ? { captured: applied.captured } : {}),
      ...(applied.promotion ? { promotion: applied.promotion } : {}),
      flags: applied.flags,
      isCheck: replay.isCheck(),
      isCheckmate: replay.isCheckmate(),
      fenBefore,
      fenAfter: replay.fen(),
      repetitionKeyBefore: repKeyBefore,
    });
  }
  return parsed;
}

const HEADER_LINE_RE = /^\s*(?:\[[A-Za-z0-9_]+\s+"(?:\\.|[^"])*"\]\s*)+$/;
const TERMINATION_RE = /(?:^|\s)(1-0|0-1|1\/2-1\/2|\*)(?=\s|$)/;

/**
 * Updates brace-comment and variation-parenthesis depth across a single PGN line
 * and returns top-level text outside comments/variations for split detection.
 */
function scanPgnLineTopLevel(
  line: string,
  state: { inBrace: boolean; parenDepth: number },
): { topLevel: string; isHeader: boolean } {
  if (!state.inBrace && state.parenDepth === 0 && HEADER_LINE_RE.test(line)) {
    return { topLevel: "", isHeader: true };
  }

  let topLevel = "";
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (state.inBrace) {
      if (ch === "}") {
        state.inBrace = false;
      }
      continue;
    }
    if (ch === "{") {
      state.inBrace = true;
      topLevel += " ";
      continue;
    }
    if (ch === ";" && state.parenDepth === 0) {
      break;
    }
    if (ch === "(") {
      state.parenDepth++;
      continue;
    }
    if (ch === ")") {
      if (state.parenDepth > 0) state.parenDepth--;
      continue;
    }
    if (state.parenDepth === 0) {
      topLevel += ch;
    }
  }

  return { topLevel: topLevel.trim(), isHeader: false };
}

/**
 * Splits a multi-game PGN payload into individual PGN chunks without breaking
 * on `[Tags]` or `1-0` tokens inside `{comments}` or `(variations)`.
 */
export function splitMultiPgn(pgnText: string): string[] {
  const normalized = pgnText.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return [];

  const lines = normalized.split("\n");
  const chunks: string[] = [];
  let current: string[] = [];
  let hasMoves = false;
  let sawTermination = false;
  const scanState = { inBrace: false, parenDepth: 0 };

  const flush = () => {
    const joined = current.join("\n").trim();
    if (joined) chunks.push(joined);
    current = [];
    hasMoves = false;
    sawTermination = false;
    scanState.inBrace = false;
    scanState.parenDepth = 0;
  };

  for (const line of lines) {
    const trimmed = line.trim();
    const wasInMultiline = scanState.inBrace || scanState.parenDepth > 0;
    const { topLevel, isHeader } = scanPgnLineTopLevel(line, scanState);

    if (!wasInMultiline && isHeader) {
      if (hasMoves) {
        flush();
      }
      current.push(line);
      continue;
    }

    if (!trimmed) {
      if (sawTermination && !scanState.inBrace && scanState.parenDepth === 0) {
        flush();
      } else if (current.length > 0) {
        current.push(line);
      }
      continue;
    }

    if (
      !wasInMultiline &&
      sawTermination &&
      /^1\.(?!\.\.)/.test(topLevel)
    ) {
      flush();
    }

    current.push(line);
    if (topLevel.length > 0) {
      hasMoves = true;
      if (TERMINATION_RE.test(topLevel)) {
        sawTermination = true;
      }
    }
  }

  flush();
  return chunks;
}

function isStandardChessHeaders(headers: Record<string, string | undefined>): boolean {
  const variant = headers.Variant?.trim().toLowerCase();
  if (variant && variant !== "standard" && variant !== "chess" && variant !== "?") {
    return false;
  }
  const rules = headers.Rules?.trim().toLowerCase();
  if (rules && rules !== "chess" && rules !== "?") {
    return false;
  }
  const fen = headers.FEN?.trim();
  if (fen) {
    const firstFour = fen.split(/\s+/).slice(0, 4).join(" ");
    if (firstFour !== STANDARD_START_KEY) {
      return false;
    }
  }
  return true;
}

export interface PgnPlayerCount {
  name: string;
  /** Games in the PGN where this player has White or Black. */
  games: number;
}

/**
 * The players named in a PGN's White and Black headers, most games first, so
 * the import can say whose games become the twin. Header-only and fast, for
 * use while the player types or pastes.
 */
export function listPgnPlayers(pgnText: string): PgnPlayerCount[] {
  const counts = new Map<string, PgnPlayerCount>();
  for (const match of pgnText.matchAll(/^\s*\[(?:White|Black)\s+"([^"]*)"\s*\]/gm)) {
    const name = match[1].trim();
    const key = name.toLowerCase();
    if (!name || name === "?" || key === "white" || key === "black") continue;
    const entry = counts.get(key);
    if (entry) entry.games++;
    else counts.set(key, { name, games: 1 });
  }
  return Array.from(counts.values()).sort(
    (a, b) => b.games - a.games || a.name.localeCompare(b.name),
  );
}

/**
 * Parses a single- or multi-game PGN string into validated standard-chess games,
 * extracting headers and automatically detecting the primary player if omitted.
 */
export function parseMultiPgn(
  pgnText: string,
  focusPlayerName?: string,
): ParseMultiPgnResult {
  if (typeof pgnText !== "string" || !pgnText.trim()) {
    return {
      games: [],
      detectedPlayerName: focusPlayerName?.trim() || null,
      playerCounts: {},
      skippedNonStandard: 0,
      skippedInvalid: 0,
      warnings: [],
    };
  }

  const chunks = splitMultiPgn(pgnText);
  const games: ParsedOpponentGame[] = [];
  const countsByKey = new Map<string, { display: string; count: number }>();
  let skippedNonStandard = 0;
  let skippedInvalid = 0;

  for (let idx = 0; idx < chunks.length; idx++) {
    const chunk = chunks[idx];
    const board = new Chess();
    try {
      board.loadPgn(chunk);
    } catch {
      skippedInvalid++;
      continue;
    }

    const headers = board.getHeaders() as Record<string, string | undefined>;
    if (!isStandardChessHeaders(headers)) {
      skippedNonStandard++;
      continue;
    }

    const history = board.history({ verbose: true });
    if (history.length === 0) {
      skippedInvalid++;
      continue;
    }

    // Ensure non-standard starting positions loaded via PGN FEN aren't mixed into standard opening book
    const startFenKey = history[0].before.split(" ").slice(0, 4).join(" ");
    if (startFenKey !== STANDARD_START_KEY) {
      skippedNonStandard++;
      continue;
    }

    const white = (headers.White ?? "?").trim() || "?";
    const black = (headers.Black ?? "?").trim() || "?";
    const moves = buildParsedMovesFromHistory(history);

    for (const candidateName of [white, black]) {
      const normalized = candidateName.toLowerCase();
      if (!candidateName || candidateName === "?" || normalized === "white" || normalized === "black") {
        continue;
      }
      const existing = countsByKey.get(normalized);
      if (existing) {
        existing.count++;
      } else {
        countsByKey.set(normalized, { display: candidateName, count: 1 });
      }
    }

    games.push({
      id: `pgn-${idx + 1}`,
      white,
      black,
      result: normalizeResult(headers.Result),
      whiteElo: parseElo(headers.WhiteElo),
      blackElo: parseElo(headers.BlackElo),
      opening: extractOpeningFromHeaders(headers),
      eco: headers.ECO?.trim() && headers.ECO.trim() !== "?" ? headers.ECO.trim() : undefined,
      variant: headers.Variant?.trim(),
      playedAt: parsePgnTimestamp(headers),
      pgn: chunk,
      moves,
    });
  }

  const playerCounts: Record<string, number> = {};
  let topPlayer: { display: string; count: number } | null = null;
  for (const entry of countsByKey.values()) {
    playerCounts[entry.display] = entry.count;
    if (!topPlayer || entry.count > topPlayer.count) {
      topPlayer = entry;
    }
  }

  let detectedPlayerName: string | null = null;
  const requested = focusPlayerName?.trim();
  if (requested) {
    const matched = countsByKey.get(requested.toLowerCase());
    detectedPlayerName = matched ? matched.display : requested;
  } else if (topPlayer) {
    detectedPlayerName = topPlayer.display;
  } else if (games.length > 0) {
    detectedPlayerName =
      games[0].white !== "?" ? games[0].white : games[0].black !== "?" ? games[0].black : null;
  }

  const warnings: string[] = [];
  if (skippedNonStandard > 0) {
    warnings.push(
      `Filtered ${skippedNonStandard} non-standard variant game${skippedNonStandard === 1 ? "" : "s"}`,
    );
  }
  if (skippedInvalid > 0) {
    warnings.push(
      `Skipped ${skippedInvalid} empty or invalid PGN game${skippedInvalid === 1 ? "" : "s"}`,
    );
  }

  return {
    games,
    detectedPlayerName,
    playerCounts,
    skippedNonStandard,
    skippedInvalid,
    warnings,
  };
}

export function resolveOpponentColor(
  game: ParsedOpponentGame,
  targetName: string,
): "w" | "b" | null {
  const target = targetName.trim().toLowerCase();
  if (!target) return null;
  const white = game.white.trim().toLowerCase();
  const black = game.black.trim().toLowerCase();
  if (white === target) return "w";
  if (black === target) return "b";

  // Token-boundary match (e.g. "Morphy" matching "Paul Morphy") if unambiguous
  const matchesWord = (full: string): boolean =>
    full.split(/\s+/).some((part) => part === target);
  const whiteWord = matchesWord(white);
  const blackWord = matchesWord(black);
  if (whiteWord && !blackWord) return "w";
  if (blackWord && !whiteWord) return "b";
  return null;
}

function classifyStyleLabel(style: {
  aggression: number;
  tradeTendency: number;
  tacticalSharpness: number;
  averageGameLength: number;
  castlingBias: OpponentCastlingBias;
}): string {
  if (
    (style.averageGameLength >= 38 &&
      style.aggression < 0.8 &&
      style.tacticalSharpness < 0.78) ||
    (style.tradeTendency >= 0.58 &&
      style.averageGameLength >= 32 &&
      style.aggression < 0.75)
  ) {
    return "Endgame Grinder";
  }
  if (style.aggression >= 0.8 && style.tacticalSharpness >= 0.65) {
    return style.castlingBias.queensideRate >= 0.15 || style.aggression >= 0.85
      ? "Sharp Attacker"
      : "Tactical Gambiteer";
  }
  if (style.aggression >= 0.75) {
    return "Sharp Attacker";
  }
  if (style.aggression <= 0.55 && style.tacticalSharpness <= 0.55) {
    return "Solid Positional";
  }
  if (style.tacticalSharpness >= 0.65) {
    return "Tactical Gambiteer";
  }
  return "Balanced Club";
}

function sortBookRecord(
  bookMap: Map<string, Map<string, OpeningBookEdge>>,
): Record<string, OpeningBookEdge[]> {
  const out: Record<string, OpeningBookEdge[]> = {};
  for (const [fenKey, edgeMap] of bookMap.entries()) {
    out[fenKey] = Array.from(edgeMap.values()).sort(
      (a, b) =>
        b.count - a.count ||
        b.wins - a.wins ||
        a.uci.localeCompare(b.uci),
    );
  }
  return out;
}

/**
 * Synthesizes an Opponent Twin profile (Opening Book Trie keyed by `repetitionKey`
 * + behavioral style vector) from parsed standard-chess games.
 */
export function synthesizeOpponentTwin(
  games: ParsedOpponentGame[],
  targetName: string,
  meta: SynthesizeTwinMeta = {},
): OpponentTwinProfile {
  const displayName = (meta.name ?? targetName).trim() || "Opponent Twin";
  const maxBookPly = Math.max(2, meta.maxBookPlies ?? MAX_BOOK_PLY);

  const whiteBook = new Map<string, Map<string, OpeningBookEdge>>();
  const blackBook = new Map<string, Map<string, OpeningBookEdge>>();
  const openingBuckets = new Map<
    string,
    {
      name: string;
      color: "w" | "b";
      games: number;
      wins: number;
      draws: number;
      moves: string;
    }
  >();

  const elos: number[] = [];
  let matchedGames = 0;
  let totalFullMoves = 0;

  let aggMovesWindow = 0;
  let aggActionsWindow = 0;
  let aggMovesAll = 0;
  let aggActionsAll = 0;

  let tradeMovesWindow = 0;
  let tradeActionsWindow = 0;

  let earlyPlies = 0;
  let earlyComplications = 0;

  let kingsideCastles = 0;
  let queensideCastles = 0;
  let uncastledGames = 0;

  let decidedGames = 0;
  let decisiveGames = 0;

  for (const game of games) {
    const color = resolveOpponentColor(game, targetName);
    if (!color) continue;
    matchedGames++;
    totalFullMoves += Math.ceil(game.moves.length / 2);

    const elo = color === "w" ? game.whiteElo : game.blackElo;
    if (typeof elo === "number" && Number.isFinite(elo)) {
      elos.push(elo);
    }

    const isWin =
      (color === "w" && game.result === "1-0") ||
      (color === "b" && game.result === "0-1");
    const isLoss =
      (color === "w" && game.result === "0-1") ||
      (color === "b" && game.result === "1-0");
    const isDraw = game.result === "1/2-1/2";
    if (isWin || isLoss || isDraw) {
      decidedGames++;
      if (isWin || isLoss) decisiveGames++;
    }

    let castledSide: "k" | "q" | null = null;
    const bookTarget = color === "w" ? whiteBook : blackBook;

    for (const move of game.moves) {
      if (move.color !== color) continue;

      // Phase 1: Opening Book Trie up to ply 24 (move 12)
      if (move.ply <= maxBookPly) {
        let edges = bookTarget.get(move.repetitionKeyBefore);
        if (!edges) {
          edges = new Map<string, OpeningBookEdge>();
          bookTarget.set(move.repetitionKeyBefore, edges);
        }
        let edge = edges.get(move.uci);
        if (!edge) {
          edge = {
            uci: move.uci,
            san: move.san,
            count: 0,
            wins: 0,
            draws: 0,
            losses: 0,
          };
          edges.set(move.uci, edge);
        }
        edge.count++;
        if (isWin) edge.wins++;
        else if (isDraw) edge.draws++;
        else if (isLoss) edge.losses++;
      }

      // Castling detection
      if (!castledSide) {
        if (move.san === "O-O" || move.flags.includes("k")) {
          castledSide = "k";
        } else if (move.san === "O-O-O" || move.flags.includes("q")) {
          castledSide = "q";
        }
      }

      // Aggression metric: checks + captures + enemy-half pawn pushes in plies 10-45
      const toRank = Number(move.to[1]);
      const isEnemyHalfPawnPush =
        move.piece === "p" && (color === "w" ? toRank >= 5 : toRank <= 4);
      const isAggAction =
        move.isCheck || Boolean(move.captured) || isEnemyHalfPawnPush;

      aggMovesAll++;
      if (isAggAction) aggActionsAll++;
      if (move.ply >= 10 && move.ply <= 45) {
        aggMovesWindow++;
        if (isAggAction) aggActionsWindow++;
      }

      // Trade tendency: voluntary piece/queen exchanges by ply 40
      if (move.ply <= 40) {
        tradeMovesWindow++;
        if (move.piece !== "p" && move.captured && move.captured !== "p") {
          tradeActionsWindow++;
        }
      }

      // Early complications / gambits (plies 4-20)
      if (move.ply >= 4 && move.ply <= 20) {
        earlyPlies++;
        if (
          move.isCheck ||
          Boolean(move.captured) ||
          (move.piece === "p" && (move.to === "b4" || move.to === "f4" || move.to === "c5" || move.to === "f5"))
        ) {
          earlyComplications++;
        }
      }
    }

    if (castledSide === "k") kingsideCastles++;
    else if (castledSide === "q") queensideCastles++;
    else uncastledGames++;

    // Opening summary bucket
    const openingName =
      game.opening?.trim() || inferStandardOpeningName(game.moves);
    const openingGroupKey = `${color}::${game.eco ?? openingName.toLowerCase()}`;
    const sampleMoves = formatOpeningMoves(game.moves, 6);
    const bucket = openingBuckets.get(openingGroupKey);
    if (bucket) {
      bucket.games++;
      if (isWin) bucket.wins++;
      if (isDraw) bucket.draws++;
    } else {
      openingBuckets.set(openingGroupKey, {
        name: game.eco && !openingName.includes(game.eco) ? `${game.eco} ${openingName}` : openingName,
        color,
        games: 1,
        wins: isWin ? 1 : 0,
        draws: isDraw ? 1 : 0,
        moves: sampleMoves,
      });
    }
  }

  const ratingSource: TwinRatingSource =
    elos.length > 0
      ? "player_games"
      : meta.fallbackElo !== undefined
        ? "player_profile"
        : "strength_setting";
  const rawElo =
    elos.length > 0
      ? elos.reduce((a, b) => a + b, 0) / elos.length
      : (meta.fallbackElo ?? meta.strengthSetting ?? STRENGTH_LEVELS.club.setting);
  const targetElo = Math.round(clamp(rawElo, 600, 2800));

  const aggRate =
    aggMovesWindow > 0
      ? aggActionsWindow / aggMovesWindow
      : aggMovesAll > 0
        ? aggActionsAll / aggMovesAll
        : 0.24;
  const aggression = roundTo(sigmoid((aggRate - 0.24) / 0.06), 3);

  const tradeRate =
    tradeMovesWindow > 0 ? tradeActionsWindow / tradeMovesWindow : 0.14;
  const tradeTendency = roundTo(sigmoid((tradeRate - 0.14) / 0.04), 3);

  const denomGames = Math.max(1, matchedGames);
  const kingsideRate = roundTo(kingsideCastles / denomGames, 3);
  const queensideRate = roundTo(queensideCastles / denomGames, 3);
  const uncastledRate = roundTo(
    Math.max(0, 1 - kingsideRate - queensideRate),
    3,
  );
  const castlingBias: OpponentCastlingBias = {
    kingsideRate,
    queensideRate,
    uncastledRate,
  };

  const earlyCompRate = earlyPlies > 0 ? earlyComplications / earlyPlies : 0.15;
  const decisiveRatio = decidedGames > 0 ? decisiveGames / decidedGames : 0.65;
  const tacticalSharpness = roundTo(
    clamp(
      0.42 * clamp(earlyCompRate / 0.34, 0, 1) +
        0.33 * decisiveRatio +
        0.25 * clamp(aggression * 0.8 + queensideRate * 0.5, 0, 1),
      0,
      1,
    ),
    3,
  );

  const averageGameLength =
    matchedGames > 0 ? roundTo(totalFullMoves / matchedGames, 1) : 30;

  const styleLabel = classifyStyleLabel({
    aggression,
    tradeTendency,
    tacticalSharpness,
    averageGameLength,
    castlingBias,
  });

  const topOpenings: OpponentOpeningSummary[] = Array.from(
    openingBuckets.values(),
  )
    .sort((a, b) => {
      const wrA = (a.wins + 0.5 * a.draws) / a.games;
      const wrB = (b.wins + 0.5 * b.draws) / b.games;
      return b.games - a.games || wrB - wrA;
    })
    .slice(0, 8)
    .map((entry) => ({
      name: entry.name,
      color: entry.color,
      games: entry.games,
      winRate: roundTo((entry.wins + 0.5 * entry.draws) / entry.games, 3),
      moves: entry.moves,
    }));

  const source = meta.source ?? "pgn";
  const id =
    meta.id ??
    `${source}-${slugifyId(meta.handle ?? displayName)}`;

  return {
    id,
    name: displayName,
    ...(meta.handle ? { handle: meta.handle } : {}),
    source,
    gameCount: matchedGames,
    createdAt: meta.createdAt ?? Date.now(),
    style: {
      targetElo,
      ratingSource,
      aggression,
      tradeTendency,
      tacticalSharpness,
      castlingBias,
      averageGameLength,
      styleLabel,
    },
    topOpenings,
    openingBookWhite: sortBookRecord(whiteBook),
    openingBookBlack: sortBookRecord(blackBook),
    ...(meta.source !== "preset"
      ? { r9Style: fitR9StyleForGames(games, targetName) ?? undefined }
      : {}),
    ...(meta.scoutingSummary ? { scoutingSummary: meta.scoutingSummary } : {}),
  };
}

function isAbortLikeError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { name?: string; message?: string };
  return (
    err.name === "AbortError" ||
    (typeof err.message === "string" &&
      err.message.toLowerCase().includes("abort"))
  );
}

function isBrowserOffline(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.onLine === "boolean" &&
    navigator.onLine === false
  );
}

function pickLichessFallbackElo(user: LichessUserResponse): number | undefined {
  const order: Array<keyof NonNullable<LichessUserResponse["perfs"]>> = [
    "rapid",
    "blitz",
    "classical",
    "bullet",
    "correspondence",
  ];
  for (const key of order) {
    const perf = user.perfs?.[key];
    if (perf && perf.games > 0 && Number.isFinite(perf.rating)) {
      return perf.rating;
    }
  }
  return undefined;
}

function parseLichessGameToParsed(
  raw: LichessNdjsonGame,
): ParsedOpponentGame | null {
  if (raw.variant !== "standard") return null;
  if (raw.status === "aborted" && (!raw.moves || raw.moves.trim().split(/\s+/).length < 2)) {
    return null;
  }

  const whiteName =
    raw.players?.white?.user?.name ??
    raw.players?.white?.user?.id ??
    (typeof raw.players?.white?.aiLevel === "number"
      ? `Stockfish AI Level ${raw.players.white.aiLevel}`
      : "Anonymous");
  const blackName =
    raw.players?.black?.user?.name ??
    raw.players?.black?.user?.id ??
    (typeof raw.players?.black?.aiLevel === "number"
      ? `Stockfish AI Level ${raw.players.black.aiLevel}`
      : "Anonymous");

  const board = new Chess();
  let parsedMoves: ParsedGameMove[] = [];
  if (typeof raw.moves === "string" && raw.moves.trim()) {
    const tokens = raw.moves.trim().split(/\s+/);
    try {
      for (const token of tokens) {
        board.move(token);
      }
      parsedMoves = buildParsedMovesFromHistory(board.history({ verbose: true }));
    } catch {
      parsedMoves = [];
    }
  }

  if (parsedMoves.length === 0 && typeof raw.pgn === "string" && raw.pgn.trim()) {
    const pgnBoard = new Chess();
    try {
      pgnBoard.loadPgn(raw.pgn);
      const hist = pgnBoard.history({ verbose: true });
      if (hist.length > 0 && hist[0].before.split(" ").slice(0, 4).join(" ") === STANDARD_START_KEY) {
        parsedMoves = buildParsedMovesFromHistory(hist);
      }
    } catch {
      return null;
    }
  }

  if (parsedMoves.length === 0) return null;

  let result: "1-0" | "0-1" | "1/2-1/2" | "*" = "*";
  if (raw.winner === "white") result = "1-0";
  else if (raw.winner === "black") result = "0-1";
  else if (
    raw.status === "draw" ||
    raw.status === "stalemate" ||
    raw.status === "repetition" ||
    raw.status === "insufficient" ||
    raw.status === "fiftyMoves"
  ) {
    result = "1/2-1/2";
  }

  return {
    id: raw.id,
    white: whiteName,
    black: blackName,
    result,
    whiteElo: parseElo(raw.players?.white?.rating),
    blackElo: parseElo(raw.players?.black?.rating),
    opening: raw.opening?.name,
    eco: raw.opening?.eco,
    variant: raw.variant,
    playedAt: Number.isFinite(raw.createdAt) ? raw.createdAt : undefined,
    pgn: raw.pgn ?? "",
    moves: parsedMoves,
  };
}

async function readNdjsonLines(
  response: Response,
  onLine: (line: string) => void,
  shouldStop?: () => boolean,
): Promise<void> {
  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (true) {
        if (shouldStop?.()) {
          await reader.cancel().catch(() => undefined);
          break;
        }
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newlineIdx: number;
        while ((newlineIdx = buffer.indexOf("\n")) !== -1) {
          const line = buffer.slice(0, newlineIdx).trim();
          buffer = buffer.slice(newlineIdx + 1);
          if (line) onLine(line);
          if (shouldStop?.()) {
            await reader.cancel().catch(() => undefined);
            return;
          }
        }
      }
      buffer += decoder.decode();
      const tail = buffer.trim();
      if (tail && !shouldStop?.()) {
        onLine(tail);
      }
    } finally {
      reader.releaseLock();
    }
    return;
  }

  const text = await response.text();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    onLine(line);
    if (shouldStop?.()) break;
  }
}

function lichessAborted(): OpponentImportError {
  return new OpponentImportError({
    source: "lichess",
    code: "aborted",
    message: "Lichess import cancelled.",
    canFallbackToPgn: false,
  });
}

function lichessRateLimited(): OpponentImportError {
  return new OpponentImportError({
    source: "lichess",
    code: "rate_limited",
    status: 429,
    message: "Lichess is limiting requests right now. Try again in a few minutes or paste a PGN.",
  });
}

/**
 * Fetches a player's newest standard games from the Lichess public API (profile, then
 * one NDJSON stream, at the anonymous export rate of about 20 games a second) and
 * synthesizes an Opponent Twin.
 *
 * Rate limits: after HTTP 429 the importer waits a full minute, as Lichess asks, then
 * retries once; a retried game export asks for at most `RATE_LIMIT_FALLBACK_GAMES`.
 * If the stream breaks after some games arrived, those games are kept with a warning.
 */
export async function fetchLichessOpponentGames(
  username: string,
  opts: FetchOpponentGamesOptions = {},
): Promise<ImportedOpponentResult> {
  const cleaned = username.trim();
  if (!cleaned) {
    throw new OpponentImportError({
      source: "lichess",
      code: "not_found",
      message: "Enter a Lichess username.",
    });
  }
  if (opts.signal?.aborted) throw lichessAborted();

  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const requested = clampImportCount(opts.maxGames);
  const encoded = encodeURIComponent(cleaned);
  const warnings: string[] = [];

  const request = async (url: string, accept: string, failure: string): Promise<Response> => {
    try {
      return await fetchFn(url, { headers: { Accept: accept }, signal: opts.signal });
    } catch (err) {
      if (isAbortLikeError(err)) throw lichessAborted();
      throw new OpponentImportError({ source: "lichess", code: "network", message: failure });
    }
  };

  const waitAfter429 = async (fetchedCount: number, targetCount: number): Promise<void> => {
    try {
      await waitOutRateLimit(opts, fetchedCount, targetCount, RATE_LIMIT_WAIT_MS);
    } catch (err) {
      if (isAbortLikeError(err)) throw lichessAborted();
      throw err;
    }
  };

  opts.onProgress?.({ stage: "fetching_profile", fetchedCount: 0, targetCount: requested });

  const profileUrl = `https://lichess.org/api/user/${encoded}`;
  const profileFailure = "Could not reach Lichess. Check your connection or paste a PGN.";
  let profileRes = await request(profileUrl, "application/json", profileFailure);
  if (profileRes.status === 429) {
    await waitAfter429(0, requested);
    profileRes = await request(profileUrl, "application/json", profileFailure);
  }
  if (profileRes.status === 404) {
    throw new OpponentImportError({
      source: "lichess",
      code: "not_found",
      status: 404,
      message: `Lichess player "${cleaned}" was not found.`,
    });
  }
  if (profileRes.status === 429) throw lichessRateLimited();
  if (!profileRes.ok) {
    throw new OpponentImportError({
      source: "lichess",
      code: "network",
      status: profileRes.status,
      message: `Lichess profile request failed (HTTP ${profileRes.status}).`,
    });
  }

  const profile = (await profileRes.json()) as LichessUserResponse;
  const canonicalUsername = profile.username || cleaned;
  const fallbackElo = pickLichessFallbackElo(profile);

  const gamesUrl = (count: number) =>
    `https://lichess.org/api/games/user/${encodeURIComponent(
      canonicalUsername,
    )}?max=${count}&pgnInJson=true&opening=true&perfType=bullet,blitz,rapid,classical`;
  const gamesFailure = "Could not download Lichess games. Paste a PGN to clone offline.";

  let targetCount = requested;
  opts.onProgress?.({ stage: "fetching_games", fetchedCount: 0, targetCount });
  let gamesRes = await request(gamesUrl(targetCount), "application/x-ndjson", gamesFailure);
  if (gamesRes.status === 429) {
    const retryCount = Math.min(targetCount, RATE_LIMIT_FALLBACK_GAMES);
    await waitAfter429(0, retryCount);
    if (retryCount < targetCount) {
      warnings.push(
        `Lichess asked us to slow down, so this twin uses up to ${retryCount} games instead of ${targetCount}`,
      );
    }
    targetCount = retryCount;
    opts.onProgress?.({ stage: "fetching_games", fetchedCount: 0, targetCount });
    gamesRes = await request(gamesUrl(targetCount), "application/x-ndjson", gamesFailure);
  }

  if (gamesRes.status === 404) {
    throw new OpponentImportError({
      source: "lichess",
      code: "not_found",
      status: 404,
      message: `Lichess games for "${canonicalUsername}" were not found.`,
    });
  }
  if (gamesRes.status === 429) throw lichessRateLimited();
  if (!gamesRes.ok) {
    throw new OpponentImportError({
      source: "lichess",
      code: "network",
      status: gamesRes.status,
      message: `Lichess games request failed (HTTP ${gamesRes.status}).`,
    });
  }

  const games: ParsedOpponentGame[] = [];
  let filteredNonStandard = 0;

  try {
    await readNdjsonLines(
      gamesRes,
      (line) => {
        let raw: LichessNdjsonGame;
        try {
          raw = JSON.parse(line) as LichessNdjsonGame;
        } catch {
          return;
        }
        if (raw.variant !== "standard") {
          filteredNonStandard++;
          return;
        }
        const parsed = parseLichessGameToParsed(raw);
        if (!parsed) return;
        games.push(parsed);
        opts.onProgress?.({ stage: "fetching_games", fetchedCount: games.length, targetCount });
      },
      () => games.length >= targetCount,
    );
  } catch (err) {
    if (isAbortLikeError(err)) throw lichessAborted();
    if (games.length === 0) {
      throw new OpponentImportError({
        source: "lichess",
        code: "network",
        message: "Stream interrupted while reading Lichess games.",
      });
    }
    warnings.push(`Lichess stopped sending after ${games.length} games; the twin uses those`);
  }

  if (games.length === 0) {
    throw new OpponentImportError({
      source: "lichess",
      code: "no_standard_games",
      message: `No standard rated/casual games found for Lichess user "${canonicalUsername}".`,
    });
  }

  if (filteredNonStandard > 0) {
    warnings.push(
      `Filtered ${filteredNonStandard} non-standard variant game${filteredNonStandard === 1 ? "" : "s"}`,
    );
  }

  const twin = synthesizeOpponentTwin(games, canonicalUsername, {
    id: `lichess-${slugifyId(canonicalUsername)}`,
    name: profile.title ? `${profile.title} ${canonicalUsername}` : canonicalUsername,
    handle: canonicalUsername,
    source: "lichess",
    fallbackElo,
  });

  return {
    username: canonicalUsername,
    fallbackElo,
    games,
    twin,
    warnings,
  };
}

function pickChessComFallbackElo(stats: ChessComStatsResponse): number | undefined {
  return (
    parseElo(stats.chess_rapid?.last?.rating) ??
    parseElo(stats.chess_blitz?.last?.rating) ??
    parseElo(stats.chess_bullet?.last?.rating) ??
    parseElo(stats.chess_daily?.last?.rating)
  );
}

/** Monthly Chess.com archives read at most (five years), newest first. */
const CHESS_COM_MAX_ARCHIVES = 60;

/** Games parsed between progress reports (and a pause for the page to repaint). */
const CHESS_COM_PARSE_BATCH = 20;

function defaultYieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

const CHESS_COM_DRAW_RESULTS = new Set([
  "agreed",
  "repetition",
  "stalemate",
  "insufficient",
  "50move",
  "timevsinsufficient",
]);

function normalizeChessComResult(
  whiteResult: string,
  blackResult: string,
  fallbackPgnResult: "1-0" | "0-1" | "1/2-1/2" | "*",
): "1-0" | "0-1" | "1/2-1/2" | "*" {
  if (whiteResult === "win") return "1-0";
  if (blackResult === "win") return "0-1";
  if (
    CHESS_COM_DRAW_RESULTS.has(whiteResult) ||
    CHESS_COM_DRAW_RESULTS.has(blackResult)
  ) {
    return "1/2-1/2";
  }
  if (fallbackPgnResult !== "*") return fallbackPgnResult;
  return "*";
}

async function fetchChessComPlainJson<T>(
  url: string,
  fetchFn: typeof fetch,
  signal?: AbortSignal,
): Promise<T> {
  let res: Response;
  try {
    // Plain fetch with NO custom headers to avoid triggering Cloudflare CORS preflight rejections.
    res = await fetchFn(url, signal ? { signal } : undefined);
  } catch (err) {
    if (isAbortLikeError(err)) {
      throw new OpponentImportError({
        source: "chesscom",
        code: "aborted",
        message: "Chess.com import cancelled.",
        canFallbackToPgn: false,
      });
    }
    if (isBrowserOffline()) {
      throw new OpponentImportError({
        source: "chesscom",
        code: "network",
        message: "You appear to be offline. Paste a PGN or choose an offline twin.",
        canFallbackToPgn: true,
      });
    }
    throw new OpponentImportError({
      source: "chesscom",
      code: "cors_or_cloudflare",
      message:
        "Chess.com blocked the direct browser request (CORS/Cloudflare). Paste games as PGN or upload a .pgn file.",
      canFallbackToPgn: true,
    });
  }

  if (res.status === 404) {
    throw new OpponentImportError({
      source: "chesscom",
      code: "not_found",
      status: 404,
      message: "Chess.com player was not found.",
      canFallbackToPgn: true,
    });
  }
  if (res.status === 403 || res.status === 503) {
    throw new OpponentImportError({
      source: "chesscom",
      code: "cors_or_cloudflare",
      status: res.status,
      message:
        "Chess.com returned a Cloudflare protection challenge (HTTP 403). Use PGN paste or upload a .pgn file instead.",
      canFallbackToPgn: true,
    });
  }
  if (res.status === 429) {
    throw new OpponentImportError({
      source: "chesscom",
      code: "rate_limited",
      status: 429,
      message:
        "Chess.com rate limit reached (HTTP 429). Wait briefly or import via PGN paste.",
      canFallbackToPgn: true,
    });
  }
  if (!res.ok) {
    throw new OpponentImportError({
      source: "chesscom",
      code: "network",
      status: res.status,
      message: `Chess.com API failed (HTTP ${res.status}).`,
      canFallbackToPgn: true,
    });
  }

  return (await res.json()) as T;
}

/**
 * Fetches recent standard chess games from Chess.com Published Data API
 * using strictly serial plain fetch calls (no custom headers) with graceful
 * Cloudflare/CORS fallback metadata.
 */
export async function fetchChessComOpponentGames(
  username: string,
  opts: FetchOpponentGamesOptions = {},
): Promise<ImportedOpponentResult> {
  const cleaned = username.trim().toLowerCase();
  if (!cleaned) {
    throw new OpponentImportError({
      source: "chesscom",
      code: "not_found",
      message: "Enter a Chess.com username.",
    });
  }
  if (opts.signal?.aborted) {
    throw new OpponentImportError({
      source: "chesscom",
      code: "aborted",
      message: "Chess.com import cancelled.",
      canFallbackToPgn: false,
    });
  }

  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const maxGames = clampImportCount(opts.maxGames);
  const encoded = encodeURIComponent(cleaned);

  opts.onProgress?.({
    stage: "fetching_profile",
    fetchedCount: 0,
    targetCount: maxGames,
  });

  // Step 1: player profile
  const profile = await fetchChessComPlainJson<ChessComPlayerProfile>(
    `https://api.chess.com/pub/player/${encoded}`,
    fetchFn,
    opts.signal,
  );

  // Step 2: stats (serial)
  let fallbackElo: number | undefined;
  try {
    const stats = await fetchChessComPlainJson<ChessComStatsResponse>(
      `https://api.chess.com/pub/player/${encoded}/stats`,
      fetchFn,
      opts.signal,
    );
    fallbackElo = pickChessComFallbackElo(stats);
  } catch (err) {
    if (
      err instanceof OpponentImportError &&
      (err.code === "aborted" ||
        err.code === "cors_or_cloudflare" ||
        err.code === "rate_limited")
    ) {
      throw err;
    }
  }

  // Step 3: archives list (serial)
  opts.onProgress?.({
    stage: "fetching_games",
    fetchedCount: 0,
    targetCount: maxGames,
  });

  const archivesRes = await fetchChessComPlainJson<ChessComArchivesResponse>(
    `https://api.chess.com/pub/player/${encoded}/games/archives`,
    fetchFn,
    opts.signal,
  );

  const archives = Array.isArray(archivesRes.archives)
    ? archivesRes.archives
    : [];
  if (archives.length === 0) {
    throw new OpponentImportError({
      source: "chesscom",
      code: "no_standard_games",
      message: `No game archives found for Chess.com user "${profile.username || cleaned}".`,
    });
  }

  // Step 4: monthly archives serially, newest first, until enough games are found
  const targetUrls = archives.slice(-CHESS_COM_MAX_ARCHIVES).reverse();

  const parsedGames: ParsedOpponentGame[] = [];
  let filteredNonStandard = 0;

  const archiveCount = targetUrls.length;
  const report = (archiveIndex: number) =>
    opts.onProgress?.({
      stage: "fetching_games",
      fetchedCount: parsedGames.length,
      targetCount: maxGames,
      archiveIndex,
      archiveCount,
    });
  const yieldToUi = opts.yieldToUi ?? defaultYieldToUi;

  for (let i = 0; i < targetUrls.length; i++) {
    const archiveUrl = targetUrls[i];
    report(i + 1);
    const monthly =
      await fetchChessComPlainJson<ChessComMonthlyArchiveResponse>(
        archiveUrl,
        fetchFn,
        opts.signal,
      );

    const sorted = [...(monthly.games ?? [])].sort(
      (a, b) => (b.end_time ?? 0) - (a.end_time ?? 0),
    );

    let parsedSinceYield = 0;
    for (const item of sorted) {
      // A busy month holds hundreds of games; parsing them all in one go
      // would freeze the page and its progress. Report and yield regularly.
      if (parsedSinceYield >= CHESS_COM_PARSE_BATCH) {
        parsedSinceYield = 0;
        report(i + 1);
        await yieldToUi();
        if (opts.signal?.aborted) {
          throw new OpponentImportError({
            source: "chesscom",
            code: "aborted",
            message: "Chess.com import cancelled.",
            canFallbackToPgn: false,
          });
        }
      }
      parsedSinceYield++;
      if (item.rules !== "chess") {
        filteredNonStandard++;
        continue;
      }
      if (typeof item.pgn !== "string" || !item.pgn.trim()) {
        continue;
      }

      const board = new Chess();
      try {
        board.loadPgn(item.pgn);
      } catch {
        continue;
      }
      const hist = board.history({ verbose: true });
      if (hist.length === 0) continue;
      if (hist[0].before.split(" ").slice(0, 4).join(" ") !== STANDARD_START_KEY) {
        filteredNonStandard++;
        continue;
      }

      const headers = board.getHeaders() as Record<string, string | undefined>;
      const result = normalizeChessComResult(
        item.white?.result ?? "",
        item.black?.result ?? "",
        normalizeResult(headers.Result),
      );

      parsedGames.push({
        id: item.url,
        white: item.white?.username ?? headers.White ?? "?",
        black: item.black?.username ?? headers.Black ?? "?",
        result,
        whiteElo: parseElo(item.white?.rating ?? headers.WhiteElo),
        blackElo: parseElo(item.black?.rating ?? headers.BlackElo),
        opening: extractOpeningFromHeaders(headers),
        eco: headers.ECO?.trim() && headers.ECO.trim() !== "?" ? headers.ECO.trim() : undefined,
        variant: item.rules,
        playedAt: Number.isFinite(item.end_time) ? item.end_time * 1000 : undefined,
        pgn: item.pgn,
        moves: buildParsedMovesFromHistory(hist),
      });

      if (parsedGames.length >= maxGames) {
        break;
      }
    }

    report(i + 1);
    if (parsedGames.length >= maxGames) {
      break;
    }
  }

  if (parsedGames.length === 0) {
    throw new OpponentImportError({
      source: "chesscom",
      code: "no_standard_games",
      message: `No standard chess games found in recent archives for "${profile.username || cleaned}".`,
    });
  }

  const warnings: string[] = [];
  if (filteredNonStandard > 0) {
    warnings.push(
      `Filtered ${filteredNonStandard} non-standard variant game${filteredNonStandard === 1 ? "" : "s"}`,
    );
  }

  const canonicalHandle = profile.username || cleaned;
  const displayName = profile.title
    ? `${profile.title} ${canonicalHandle}`
    : canonicalHandle;

  const twin = synthesizeOpponentTwin(parsedGames, canonicalHandle, {
    id: `chesscom-${slugifyId(canonicalHandle)}`,
    name: displayName,
    handle: canonicalHandle,
    source: "chesscom",
    fallbackElo,
  });

  return {
    username: canonicalHandle,
    fallbackElo,
    games: parsedGames,
    twin,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Strength levels (plain names; settings fitted on Lichess blitz games)
// ---------------------------------------------------------------------------

export type StrengthLevelId = "beginner" | "casual" | "club" | "strong";

/**
 * The four strength levels. `setting` is the rating whose human move-choice profile the
 * level plays with, calibrated on public Lichess blitz games (strength-fit.json).
 * A level is shown by name only, never as a rating: results against rated players were
 * not measured.
 */
export const STRENGTH_LEVELS: Record<StrengthLevelId, { name: string; setting: number }> = {
  beginner: { name: "Beginner", setting: 850 },
  casual: { name: "Casual", setting: 1250 },
  club: { name: "Club", setting: 1650 },
  strong: { name: "Strong", setting: 2250 },
};

/** Plain level name of the band a rating or setting falls into. */
export function strengthLevelName(targetElo: number): string {
  if (targetElo <= 1000) return STRENGTH_LEVELS.beginner.name;
  if (targetElo <= 1450) return STRENGTH_LEVELS.casual.name;
  if (targetElo <= 1900) return STRENGTH_LEVELS.club.name;
  return STRENGTH_LEVELS.strong.name;
}

/**
 * What Lichess blitz players at a level's rating did on the held-out games of
 * the strength fit (strength-fit.json): the share of their moves that were
 * blunders by Lichess's own line, and the share that matched the engine's
 * best move. The level is fitted to play with the same profile.
 */
export interface StrengthLevelProfile {
  name: string;
  /** The rating whose players the level is fitted to (a setting, not the agent's rating). */
  fittedRating: number;
  blunderPct: number;
  bestMovePct: number;
}

/** The fitted profile of the level a rating or setting falls into. */
export function strengthLevelProfile(targetElo: number): StrengthLevelProfile {
  const name = strengthLevelName(targetElo);
  const band = strengthFit.bands.find((b) => b.name === name) ?? strengthFit.bands[0];
  return {
    name: band.name,
    fittedRating: band.ratingCentre,
    blunderPct: Math.round(band.blunderPct),
    bestMovePct: Math.round(band.bestMovePct),
  };
}

/** True for the built-in practice agents (Beginner, Casual, Club, Strong): no real player behind them. */
export function isBuiltInAgent(twin: OpponentTwinProfile): boolean {
  return twin.source === "preset";
}

/** The player's measured rating behind a twin, or null when the twin only has a strength setting. */
export function measuredRating(twin: OpponentTwinProfile): number | null {
  const source = twin.style.ratingSource ?? (twin.source === "preset" ? "strength_setting" : "player_games");
  return source === "strength_setting" ? null : Math.round(twin.style.targetElo);
}

// ---------------------------------------------------------------------------
// Built-in Preset Agents & Curated Offline Opponent Twins (100% Offline Ready)
// ---------------------------------------------------------------------------

function buildPresetAgent(spec: {
  id: string;
  level: StrengthLevelId;
  aggression: number;
  tradeTendency: number;
  tacticalSharpness: number;
  castlingBias: OpponentCastlingBias;
  averageGameLength: number;
  styleLabel: string;
  scoutingSummary: string;
  pgnRepertoire: string;
}): OpponentTwinProfile {
  const level = STRENGTH_LEVELS[spec.level];
  const parsed = parseMultiPgn(spec.pgnRepertoire, level.name);
  const synthesized = synthesizeOpponentTwin(parsed.games, level.name, {
    id: spec.id,
    name: level.name,
    source: "preset",
    strengthSetting: level.setting,
    createdAt: 1_700_000_000_000,
    scoutingSummary: spec.scoutingSummary,
  });

  return {
    ...synthesized,
    id: spec.id,
    name: level.name,
    source: "preset",
    style: {
      targetElo: level.setting,
      ratingSource: "strength_setting",
      aggression: spec.aggression,
      tradeTendency: spec.tradeTendency,
      tacticalSharpness: spec.tacticalSharpness,
      castlingBias: spec.castlingBias,
      averageGameLength: spec.averageGameLength,
      styleLabel: spec.styleLabel,
    },
    scoutingSummary: spec.scoutingSummary,
  };
}

export const PRESET_AGENTS: OpponentTwinProfile[] = [
  buildPresetAgent({
    id: "preset-beginner",
    level: "beginner",
    aggression: 0.48,
    tradeTendency: 0.35,
    tacticalSharpness: 0.4,
    castlingBias: { kingsideRate: 0.45, queensideRate: 0.05, uncastledRate: 0.5 },
    averageGameLength: 26,
    styleLabel: "Developing Beginner",
    scoutingSummary:
      "Plays natural opening moves like 1. e4 and 1. d4, occasionally leaves pieces undefended in tactical complications.",
    pgnRepertoire: `[White "Beginner"][Black "Sparring"][ECO "C50"][Opening "Italian Game"][Result "1-0"]
1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. d3 Nf6 5. Nc3 d6 6. O-O O-O 1-0

[White "Beginner"][Black "Sparring"][ECO "C46"][Opening "Four Knights Game"][Result "0-1"]
1. e4 e5 2. Nf3 Nc6 3. Nc3 Nf6 4. Bc4 Bc5 5. d3 O-O 6. O-O d6 0-1

[White "Sparring"][Black "Beginner"][ECO "C50"][Opening "Italian Game"][Result "1-0"]
1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6 5. d4 exd4 6. cxd4 Bb4+ 1-0

[White "Sparring"][Black "Beginner"][ECO "D00"][Opening "Queen's Pawn Game"][Result "0-1"]
1. d4 d5 2. Bf4 Nf6 3. e3 e6 4. Nf3 Bd6 5. Bg3 O-O 6. Bd3 c5 0-1`,
  }),
  buildPresetAgent({
    id: "preset-casual",
    level: "casual",
    aggression: 0.54,
    tradeTendency: 0.46,
    tacticalSharpness: 0.5,
    castlingBias: { kingsideRate: 0.68, queensideRate: 0.08, uncastledRate: 0.24 },
    averageGameLength: 31,
    styleLabel: "Balanced Club",
    scoutingSummary:
      "Develops toward the center and castles early; susceptible to two-move forks and back-rank tactics.",
    pgnRepertoire: `[White "Casual"][Black "Sparring"][ECO "C54"][Opening "Italian Game: Giuoco Piano"][Result "1-0"]
1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6 5. d3 d6 6. O-O O-O 7. Bb3 a6 1-0

[White "Casual"][Black "Sparring"][ECO "D06"][Opening "Queen's Gambit"][Result "1-0"]
1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Bg5 Be7 5. e3 O-O 6. Nf3 Nbd7 1-0

[White "Sparring"][Black "Casual"][ECO "B20"][Opening "Sicilian Defense"][Result "0-1"]
1. e4 c5 2. Nf3 Nc6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 d6 6. Be2 e6 0-1

[White "Sparring"][Black "Casual"][ECO "C00"][Opening "French Defense"][Result "1/2-1/2"]
1. e4 e6 2. d4 d5 3. Nc3 Nf6 4. Bg5 Be7 5. e5 Nfd7 6. Bxe7 Qxe7 1/2-1/2`,
  }),
  buildPresetAgent({
    id: "preset-club",
    level: "club",
    aggression: 0.56,
    tradeTendency: 0.52,
    tacticalSharpness: 0.58,
    castlingBias: { kingsideRate: 0.75, queensideRate: 0.12, uncastledRate: 0.13 },
    averageGameLength: 36,
    styleLabel: "Solid Positional",
    scoutingSummary:
      "Follows principled Ruy Lopez, Queen's Gambit, and Sicilian lines while avoiding glaring one-move tactical blunders.",
    pgnRepertoire: `[White "Club"][Black "Sparring"][ECO "C84"][Opening "Ruy Lopez: Closed"][Result "1-0"]
1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 1-0

[White "Club"][Black "Sparring"][ECO "D37"][Opening "Queen's Gambit Declined"][Result "1-0"]
1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Nf3 Be7 5. Bf4 O-O 6. e3 c5 7. dxc5 Bxc5 1-0

[White "Sparring"][Black "Club"][ECO "B90"][Opening "Sicilian Defense: Najdorf"][Result "0-1"]
1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 6. Be3 e5 7. Nb3 Be6 0-1

[White "Sparring"][Black "Club"][ECO "B12"][Opening "Caro-Kann Defense"][Result "1/2-1/2"]
1. e4 c6 2. d4 d5 3. e5 Bf5 4. Nf3 e6 5. Be2 c5 6. Be3 cxd4 7. Nxd4 Ne7 1/2-1/2`,
  }),
  buildPresetAgent({
    id: "preset-master",
    level: "strong",
    aggression: 0.64,
    tradeTendency: 0.55,
    tacticalSharpness: 0.7,
    castlingBias: { kingsideRate: 0.78, queensideRate: 0.16, uncastledRate: 0.06 },
    averageGameLength: 42,
    styleLabel: "Sharp Attacker",
    scoutingSummary:
      "Plays deep main-line theory with high tactical precision, punishing loose pawns and uncastled kings immediately.",
    pgnRepertoire: `[White "Strong"][Black "Sparring"][ECO "C88"][Opening "Ruy Lopez: Closed"][Result "1-0"]
1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 O-O 8. h3 Bb7 9. d3 d6 1-0

[White "Strong"][Black "Sparring"][ECO "D45"][Opening "Semi-Slav Defense"][Result "1-0"]
1. d4 d5 2. c4 c6 3. Nf3 Nf6 4. Nc3 e6 5. e3 Nbd7 6. Qc2 Bd6 7. Bd3 O-O 8. O-O dxc4 9. Bxc4 b5 1-0

[White "Sparring"][Black "Strong"][ECO "B90"][Opening "Sicilian Defense: Najdorf"][Result "0-1"]
1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 6. Bg5 e6 7. f4 Be7 8. Qf3 Qc7 9. O-O-O Nbd7 0-1

[White "Sparring"][Black "Strong"][ECO "E97"][Opening "King's Indian Defense"][Result "0-1"]
1. d4 Nf6 2. c4 g6 3. Nc3 Bg7 4. e4 d6 5. Nf3 O-O 6. Be2 e5 7. O-O Nc6 8. d5 Ne7 0-1`,
  }),
];

/**
 * Two packs of real historical games, five each. Every game score was checked
 * move by move on 25.11.2026 against public sources: Wikipedia ("Opera Game",
 * "Paul Morphy", "World Chess Championship 1921"), Lichess studies and the
 * PgnMentor collections (mirrored at github.com/rozim/ChessData). Site and
 * date are as those sources give them ("??" where they give none). Three
 * games of an earlier pack were not real (a Morphy game spliced from
 * Anderssen–Zukertort 1869, and two "1921" Capablanca wins that match no
 * game of the match) and were replaced by the real games named in their tags.
 */
export const CURATED_OFFLINE_PGN_PACKS: ReadonlyArray<{
  id: string;
  label: string;
  playerName: string;
  pgn: string;
}> = [
  {
    id: "curated-morphy-1858",
    label: "Paul Morphy — Sharp Attacker (1857–1863)",
    playerName: "Paul Morphy",
    pgn: `[Event "Paris Opera"]
[Site "Paris FRA"]
[Date "1858.??.??"]
[White "Paul Morphy"]
[Black "Duke Karl / Count Isouard"]
[ECO "C41"]
[Opening "Philidor Defense"]
[Result "1-0"]

1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7 8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7 Rxd7 14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ Nxb8 17. Rd8# 1-0

[Event "First American Chess Congress"]
[Site "New York, NY USA"]
[Date "1857.11.??"]
[Round "4.6"]
[White "Louis Paulsen"]
[Black "Paul Morphy"]
[ECO "C48"]
[Opening "Four Knights Game"]
[Result "0-1"]

1. e4 e5 2. Nf3 Nc6 3. Nc3 Nf6 4. Bb5 Bc5 5. O-O O-O 6. Nxe5 Re8 7. Nxc6 dxc6 8. Bc4 b5 9. Be2 Nxe4 10. Nxe4 Rxe4 11. Bf3 Re6 12. c3 Qd3 13. b4 Bb6 14. a4 bxa4 15. Qxa4 Bd7 16. Ra2 Rae8 17. Qa6 Qxf3 18. gxf3 Rg6+ 19. Kh1 Bh3 20. Rd1 Bg2+ 21. Kg1 Bxf3+ 22. Kf1 Bg2+ 23. Kg1 Bh3+ 24. Kh1 Bxf2 25. Qf1 Bxf1 26. Rxf1 Re2 27. Ra1 Rh6 28. d4 Be3 0-1

[Event "Morphy - Anderssen Match"]
[Site "Paris FRA"]
[Date "1858.12.??"]
[Round "9"]
[White "Paul Morphy"]
[Black "Adolf Anderssen"]
[ECO "B44"]
[Opening "Sicilian Defense"]
[Result "1-0"]

1. e4 c5 2. d4 cxd4 3. Nf3 Nc6 4. Nxd4 e6 5. Nb5 d6 6. Bf4 e5 7. Be3 f5 8. N1c3 f4 9. Nd5 fxe3 10. Nbc7+ Kf7 11. Qf3+ Nf6 12. Bc4 Nd4 13. Nxf6+ d5 14. Bxd5+ Kg6 15. Qh5+ Kxf6 16. fxe3 Nxc2+ 17. Ke2 1-0

[Event "London casual"]
[Site "London ENG"]
[Date "1858.??.??"]
[White "Henry Bird"]
[Black "Paul Morphy"]
[ECO "C41"]
[Opening "Philidor Defense: Countergambit"]
[Result "0-1"]

1. e4 e5 2. Nf3 d6 3. d4 f5 4. Nc3 fxe4 5. Nxe4 d5 6. Ng3 e4 7. Ne5 Nf6 8. Bg5 Bd6 9. Nh5 O-O 10. Qd2 Qe8 11. g4 Nxg4 12. Nxg4 Qxh5 13. Ne5 Nc6 14. Be2 Qh3 15. Nxc6 bxc6 16. Be3 Rb8 17. O-O-O Rxf2 18. Bxf2 Qa3 19. c3 Qxa2 20. b4 Qa1+ 21. Kc2 Qa4+ 22. Kb2 Bxb4 23. cxb4 Rxb4+ 24. Qxb4 Qxb4+ 25. Kc2 e3 26. Bxe3 Bf5+ 27. Rd3 Qc4+ 28. Kd2 Qa2+ 29. Kd1 Qb1+ 0-1

[Event "Paris"]
[Site "Paris FRA"]
[Date "1863.??.??"]
[White "Paul Morphy"]
[Black "Jules Arnous de Riviere"]
[ECO "C51"]
[Opening "Evans Gambit"]
[Result "1-0"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. b4 Bxb4 5. c3 Bc5 6. O-O d6 7. d4 exd4 8. cxd4 Bb6 9. Nc3 Qf6 10. Nd5 Qg6 11. Nf4 Qf6 12. e5 dxe5 13. dxe5 Qf5 14. e6 f6 15. Nh4 Qc5 16. Be3 Qg5 17. Nf3 Qa5 18. Bxb6 Qxb6 19. Nd5 Qa5 20. Nd2 Nd4 21. Nb3 Nxb3 22. axb3 Qc5 23. Qh5+ Kd8 24. Rad1 1-0`,
  },
  {
    id: "curated-capablanca-1921",
    label: "Capablanca — Endgame Stylist (1914–1924)",
    playerName: "Jose Raul Capablanca",
    pgn: `[Event "World Championship 1921"]
[Site "Havana CUB"]
[Date "1921.??.??"]
[Round "11"]
[White "Jose Raul Capablanca"]
[Black "Emanuel Lasker"]
[ECO "D64"]
[Opening "Queen's Gambit Declined"]
[Result "1-0"]

1. d4 d5 2. Nf3 e6 3. c4 Nf6 4. Bg5 Nbd7 5. e3 Be7 6. Nc3 O-O 7. Rc1 Re8 8. Qc2 c6 9. Bd3 dxc4 10. Bxc4 Nd5 11. Bxe7 Rxe7 12. O-O Nf8 13. Rfd1 Bd7 14. e4 Nb6 15. Bf1 Rc8 16. b4 Be8 17. Qb3 Rec7 18. a4 Ng6 19. a5 Nd7 20. e5 b6 21. Ne4 Rb8 22. Qc3 Nf4 23. Nd6 Nd5 24. Qa3 f6 25. Nxe8 Qxe8 26. exf6 gxf6 27. b5 Rbc8 28. bxc6 Rxc6 29. Rxc6 Rxc6 30. axb6 axb6 31. Re1 Qc8 32. Nd2 Nf8 33. Ne4 Qd8 34. h4 Rc7 35. Qb3 Rg7 36. g3 Ra7 37. Bc4 Ra5 38. Nc3 Nxc3 39. Qxc3 Kf7 40. Qe3 Qd6 41. Qe4 Ra4 42. Qb7+ Kg6 43. Qc8 Qb4 44. Rc1 Qe7 45. Bd3+ Kh6 46. Rc7 Ra1+ 47. Kg2 Qd6 48. Qxf8+ 1-0

[Event "World Championship 1921"]
[Site "Havana CUB"]
[Date "1921.??.??"]
[Round "10"]
[White "Emanuel Lasker"]
[Black "Jose Raul Capablanca"]
[ECO "D61"]
[Opening "Queen's Gambit Declined"]
[Result "0-1"]

1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Bg5 Be7 5. e3 O-O 6. Nf3 Nbd7 7. Qc2 c5 8. Rd1 Qa5 9. Bd3 h6 10. Bh4 cxd4 11. exd4 dxc4 12. Bxc4 Nb6 13. Bb3 Bd7 14. O-O Rac8 15. Ne5 Bb5 16. Rfe1 Nbd5 17. Bxd5 Nxd5 18. Bxe7 Nxe7 19. Qb3 Bc6 20. Nxc6 bxc6 21. Re5 Qb6 22. Qc2 Rfd8 23. Ne2 Rd5 24. Rxd5 cxd5 25. Qd2 Nf5 26. b3 h5 27. h3 h4 28. Qd3 Rc6 29. Kf1 g6 30. Qb1 Qb4 31. Kg1 a5 32. Qb2 a4 33. Qd2 Qxd2 34. Rxd2 axb3 35. axb3 Rb6 36. Rd3 Ra6 37. g4 hxg3 38. fxg3 Ra2 39. Nc3 Rc2 40. Nd1 Ne7 41. Nc3 Rc1+ 42. Kf2 Nc6 43. Nd1 Rb1 44. Ke2 Rxb3 45. Ke3 Rb4 46. Nc3 Ne7 47. Ne2 Nf5+ 48. Kf2 g5 49. g4 Nd6 50. Ng1 Ne4+ 51. Kf1 Rb1+ 52. Kg2 Rb2+ 53. Kf1 Rf2+ 54. Ke1 Ra2 55. Kf1 Kg7 56. Re3 Kg6 57. Rd3 f6 58. Re3 Kf7 59. Rd3 Ke7 60. Re3 Kd6 61. Rd3 Rf2+ 62. Ke1 Rg2 63. Kf1 Ra2 64. Re3 e5 65. Rd3 exd4 66. Rxd4 Kc5 67. Rd1 d4 68. Rc1+ Kd5 0-1

[Event "New York"]
[Site "New York, NY USA"]
[Date "1924.??.??"]
[White "Jose Raul Capablanca"]
[Black "Savielly Tartakower"]
[ECO "A85"]
[Opening "Dutch Defense"]
[Result "1-0"]

1. d4 e6 2. Nf3 f5 3. c4 Nf6 4. Bg5 Be7 5. Nc3 O-O 6. e3 b6 7. Bd3 Bb7 8. O-O Qe8 9. Qe2 Ne4 10. Bxe7 Nxc3 11. bxc3 Qxe7 12. a4 Bxf3 13. Qxf3 Nc6 14. Rfb1 Rae8 15. Qh3 Rf6 16. f4 Na5 17. Qf3 d6 18. Re1 Qd7 19. e4 fxe4 20. Qxe4 g6 21. g3 Kf8 22. Kg2 Rf7 23. h4 d5 24. cxd5 exd5 25. Qxe8+ Qxe8 26. Rxe8+ Kxe8 27. h5 Rf6 28. hxg6 hxg6 29. Rh1 Kf8 30. Rh7 Rc6 31. g4 Nc4 32. g5 Ne3+ 33. Kf3 Nf5 34. Bxf5 gxf5 35. Kg3 Rxc3+ 36. Kh4 Rf3 37. g6 Rxf4+ 38. Kg5 Re4 39. Kf6 Kg8 40. Rg7+ Kh8 41. Rxc7 Re8 42. Kxf5 Re4 43. Kf6 Rf4+ 44. Ke5 Rg4 45. g7+ Kg8 46. Rxa7 Rg1 47. Kxd5 Rc1 48. Kd6 Rc2 49. d5 Rc1 50. Rc7 Ra1 51. Kc6 Rxa4 52. d6 1-0

[Event "Moscow exhibition"]
[Site "Moscow RUS"]
[Date "1914.02.04"]
[White "Ossip Bernstein"]
[Black "Jose Raul Capablanca"]
[ECO "D63"]
[Opening "Queen's Gambit Declined"]
[Result "0-1"]

1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Nf3 Be7 5. Bg5 O-O 6. e3 Nbd7 7. Rc1 b6 8. cxd5 exd5 9. Qa4 Bb7 10. Ba6 Bxa6 11. Qxa6 c5 12. Bxf6 Nxf6 13. dxc5 bxc5 14. O-O Qb6 15. Qe2 c4 16. Rfd1 Rfd8 17. Nd4 Bb4 18. b3 Rac8 19. bxc4 dxc4 20. Rc2 Bxc3 21. Rxc3 Nd5 22. Rc2 c3 23. Rdc1 Rc5 24. Nb3 Rc6 25. Nd4 Rc7 26. Nb5 Rc5 27. Nxc3 Nxc3 28. Rxc3 Rxc3 29. Rxc3 Qb2 0-1

[Event "World Championship 1921"]
[Site "Havana CUB"]
[Date "1921.??.??"]
[Round "14"]
[White "Emanuel Lasker"]
[Black "Jose Raul Capablanca"]
[ECO "C66"]
[Opening "Ruy Lopez: Berlin Defense"]
[Result "0-1"]

1. e4 e5 2. Nf3 Nc6 3. Bb5 Nf6 4. O-O d6 5. d4 Bd7 6. Nc3 Be7 7. Bxc6 Bxc6 8. Qd3 exd4 9. Nxd4 Bd7 10. Bg5 O-O 11. Rae1 h6 12. Bh4 Nh7 13. Bxe7 Qxe7 14. Nd5 Qd8 15. c4 Re8 16. f4 c6 17. Nc3 Qb6 18. b3 Rad8 19. Kh1 Nf6 20. h3 Bc8 21. Rd1 Re7 22. Rfe1 Rde8 23. Re2 Qa5 24. Rf1 Qh5 25. Kg1 a6 26. Rff2 Qg6 27. Rf3 Qh5 28. f5 Qh4 29. Kh2 Ng4+ 30. Kh1 Ne5 31. Qd2 Nxf3 32. Nxf3 Qf6 33. a4 g6 34. fxg6 fxg6 35. Re3 Bf5 36. Qd3 g5 37. Nd2 Bg6 38. b4 Qe6 39. b5 axb5 40. axb5 Ra8 41. Qb1 Qe5 42. Qe1 Kh7 43. bxc6 bxc6 44. Qg3 Qxg3 45. Rxg3 Ra3 46. Kh2 Rb7 47. c5 dxc5 48. Nc4 Ra1 49. Ne5 Rc1 50. h4 Re7 51. Nxc6 Re6 52. Nd8 gxh4 53. Rd3 Rf6 54. Rd7+ Kh8 55. Nd5 Rff1 56. Kh3 Bxe4 0-1`,
  },
];

export const CURATED_OFFLINE_TWINS: OpponentTwinProfile[] =
  CURATED_OFFLINE_PGN_PACKS.map((pack) => {
    const parsed = parseMultiPgn(pack.pgn, pack.playerName);
    return synthesizeOpponentTwin(parsed.games, pack.playerName, {
      id: pack.id,
      name: pack.label,
      handle: pack.playerName,
      source: "pgn",
      createdAt: 1_700_000_000_000,
      // Historical games carry no ratings; the twins play at the Strong level setting.
      strengthSetting: STRENGTH_LEVELS.strong.setting,
    });
  });

// ---------------------------------------------------------------------------
// Phase 1 & Phase 2: Dirichlet opening book, then the fitted-level move choice (style does not steer it)
// ---------------------------------------------------------------------------

/**
 * "sample" draws a move the way the player might (used in play).
 * "predict" returns the single most likely move from the same distribution (used to
 * measure how often the twin names the move the real player chose).
 */
export type TwinMoveMode = "sample" | "predict";

export interface SelectTwinMoveOptions {
  signal?: AbortSignal;
  priority?: number;
  random?: () => number;
  mode?: TwinMoveMode;
  onPhase?: (
    phase:
      | "checking_opening_book"
      | "running_multipv_search"
      | "running_r9_search"
      | "sampling_style_move",
  ) => void;
}

export interface TwinSearchSettings {
  depth: number;
  /** Move-choice curve for the twin's rating, from the fitted Lichess blitz bands. */
  model: StrengthModelParams;
}

/** Fitted on Lichess blitz games (see strength-fit.json for data, method and checks). */
export const STRENGTH_BANDS: readonly StrengthBandFit[] = strengthFit.bands.map((band) => ({
  ratingCentre: band.ratingCentre,
  s: band.s,
  c: band.c,
  lapse: band.lapse,
}));

/** Depth at which the twin scores every legal move outside its book (the fit used the same). */
export const TWIN_SEARCH_DEPTH = strengthFit.provenance.depth;

/**
 * How the twin chooses outside its opening book: every legal move is scored by Stockfish
 * at a fixed depth (the same on every device, so a benchmark reruns exactly what the
 * app does), then picked with the move-choice curve fitted to Lichess blitz players at
 * the twin's rating. Ratings between fitted centres interpolate; outside the fitted
 * range the nearest band applies.
 */
export function twinSearchSettings(targetElo: number): TwinSearchSettings {
  return {
    depth: TWIN_SEARCH_DEPTH,
    model: interpolateStrengthModel(STRENGTH_BANDS, clamp(targetElo, 600, 2800)),
  };
}

function sampleWeightedIndex(weights: number[], rand: () => number): number {
  const total = weights.reduce((acc, w) => acc + (w > 0 ? w : 0), 0);
  if (total <= 0) return 0;
  let threshold = clamp(rand(), 0, 0.999999999) * total;
  for (let i = 0; i < weights.length; i++) {
    const w = weights[i] > 0 ? weights[i] : 0;
    if (threshold < w) return i;
    threshold -= w;
  }
  return weights.length - 1;
}

/** Index of the largest weight; ties go to the earliest (better-ranked) entry. */
function argmaxIndex(weights: number[]): number {
  let best = 0;
  for (let i = 1; i < weights.length; i++) {
    if (weights[i] > weights[best]) best = i;
  }
  return best;
}

function pickIndex(
  weights: number[],
  mode: TwinMoveMode,
  rand: () => number,
): number {
  return mode === "predict" ? argmaxIndex(weights) : sampleWeightedIndex(weights, rand);
}

function toProbabilities(
  moves: Array<{ uci: string; san: string }>,
  weights: number[],
): TwinMoveProbability[] {
  const positive = weights.map((w) => (w > 0 && Number.isFinite(w) ? w : 0));
  const total = positive.reduce((acc, w) => acc + w, 0);
  return moves
    .map((move, idx) => ({
      uci: move.uci,
      san: move.san,
      probability: total > 0 ? positive[idx] / total : idx === 0 ? 1 : 0,
    }))
    .sort((a, b) => b.probability - a.probability);
}

/**
 * Selects the Opponent Twin's next move:
 * - Phase 1 (ply <= 24): the player's own opening book, keyed by `repetitionKey`.
 * - Phase 2: every legal move scored at a fixed depth, then the move-choice curve fitted
 *   to Lichess blitz players at the twin's rating (Regan & Haworth form, win% loss).
 * Both phases build one probability list; "sample" draws from it, "predict" takes its top move.
 */
export function selectTwinBookMove(
  twin: OpponentTwinProfile,
  fen: string,
  ply: number,
  options: Pick<SelectTwinMoveOptions, "random" | "mode" | "onPhase"> = {},
): TwinMoveDecision | null {
  if (ply > MAX_BOOK_PLY) return null;

  const board = validateBoard(new Chess(fen));
  const legalMoves = board.moves({ verbose: true });
  if (legalMoves.length === 0) return null;

  const legalByUci = new Map<string, Move>();
  for (const move of legalMoves) {
    legalByUci.set(uciOf(move), move);
  }

  options.onPhase?.("checking_opening_book");
  const turn = board.turn();
  const key = repetitionKey(board);
  const book = turn === "w" ? twin.openingBookWhite : twin.openingBookBlack;
  const validEdges = (book[key] ?? []).filter((edge) => legalByUci.has(edge.uci));
  const totalVisits = validEdges.reduce((sum, edge) => sum + edge.count, 0);
  if (totalVisits < MIN_BOOK_SIGHTINGS || validEdges.length === 0) return null;

  const weights = validEdges.map((edge) => {
    const performance =
      (edge.wins + 0.5 * edge.draws - edge.losses) / (edge.count + 2);
    return (edge.count + 0.2) * (1 + 0.12 * performance);
  });
  const mode = options.mode ?? "sample";
  const chosenEdge = validEdges[pickIndex(weights, mode, options.random ?? Math.random)];
  const move = legalByUci.get(chosenEdge.uci)!;
  return {
    uci: uciOf(move),
    san: move.san,
    from: move.from,
    to: move.to,
    ...(move.promotion ? { promotion: move.promotion } : {}),
    source: "opening_book",
    bookCount: chosenEdge.count,
    bookTotal: totalVisits,
    rationale: `Played in ${chosenEdge.count} of ${totalVisits} game${totalVisits === 1 ? "" : "s"}`,
    probabilities: toProbabilities(
      validEdges.map((edge) => ({
        uci: edge.uci,
        san: legalByUci.get(edge.uci)!.san,
      })),
      weights,
    ),
  };
}

export async function selectTwinMove(
  engine: { analyze(options: AnalyzeOptions): Promise<AnalysisResult> },
  queue: Pick<AnalysisQueue, "enqueue"> | null,
  twin: OpponentTwinProfile,
  fen: string,
  ply: number,
  options: SelectTwinMoveOptions = {},
): Promise<TwinMoveDecision> {
  if (options.signal?.aborted) {
    const err = new Error("Twin move selection cancelled");
    err.name = "AbortError";
    throw err;
  }

  const board = validateBoard(new Chess(fen));
  const legalMoves = board.moves({ verbose: true });
  if (legalMoves.length === 0) {
    throw new Error("Cannot select a twin move in a terminal position.");
  }

  const rand = options.random ?? Math.random;
  const mode: TwinMoveMode = options.mode ?? "sample";
  const bookMove = selectTwinBookMove(twin, fen, ply, options);
  if (bookMove) return bookMove;

  const turn = board.turn();
  const legalByUci = new Map<string, Move>();
  for (const m of legalMoves) legalByUci.set(uciOf(m), m);

  // Phase 2: every legal move scored at a fixed depth, then a move-choice curve fitted to
  // Lichess blitz players near the twin's rating (strength-model.ts, strength-fit.json).
  options.onPhase?.("running_multipv_search");
  const settings = twinSearchSettings(twin.style.targetElo);
  const priority = options.priority ?? 100;

  const analyzeParams: AnalyzeOptions = {
    fen: board.fen(),
    multiPv: legalMoves.length,
    depth: settings.depth,
    // Only each line's first move and score are used.
    pvLength: 1,
  };

  const analysis = queue
    ? await queue.enqueue(
        (queuedSignal) =>
          engine.analyze({
            ...analyzeParams,
            signal: queuedSignal,
          }),
        { priority, signal: options.signal },
      )
    : await engine.analyze({
        ...analyzeParams,
        signal: options.signal,
      });

  options.onPhase?.("sampling_style_move");

  const legalCandidates = analysis.candidates.filter((c) => legalByUci.has(c.uci));
  if (legalCandidates.length === 0) {
    throw new Error("The engine returned no legal candidate moves.");
  }
  const candidateLosses = moveLossesWinPercent(
    legalCandidates.map((c) => c.score),
    turn,
  );
  // Best first; ties keep the engine's order, so prediction picks the engine's line.
  const scored = legalCandidates
    .map((candidate, idx) => ({ candidate, loss: candidateLosses[idx], idx }))
    .sort((a, b) => a.loss - b.loss || a.idx - b.idx);
  const losses = scored.map((item) => item.loss);
  const weights = strengthModelProbabilities(losses, settings.model);
  const chosenIdx = pickIndex(weights, mode, rand);
  const chosen = scored[chosenIdx].candidate;
  const legalMove = legalByUci.get(chosen.uci)!;
  const lossChosen = losses[chosenIdx];

  const rationale =
    lossChosen === 0
      ? "The strongest move here"
      : lossChosen >= BLUNDER_WIN_PERCENT_LOSS
        ? "A big mistake, as players at this level sometimes make"
        : "A natural move for this level, not the strongest";

  return {
    uci: uciOf(legalMove),
    san: legalMove.san,
    from: legalMove.from,
    to: legalMove.to,
    ...(legalMove.promotion ? { promotion: legalMove.promotion } : {}),
    source: "style_multipv",
    rationale,
    evalBefore: analysis.bestMove.score,
    candidatesConsidered: scored.length,
    probabilities: toProbabilities(
      scored.map((item) => ({
        uci: item.candidate.uci,
        san: legalByUci.get(item.candidate.uci)!.san,
      })),
      weights,
    ),
  };
}

/**
 * Compacts an Opponent Twin's opening book to at most `maxPositions` total
 * positions (keeping highest-frequency positions across White and Black)
 * so Firestore documents stay compact (< 100 KB).
 */
export function trimOpeningBookForSync(
  twin: OpponentTwinProfile,
  maxPositions = 120,
): OpponentTwinProfile {
  const entries: Array<{
    color: "w" | "b";
    key: string;
    edges: OpeningBookEdge[];
    totalCount: number;
  }> = [];

  for (const [key, edges] of Object.entries(twin.openingBookWhite)) {
    const trimmedEdges = [...edges]
      .sort((a, b) => b.count - a.count || b.wins - a.wins)
      .slice(0, 8);
    const totalCount = trimmedEdges.reduce((sum, e) => sum + e.count, 0);
    entries.push({ color: "w", key, edges: trimmedEdges, totalCount });
  }
  for (const [key, edges] of Object.entries(twin.openingBookBlack)) {
    const trimmedEdges = [...edges]
      .sort((a, b) => b.count - a.count || b.wins - a.wins)
      .slice(0, 8);
    const totalCount = trimmedEdges.reduce((sum, e) => sum + e.count, 0);
    entries.push({ color: "b", key, edges: trimmedEdges, totalCount });
  }

  entries.sort(
    (a, b) => b.totalCount - a.totalCount || a.key.localeCompare(b.key),
  );

  const kept = entries.slice(0, Math.max(0, maxPositions));
  const openingBookWhite: Record<string, OpeningBookEdge[]> = {};
  const openingBookBlack: Record<string, OpeningBookEdge[]> = {};
  for (const entry of kept) {
    if (entry.color === "w") {
      openingBookWhite[entry.key] = entry.edges;
    } else {
      openingBookBlack[entry.key] = entry.edges;
    }
  }

  return {
    ...twin,
    openingBookWhite,
    openingBookBlack,
  };
}
