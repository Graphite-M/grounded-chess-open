import { Chess, DEFAULT_POSITION, type Square } from "chess.js";
import type {
  AutomaticOutcome,
  BoardSnapshot,
  DescribedMove,
  TriptychStep,
} from "./types.js";

export interface EnginePosition {
  fen: string;
  moves: string[];
}

export interface PvContext {
  fen: string;
  repetitions: Map<string, number>;
}

export interface AcceptSnapshotOptions {
  rejectAutomaticTerminalPrefix?: boolean;
  preserveHistory?: boolean;
  historyBinding?: EnginePosition | null;
}

export const placementOf = (fen: string): string => fen.split(" ")[0] ?? "";

export const uciOf = (move: {
  from: string;
  to: string;
  promotion?: string | null;
}): string => move.from + move.to + (move.promotion ?? "");

export function parseUciMove(uci: string): {
  from: string;
  to: string;
  promotion?: string;
} {
  const cleaned = uci.trim().toLowerCase();
  if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(cleaned)) {
    throw new Error(`Invalid UCI move: "${uci}".`);
  }
  return cleaned.length === 5
    ? {
        from: cleaned.slice(0, 2),
        to: cleaned.slice(2, 4),
        promotion: cleaned[4],
      }
    : { from: cleaned.slice(0, 2), to: cleaned.slice(2, 4) };
}

/**
 * Fast synchronous deterministic 64-bit FNV-1a hash (16 hex characters).
 * Pure JavaScript — zero Node crypto dependencies, safe in browser & workers.
 */
export function hashPosition(fen: string): string {
  const normalized = fen.trim().replace(/\s+/g, " ");
  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;
  for (let i = 0; i < normalized.length; i++) {
    const code = normalized.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code ^ (i & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, "0");
  const part2 = (h2 >>> 0).toString(16).padStart(8, "0");
  return `${part1}${part2}`;
}

export function validateBoard(
  board: Chess,
  { validateTurn = true }: { validateTurn?: boolean } = {},
): Chess {
  const kings: Record<"w" | "b", Square[]> = { w: [], b: [] };
  for (const rank of "12345678") {
    for (const file of "abcdefgh") {
      const square = `${file}${rank}` as Square;
      const piece = board.get(square);
      if (piece?.type === "k") {
        kings[piece.color].push(square);
      }
      if (piece?.type === "p" && (rank === "1" || rank === "8")) {
        throw new Error("Invalid position: pawn on the first or eighth rank.");
      }
    }
  }
  if (kings.w.length !== 1 || kings.b.length !== 1) {
    throw new Error("Invalid position: each side must have exactly one king.");
  }
  const [wk, bk] = [kings.w[0], kings.b[0]].map((square) => [
    square.charCodeAt(0),
    Number(square[1]),
  ]);
  if (Math.abs(wk[0] - bk[0]) <= 1 && Math.abs(wk[1] - bk[1]) <= 1) {
    throw new Error("Invalid position: kings cannot stand adjacent to each other.");
  }

  const fields = board.fen().split(" ");
  if (validateTurn) {
    const oppositeToMove = new Chess(
      [
        fields[0],
        fields[1] === "w" ? "b" : "w",
        fields[2],
        "-",
        fields[4],
        fields[5],
      ].join(" "),
    );
    if (oppositeToMove.isCheck()) {
      throw new Error(
        "Invalid position: the side not to move cannot be in check.",
      );
    }
  }

  const castling = fields[2] ?? "-";
  const required: Record<
    string,
    [Square, "w" | "b", "k", Square, "w" | "b", "r"]
  > = {
    K: ["e1", "w", "k", "h1", "w", "r"],
    Q: ["e1", "w", "k", "a1", "w", "r"],
    k: ["e8", "b", "k", "h8", "b", "r"],
    q: ["e8", "b", "k", "a8", "b", "r"],
  };
  for (const right of castling === "-" ? [] : castling) {
    const spec = required[right];
    if (!spec) {
      throw new Error("Invalid position: castling rights do not match pieces.");
    }
    const [kingSq, kingColor, kingType, rookSq, rookColor, rookType] = spec;
    const kingPiece = board.get(kingSq);
    const rookPiece = board.get(rookSq);
    if (
      kingPiece?.color !== kingColor ||
      kingPiece?.type !== kingType ||
      rookPiece?.color !== rookColor ||
      rookPiece?.type !== rookType
    ) {
      throw new Error("Invalid position: castling rights do not match pieces.");
    }
  }

  const enPassant = fields[3] ?? "-";
  if (enPassant !== "-") {
    const expectedRank = board.turn() === "w" ? "6" : "3";
    const capturedRank = board.turn() === "w" ? "5" : "4";
    const originRank = board.turn() === "w" ? "7" : "2";
    const file = enPassant[0];
    const captured = board.get(`${file}${capturedRank}` as Square);
    const epSquare = enPassant as Square;
    const originSquare = `${file}${originRank}` as Square;
    if (
      enPassant.length !== 2 ||
      enPassant[1] !== expectedRank ||
      board.get(epSquare) ||
      captured?.type !== "p" ||
      captured.color === board.turn() ||
      board.get(originSquare)
    ) {
      throw new Error(
        "Invalid position: en passant square does not match a valid double pawn push.",
      );
    }
  }

  return board;
}

export function enginePosition(board: Chess): EnginePosition {
  const history = board.history({ verbose: true });
  return {
    fen: history[0]?.before ?? board.fen(),
    moves: history.map(uciOf),
  };
}

export function repetitionKey(position: string | Chess): string {
  const fen = typeof position === "string" ? position : position.fen();
  const fields = fen.split(" ");
  if (fields[3] !== "-") {
    const board = typeof position === "string" ? new Chess(fen) : position;
    if (!board.moves({ verbose: true }).some((move) => move.flags.includes("e"))) {
      fields[3] = "-";
    }
  }
  return fields.slice(0, 4).join(" ");
}

export function pvContext(board: Chess): PvContext {
  const history = board.history({ verbose: true });
  const positions = [
    history[0]?.before ?? board.fen(),
    ...history.map((move) => move.after),
  ];
  const repetitions = new Map<string, number>();
  for (const fen of positions) {
    const key = repetitionKey(fen);
    repetitions.set(key, (repetitions.get(key) ?? 0) + 1);
  }
  return { fen: board.fen(), repetitions };
}

export function repetitionCount(board: Chess): number {
  return pvContext(board).repetitions.get(repetitionKey(board)) ?? 0;
}

export function automaticOutcome(
  board: Chess,
  { knownRepetitions }: { knownRepetitions?: number } = {},
): AutomaticOutcome | null {
  if (board.isCheckmate()) {
    return {
      result: board.turn() === "w" ? "0-1" : "1-0",
      reason: "checkmate",
      label: "Checkmate",
      scope: "current-position",
    };
  }
  if (board.isStalemate()) {
    return {
      result: "1/2-1/2",
      reason: "stalemate",
      label: "Stalemate",
      scope: "current-position",
    };
  }
  if (board.isInsufficientMaterial()) {
    return {
      result: "1/2-1/2",
      reason: "insufficient-material",
      label: "Insufficient material",
      scope: "current-position",
    };
  }
  if (Number(board.fen().split(" ")[4]) >= 150) {
    return {
      result: "1/2-1/2",
      reason: "seventy-five-moves",
      label: "75-move rule",
      scope: "current-position",
    };
  }
  if ((knownRepetitions ?? repetitionCount(board)) >= 5) {
    return {
      result: "1/2-1/2",
      reason: "fivefold-repetition",
      label: "Fivefold repetition",
      scope: "known-history",
    };
  }
  return null;
}

export function describeGame(board: Chess): string | null {
  const automatic = automaticOutcome(board);
  if (automatic) return automatic.label;
  if (repetitionCount(board) >= 3) return "Threefold repetition";
  if (board.isDrawByFiftyMoves()) return "50-move rule";
  return null;
}

export function positionFromText(text: string): Chess {
  if (typeof text !== "string" || text.length > 100_000) {
    throw new Error("Invalid position input.");
  }
  const value = text.trim();
  if (!value) {
    throw new Error("Provide a FEN or PGN string.");
  }
  if (/^[prnbqkPRNBQK1-8/]+\s+[wb]\s/.test(value)) {
    return validateBoard(new Chess(value));
  }
  const board = new Chess();
  board.loadPgn(value);
  return validateBoard(board);
}

function samePlacement(board: Chess, placement: string): boolean {
  return placementOf(board.fen()) === placement;
}

export function compatibleHistory(
  left: EnginePosition,
  right: EnginePosition,
): boolean {
  const limit = Math.min(left.moves.length, right.moves.length);
  return (
    left.fen === right.fen &&
    left.moves.slice(0, limit).every((move, index) => move === right.moves[index])
  );
}

export class PositionTracker {
  board: Chess | null = null;
  method: string | null = null;

  reset(): void {
    this.board = null;
    this.method = null;
  }

  seed(text: string): Chess {
    this.board = positionFromText(text);
    this.method = "Loaded position";
    return this.board;
  }

  accept(
    snapshot: Partial<BoardSnapshot> | null | undefined,
    {
      rejectAutomaticTerminalPrefix = false,
      preserveHistory = false,
      historyBinding = null,
    }: AcceptSnapshotOptions = {},
  ): Chess {
    const retained =
      historyBinding ??
      (preserveHistory && this.board ? enginePosition(this.board) : null);

    const placement = snapshot?.placement;
    if (
      typeof placement !== "string" ||
      placement.length > 80 ||
      !/^[prnbqkPRNBQK1-8/]+$/.test(placement)
    ) {
      throw new Error("Unable to read board placement.");
    }

    // Validate ranks, kings, and pawn placement before reconstructing state.
    validateBoard(new Chess(`${placement} w - - 0 1`), { validateTurn: false });

    let fenCandidate: Chess | null = null;
    if (snapshot?.fen != null) {
      if (typeof snapshot.fen !== "string" || snapshot.fen.length > 160) {
        throw new Error("Invalid FEN reported by page.");
      }
      fenCandidate = validateBoard(new Chess(snapshot.fen));
      if (!samePlacement(fenCandidate, placement)) {
        throw new Error("Position FEN and board placement differ.");
      }
    }

    if (
      snapshot?.historyComplete === true &&
      (!Array.isArray(snapshot.moves) || snapshot.moves.length > 2048)
    ) {
      throw new Error("Full move history is invalid. Wait for synchronization.");
    }
    if (snapshot?.selectedPly != null && !Number.isInteger(snapshot.selectedPly)) {
      throw new Error("Selected ply index is invalid.");
    }
    if (
      snapshot?.startFen != null &&
      (typeof snapshot.startFen !== "string" || snapshot.startFen.length > 160)
    ) {
      throw new Error("Invalid starting FEN reported by page.");
    }

    if (snapshot?.historyComplete === true && Array.isArray(snapshot.moves)) {
      const target =
        typeof snapshot.selectedPly === "number" &&
        Number.isInteger(snapshot.selectedPly)
          ? snapshot.selectedPly
          : snapshot.moves.length;
      if (target < 0 || target > snapshot.moves.length) {
        throw new Error("Selected ply is outside the move history.");
      }
      const start =
        typeof snapshot.startFen === "string" ? snapshot.startFen : undefined;
      try {
        const fullLine = validateBoard(new Chess(start));
        for (const move of snapshot.moves) {
          if (typeof move !== "string" || move.length > 24) {
            throw new Error("Invalid move token.");
          }
          if (rejectAutomaticTerminalPrefix && automaticOutcome(fullLine)) {
            throw new Error("History continues after an automatic result.");
          }
          fullLine.move(move);
        }
        if (
          preserveHistory &&
          retained &&
          !compatibleHistory(retained, enginePosition(fullLine))
        ) {
          throw new Error(
            "Move history or starting position differs from retained game.",
          );
        }
        const candidate = validateBoard(new Chess(start));
        for (const move of snapshot.moves.slice(0, target)) {
          candidate.move(move);
        }
        if (!samePlacement(candidate, placement)) {
          throw new Error("Board placement and move history differ.");
        }
        if (fenCandidate && candidate.fen() !== fenCandidate.fen()) {
          throw new Error("FEN and move history differ.");
        }
        this.board = candidate;
        this.method = "Move history";
        return candidate;
      } catch (error) {
        if (error instanceof Error && error.message.includes("differ")) {
          throw error;
        }
        throw new Error("Full move history is invalid. Wait for synchronization.");
      }
    }

    if (preserveHistory && retained) {
      if (!this.board || !compatibleHistory(retained, enginePosition(this.board))) {
        throw new Error("Missing full history for this position. Wait for sync.");
      }
      if (
        fenCandidate
          ? this.board.fen() === fenCandidate.fen()
          : samePlacement(this.board, placement)
      ) {
        return this.board;
      }
      if (rejectAutomaticTerminalPrefix && automaticOutcome(this.board)) {
        throw new Error("Game has already ended. Wait for full history.");
      }
      const previous = enginePosition(this.board);
      const candidate = new Chess(previous.fen);
      for (const uci of previous.moves) {
        candidate.move(parseUciMove(uci));
      }
      const matches: string[] = [];
      for (const move of candidate.moves({ verbose: true })) {
        candidate.move(move);
        const matchesBoard = fenCandidate
          ? candidate.fen() === fenCandidate.fen()
          : samePlacement(candidate, placement);
        if (
          matchesBoard &&
          compatibleHistory(retained, enginePosition(candidate))
        ) {
          matches.push(uciOf(move));
        }
        candidate.undo();
      }
      if (matches.length !== 1) {
        throw new Error("Missing full history for this position. Wait for sync.");
      }
      candidate.move(parseUciMove(matches[0]));
      this.board = candidate;
      this.method = "Legal move tracking";
      return candidate;
    }

    if (fenCandidate) {
      if (this.board?.fen() === fenCandidate.fen()) return this.board;
      if (this.board) {
        const candidates: string[] = [];
        for (const move of this.board.moves({ verbose: true })) {
          this.board.move(move);
          if (this.board.fen() === fenCandidate.fen()) {
            candidates.push(uciOf(move));
          }
          this.board.undo();
        }
        if (candidates.length === 1) {
          this.board.move(parseUciMove(candidates[0]));
          this.method = "Legal move tracking";
          return this.board;
        }
      }
      this.board = fenCandidate;
      this.method = "Page FEN";
      return fenCandidate;
    }

    if (placement === placementOf(DEFAULT_POSITION) && !this.board) {
      this.board = new Chess();
      this.method = "Initial position";
      return this.board;
    }
    if (this.board && samePlacement(this.board, placement)) {
      return this.board;
    }

    if (this.board) {
      const candidates: string[] = [];
      for (const move of this.board.moves({ verbose: true })) {
        this.board.move(move);
        if (samePlacement(this.board, placement)) {
          candidates.push(uciOf(move));
        }
        this.board.undo();
      }
      if (candidates.length === 1) {
        this.board.move(parseUciMove(candidates[0]));
        this.method = "Legal move tracking";
        return this.board;
      }
    }

    throw new Error(
      "Missing full move history. Import a position or connect before the first move.",
    );
  }
}

export function describePV(
  fen: string,
  moves: string[],
  context: PvContext | null = null,
): DescribedMove[] {
  const board = new Chess(fen);
  const history =
    context?.fen === fen && context.repetitions instanceof Map
      ? context
      : pvContext(board);
  const branch = new Map<string, number>();
  const outcome = (): AutomaticOutcome | null => {
    const key = repetitionKey(board);
    return automaticOutcome(board, {
      knownRepetitions:
        (history.repetitions.get(key) ?? 0) + (branch.get(key) ?? 0),
    });
  };
  const result: DescribedMove[] = [];
  if (outcome()) return result;

  for (const rawUci of moves.slice(0, 12)) {
    try {
      const parsed = parseUciMove(rawUci);
      const move = board.move(parsed);
      result.push({
        san: move.san,
        uci: uciOf(move),
        from: move.from,
        to: move.to,
        color: move.color,
        piece: move.piece,
        promotion: move.promotion ?? null,
        after: board.fen(),
      });
      const key = repetitionKey(board);
      branch.set(key, (branch.get(key) ?? 0) + 1);
      if (outcome()) break;
    } catch {
      break;
    }
  }
  return result;
}

const TRIPTYCH_ROLES: ReadonlyArray<{
  role: TriptychStep["role"];
  label: string;
  conditional: boolean;
}> = [
  { role: "your_move", label: "Recommended Move", conditional: false },
  { role: "opponent_reply", label: "Expected Reply", conditional: true },
  { role: "continuation", label: "Follow-Up", conditional: true },
];

export function buildTriptychSteps(
  fen: string,
  pvUci: string[],
): TriptychStep[] {
  const described = describePV(fen, pvUci.slice(0, 3));
  return described.slice(0, 3).map((step, index) => {
    const meta = TRIPTYCH_ROLES[index];
    return {
      role: meta.role,
      label: meta.label,
      uci: step.uci,
      san: step.san,
      from: step.from,
      to: step.to,
      fenAfter: step.after,
      conditional: meta.conditional,
    };
  });
}
