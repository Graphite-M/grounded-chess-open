import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Chess, type Move, type PieceSymbol, type Square } from "chess.js";
import { X } from "lucide-react";
import { type EngineScore } from "@grounded-chess/chess-core";
import { ChessPiece, pieceLabel } from "./ChessPiece";
import { scoreHelp } from "../help/helpText";

export interface BoardArrow {
  from: string;
  to: string;
  kind: "provisional" | "confirmed" | "counterfactual" | "hint";
}

export type SquareHighlightKind = "hint" | "correct" | "wrong" | "selected";

export interface ChessBoardProps {
  fen: string;
  orientation?: "w" | "b";
  interactive?: boolean;
  onMove?: (move: {
    from: string;
    to: string;
    promotion?: string;
  }) => boolean | void;
  lastMove?: { from: string; to: string } | null;
  arrows?: BoardArrow[];
  highlightSquares?: Record<string, SquareHighlightKind>;
  evalScore?: EngineScore | null;
  showEvalBar?: boolean;
  compact?: boolean;
  /** Training feedback: emerald border flash (correct) or red flash + shake (wrong). */
  bezelFlash?: "correct" | "wrong" | null;
  /** Optional toolbar fused directly under the board frame (same width). */
  footer?: ReactNode;
  className?: string;
}

const FILES = ["a", "b", "c", "d", "e", "f", "g", "h"] as const;
const RANKS = ["8", "7", "6", "5", "4", "3", "2", "1"] as const;

/** Board coordinate system for the overlay SVG: 800×800, 100 units per square. */
function squareToCoords(
  square: string,
  orientation: "w" | "b",
): { x: number; y: number } | null {
  if (square.length < 2) return null;
  const fileIdx = FILES.indexOf(square[0] as (typeof FILES)[number]);
  const rankIdx = RANKS.indexOf(square[1] as (typeof RANKS)[number]);
  if (fileIdx < 0 || rankIdx < 0) return null;

  const col = orientation === "w" ? fileIdx : 7 - fileIdx;
  const row = orientation === "w" ? rankIdx : 7 - rankIdx;
  return { x: col * 100 + 50, y: row * 100 + 50 };
}

function evalBarWhitePercent(score: EngineScore | null | undefined): number {
  if (!score) return 50;
  if (score.type === "mate") {
    return score.value >= 0 ? 96 : 4;
  }
  return Math.max(4, Math.min(96, 50 + 46 * Math.tanh(score.value / 500)));
}

function formatCompactEval(score: EngineScore | null | undefined): string {
  if (!score) return "0.0";
  if (score.type === "mate") {
    return score.value >= 0 ? `M${score.value}` : `-M${Math.abs(score.value)}`;
  }
  const pawns = score.value / 100;
  if (Math.abs(pawns) >= 10) {
    return `${pawns >= 0 ? "+" : "-"}${Math.round(Math.abs(pawns))}`;
  }
  if (Math.abs(pawns) < 0.05) return "0.0";
  return `${pawns >= 0 ? "+" : "-"}${Math.abs(pawns).toFixed(1)}`;
}

function formatEvalTooltip(score: EngineScore | null | undefined): string {
  if (!score) return "Even (0.0)";
  if (score.type === "mate") {
    const count = Math.abs(score.value);
    return count === 0 ? "Checkmate" : `Mate in ${count}`;
  }
  const pawns = score.value / 100;
  if (Math.abs(pawns) < 0.05) return "Even (0.0)";
  return `${pawns > 0 ? "+" : "−"}${Math.abs(pawns).toFixed(1)}`;
}

const ARROW_STYLES: Record<
  BoardArrow["kind"],
  { color: string; opacity: number; dashed: boolean }
> = {
  confirmed: { color: "#2EA075", opacity: 0.72, dashed: false },
  counterfactual: { color: "#4E80EE", opacity: 0.72, dashed: false },
  provisional: { color: "#2EA075", opacity: 0.46, dashed: true },
  hint: { color: "#4E80EE", opacity: 0.65, dashed: true },
};

/** Arrow geometry (board units: 100 per square). */
const ARROW_START_OFFSET = 34; // 0.34 sq off origin center → clears piece crowns
const ARROW_END_SHORT = 14; // tip stops 0.14 sq short of target center

interface ArrowShape {
  key: string;
  color: string;
  opacity: number;
  dashed: boolean;
  polygon: string;
  line?: { x1: number; y1: number; x2: number; y2: number; width: number };
}

function buildArrowShape(
  arrow: BoardArrow,
  idx: number,
  orientation: "w" | "b",
  compact: boolean,
): ArrowShape | null {
  const start = squareToCoords(arrow.from, orientation);
  const end = squareToCoords(arrow.to, orientation);
  if (!start || !end) return null;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const len = Math.hypot(dx, dy);
  if (len < 1) return null;
  const ux = dx / len;
  const uy = dy / len;
  const px = -uy;
  const py = ux;

  const sw = compact ? 12 : 11;
  const headLen = sw * 2.5;
  const headHalf = sw * 1.45;
  const tailHalf = sw * 0.42;
  const neckHalf = sw * 0.5;

  const s0 = ARROW_START_OFFSET;
  const tipDist = Math.max(s0 + headLen * 0.9, len - ARROW_END_SHORT);
  const neckDist = Math.max(s0 + 1, tipDist - headLen);

  const at = (d: number, w: number) =>
    `${(start.x + ux * d + px * w).toFixed(2)},${(start.y + uy * d + py * w).toFixed(2)}`;

  const style = ARROW_STYLES[arrow.kind];
  const key = `${arrow.from}-${arrow.to}-${arrow.kind}-${idx}`;

  if (style.dashed) {
    const head = [
      at(neckDist, headHalf),
      at(tipDist, 0),
      at(neckDist, -headHalf),
    ].join(" ");
    return {
      key,
      color: style.color,
      opacity: style.opacity,
      dashed: true,
      polygon: head,
      line: {
        x1: start.x + ux * s0,
        y1: start.y + uy * s0,
        x2: start.x + ux * (neckDist + 2),
        y2: start.y + uy * (neckDist + 2),
        width: neckHalf * 2,
      },
    };
  }

  const outline = [
    at(s0, tailHalf),
    at(neckDist, neckHalf),
    at(neckDist, headHalf),
    at(tipDist, 0),
    at(neckDist, -headHalf),
    at(neckDist, -neckHalf),
    at(s0, -tailHalf),
  ].join(" ");
  return {
    key,
    color: style.color,
    opacity: style.opacity,
    dashed: false,
    polygon: outline,
  };
}

const PROMOTION_PIECES: PieceSymbol[] = ["q", "r", "b", "n"];

/** How an arrow key moves the focused square on the displayed board: columns and rows. */
const ARROW_STEPS: Record<string, { col: number; row: number }> = {
  ArrowLeft: { col: -1, row: 0 },
  ArrowRight: { col: 1, row: 0 },
  ArrowUp: { col: 0, row: -1 },
  ArrowDown: { col: 0, row: 1 },
};

/** The accessible name of a square: "e4, white pawn" or "e5, empty". */
export function squareLabel(
  square: string,
  piece: { color: "w" | "b"; type: PieceSymbol } | undefined,
): string {
  return `${square}, ${piece ? pieceLabel(piece.color, piece.type).toLowerCase() : "empty"}`;
}

function highlightFill(
  kind: SquareHighlightKind | undefined,
  isSelected: boolean,
  isLastMove: boolean,
): string | null {
  if (kind === "correct") return "rgba(46, 160, 117, 0.42)";
  if (kind === "wrong") return "rgba(217, 83, 79, 0.42)";
  if (kind === "hint") return "rgba(78, 128, 238, 0.36)";
  if (isSelected || kind === "selected") return "var(--sq-selected)";
  if (isLastMove) return "var(--sq-lastmove)";
  return null;
}

export function ChessBoard({
  fen,
  orientation = "w",
  interactive = true,
  onMove,
  lastMove = null,
  arrows = [],
  highlightSquares = {},
  evalScore = null,
  showEvalBar = false,
  compact = false,
  bezelFlash = null,
  footer,
  className = "",
}: ChessBoardProps) {
  const [selectedSquare, setSelectedSquare] = useState<Square | null>(null);
  // One square of the board is in the tab order; the arrow keys move it.
  const [focusSquare, setFocusSquare] = useState<Square>("e2");
  const gridRef = useRef<HTMLDivElement>(null);
  const [dragFrom, setDragFrom] = useState<Square | null>(null);
  const [ghostSquare, setGhostSquare] = useState<Square | null>(null);
  const [pendingPromotion, setPendingPromotion] = useState<{
    from: Square;
    to: Square;
    color: "w" | "b";
  } | null>(null);
  const [activeFlash, setActiveFlash] = useState<"correct" | "wrong" | null>(
    null,
  );

  // Clear selection whenever FEN changes
  useEffect(() => {
    setSelectedSquare(null);
    setDragFrom(null);
    setGhostSquare(null);
    setPendingPromotion(null);
  }, [fen]);

  // Frame flash lifecycle
  useEffect(() => {
    if (!bezelFlash) {
      setActiveFlash(null);
      return;
    }
    setActiveFlash(bezelFlash);
    const t = window.setTimeout(() => setActiveFlash(null), 640);
    return () => window.clearTimeout(t);
  }, [bezelFlash]);

  const board = useMemo(() => {
    try {
      return new Chess(fen);
    } catch {
      return new Chess();
    }
  }, [fen]);

  const legalMovesByFrom = useMemo(() => {
    const map = new Map<Square, Move[]>();
    if (!interactive) return map;
    for (const move of board.moves({ verbose: true })) {
      const list = map.get(move.from) ?? [];
      list.push(move);
      map.set(move.from, list);
    }
    return map;
  }, [board, interactive]);

  const activeSource = dragFrom ?? selectedSquare;
  const targetMoves = useMemo(() => {
    const byTo = new Map<Square, Move[]>();
    if (!activeSource) return byTo;
    const moves = legalMovesByFrom.get(activeSource) ?? [];
    for (const m of moves) {
      const existing = byTo.get(m.to) ?? [];
      existing.push(m);
      byTo.set(m.to, existing);
    }
    return byTo;
  }, [activeSource, legalMovesByFrom]);

  const checkedKingSquare = useMemo<Square | null>(() => {
    if (!board.isCheck()) return null;
    const turn = board.turn();
    for (const rank of RANKS) {
      for (const file of FILES) {
        const sq = `${file}${rank}` as Square;
        const p = board.get(sq);
        if (p?.type === "k" && p.color === turn) {
          return sq;
        }
      }
    }
    return null;
  }, [board]);

  const displayRanks = orientation === "w" ? RANKS : [...RANKS].reverse();
  const displayFiles = orientation === "w" ? FILES : [...FILES].reverse();

  const tryCommitMove = (from: Square, to: Square) => {
    if (!interactive || !onMove) return;
    const moves = (legalMovesByFrom.get(from) ?? []).filter((m) => m.to === to);
    if (moves.length === 0) return;

    const isPromotion = moves.some((m) => Boolean(m.promotion));
    if (isPromotion) {
      setPendingPromotion({ from, to, color: board.turn() });
      setSelectedSquare(null);
      setDragFrom(null);
      return;
    }

    setSelectedSquare(null);
    setDragFrom(null);
    onMove({ from, to });
  };

  const handleSquareClick = (sq: Square) => {
    if (!interactive || pendingPromotion) return;

    if (selectedSquare) {
      if (selectedSquare === sq) {
        setSelectedSquare(null);
        return;
      }
      if (targetMoves.has(sq)) {
        tryCommitMove(selectedSquare, sq);
        return;
      }
    }

    const piece = board.get(sq);
    if (piece && piece.color === board.turn() && legalMovesByFrom.has(sq)) {
      setSelectedSquare(sq);
    } else {
      setSelectedSquare(null);
    }
  };

  const handleSquareKeyDown = (sq: Square, e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      handleSquareClick(sq);
      return;
    }
    if (e.key === "Escape") {
      setSelectedSquare(null);
      return;
    }
    const step = ARROW_STEPS[e.key];
    if (!step) return;
    e.preventDefault();
    const col = displayFiles.indexOf(sq[0] as (typeof FILES)[number]);
    const row = displayRanks.indexOf(sq[1] as (typeof RANKS)[number]);
    const nextCol = Math.max(0, Math.min(7, col + step.col));
    const nextRow = Math.max(0, Math.min(7, row + step.row));
    const next = `${displayFiles[nextCol]}${displayRanks[nextRow]}` as Square;
    setFocusSquare(next);
    gridRef.current?.querySelector<HTMLElement>(`[data-square="${next}"]`)?.focus();
  };

  const handleDragStart = (sq: Square, e: DragEvent<HTMLDivElement>) => {
    if (!interactive || pendingPromotion) {
      e.preventDefault();
      return;
    }
    const piece = board.get(sq);
    if (!piece || piece.color !== board.turn() || !legalMovesByFrom.has(sq)) {
      e.preventDefault();
      return;
    }
    setDragFrom(sq);
    setSelectedSquare(sq);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", sq);
    window.setTimeout(() => setGhostSquare(sq), 0);
  };

  const handleDragEnd = () => {
    setDragFrom(null);
    setGhostSquare(null);
  };

  const handleDrop = (sq: Square, e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const from = (e.dataTransfer.getData("text/plain") || dragFrom) as
      | Square
      | "";
    setDragFrom(null);
    setGhostSquare(null);
    if (from && from !== sq) {
      tryCommitMove(from as Square, sq);
    }
  };

  const whitePct = evalBarWhitePercent(evalScore);
  const evalTooltip = formatEvalTooltip(evalScore);
  const compactEval = formatCompactEval(evalScore);
  const whiteAdv =
    !evalScore ||
    (evalScore.type === "mate" ? evalScore.value >= 0 : evalScore.value >= 0);

  const withEvalBar = showEvalBar && !compact;
  const scoreAtBottom = orientation === "w" ? whiteAdv : !whiteAdv;

  const arrowShapes = useMemo(
    () =>
      arrows
        .map((a, i) => buildArrowShape(a, i, orientation, compact))
        .filter((s): s is ArrowShape => s !== null),
    [arrows, orientation, compact],
  );

  const flashClass =
    activeFlash === "correct"
      ? "frame-flash-correct"
      : activeFlash === "wrong"
        ? "frame-flash-wrong"
        : "";

  const frameStyle: CSSProperties | undefined = footer
    ? { borderBottomLeftRadius: 0, borderBottomRightRadius: 0 }
    : undefined;

  /* ─── 8×8 grid layers ─── */
  const grid = (
    <div className="relative aspect-square w-full overflow-hidden isolate">
      {/* Layer 1: flat squares + square highlights */}
      <div
        className="absolute inset-0 grid grid-cols-8 grid-rows-8"
        aria-hidden="true"
      >
        {displayRanks.map((rank) =>
          displayFiles.map((file) => {
            const sq = `${file}${rank}` as Square;
            const isLight = (FILES.indexOf(file) + RANKS.indexOf(rank)) % 2 === 0;
            const isLastMove = lastMove?.from === sq || lastMove?.to === sq;
            const fill = highlightFill(
              highlightSquares[sq],
              selectedSquare === sq,
              isLastMove,
            );
            return (
              <div
                key={sq}
                className="relative"
                style={{
                  backgroundColor: isLight
                    ? "var(--sq-light)"
                    : "var(--sq-dark)",
                }}
              >
                {fill && (
                  <div
                    className="absolute inset-0"
                    style={{ background: fill }}
                  />
                )}
                {checkedKingSquare === sq && (
                  <div
                    className="absolute inset-0"
                    style={{ background: "var(--sq-check)" }}
                  />
                )}
              </div>
            );
          }),
        )}
      </div>

      {/* Layer 2: interaction grid — coordinates, legal-move marks, pieces */}
      <div
        ref={gridRef}
        className="absolute inset-0 grid grid-cols-8 grid-rows-8"
        role={compact ? undefined : "group"}
        aria-label={compact ? undefined : "Chess board"}
        aria-hidden={compact ? true : undefined}
      >
        {displayRanks.map((rank, rIdx) =>
          displayFiles.map((file, fIdx) => {
            const sq = `${file}${rank}` as Square;
            const isLight = (FILES.indexOf(file) + RANKS.indexOf(rank)) % 2 === 0;
            const piece = board.get(sq);
            const legalTargets = targetMoves.get(sq);
            const isLegalTarget = Boolean(legalTargets && legalTargets.length);
            const isCaptureTarget =
              isLegalTarget &&
              (Boolean(piece) ||
                Boolean(legalTargets?.some((m) => m.flags.includes("e"))));
            const canDrag =
              interactive &&
              !!piece &&
              piece.color === board.turn() &&
              legalMovesByFrom.has(sq);
            const coordColor = isLight ? "var(--sq-dark)" : "var(--sq-light)";

            return (
              <div
                key={sq}
                data-square={sq}
                role={compact ? undefined : interactive ? "button" : "img"}
                aria-label={
                  compact
                    ? undefined
                    : `${squareLabel(sq, piece)}${
                        interactive && selectedSquare === sq
                          ? ", selected"
                          : interactive && isLegalTarget
                            ? ", legal move"
                            : ""
                      }`
                }
                aria-pressed={interactive && !compact ? selectedSquare === sq : undefined}
                tabIndex={interactive && !compact ? (focusSquare === sq ? 0 : -1) : undefined}
                onClick={() => handleSquareClick(sq)}
                onFocus={interactive && !compact ? () => setFocusSquare(sq) : undefined}
                onKeyDown={interactive && !compact ? (e) => handleSquareKeyDown(sq, e) : undefined}
                onDragOver={(e) => {
                  if (interactive) e.preventDefault();
                }}
                onDrop={(e) => handleDrop(sq, e)}
                className={`relative flex items-center justify-center focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--on-device)] ${
                  interactive ? "cursor-pointer" : "cursor-default"
                }`}
              >
                {/* Rank coordinate */}
                {!compact && fIdx === 0 && (
                  <span
                    className="num absolute top-[3px] left-[3px] text-[10px] font-semibold leading-none opacity-80 pointer-events-none"
                    style={{ color: coordColor }}
                  >
                    {rank}
                  </span>
                )}

                {/* File coordinate */}
                {!compact && rIdx === 7 && (
                  <span
                    className="num absolute bottom-[3px] right-[3px] text-[10px] font-semibold leading-none opacity-80 pointer-events-none"
                    style={{ color: coordColor }}
                  >
                    {file}
                  </span>
                )}

                {/* Legal move indicator */}
                {isLegalTarget && !isCaptureTarget && (
                  <span
                    className="absolute w-[26%] h-[26%] rounded-full pointer-events-none z-10"
                    style={{ background: "var(--legal-dot)" }}
                  />
                )}
                {isLegalTarget && isCaptureTarget && (
                  <span
                    className="absolute inset-0 pointer-events-none z-10"
                    style={{
                      background:
                        "radial-gradient(transparent 0 78%, var(--legal-dot) 79%)",
                    }}
                  />
                )}

                {/* Piece */}
                {piece && (
                  <div
                    draggable={canDrag}
                    onDragStart={(e) => handleDragStart(sq, e)}
                    onDragEnd={handleDragEnd}
                    className={`relative z-[5] w-[86%] h-[86%] flex items-center justify-center ${
                      canDrag ? "piece-draggable" : ""
                    }`}
                    style={ghostSquare === sq ? { opacity: 0.3 } : undefined}
                  >
                    <ChessPiece
                      type={piece.type}
                      color={piece.color}
                      compact={compact}
                      className="w-full h-full"
                    />
                  </div>
                )}
              </div>
            );
          }),
        )}
      </div>

      {/* Layer 3: arrows */}
      {arrowShapes.length > 0 && (
        <svg
          viewBox="0 0 800 800"
          className="absolute inset-0 w-full h-full pointer-events-none z-20"
          aria-hidden="true"
        >
          <g style={{ filter: "drop-shadow(0 1px 1px rgba(0,0,0,.18))" }}>
            {arrowShapes.map((a) => (
              <g key={a.key} opacity={a.opacity}>
                {a.line && (
                  <line
                    x1={a.line.x1}
                    y1={a.line.y1}
                    x2={a.line.x2}
                    y2={a.line.y2}
                    stroke={a.color}
                    strokeWidth={a.line.width}
                    strokeLinecap="round"
                    strokeDasharray="20 14"
                  />
                )}
                <polygon points={a.polygon} fill={a.color} />
              </g>
            ))}
          </g>
        </svg>
      )}

      {/* Layer 4: promotion picker */}
      {pendingPromotion && (
        <div className="absolute inset-0 z-30 bg-black/50 backdrop-blur-[2px] flex items-center justify-center">
          <div
            role="dialog"
            aria-label="Choose promotion piece"
            className="flex items-center gap-1.5 p-2 rounded-[10px] bg-[var(--surface-2)] border border-[var(--hairline-2)]"
            style={{ boxShadow: "var(--shadow-pop)" }}
          >
            {PROMOTION_PIECES.map((promo) => (
              <button
                key={promo}
                type="button"
                onClick={() => {
                  const { from, to } = pendingPromotion;
                  setPendingPromotion(null);
                  onMove?.({ from, to, promotion: promo });
                }}
                className="w-14 h-14 rounded-[8px] flex items-center justify-center transition-colors hover:bg-[var(--surface-3)]"
                aria-label={`Promote to ${pieceLabel(pendingPromotion.color, promo as "q" | "r" | "b" | "n")}`}
              >
                <ChessPiece
                  type={promo as "q" | "r" | "b" | "n"}
                  color={pendingPromotion.color}
                  className="w-11 h-11"
                />
              </button>
            ))}
            <span className="w-px h-8 bg-[var(--hairline-2)] mx-0.5" />
            <button
              type="button"
              onClick={() => setPendingPromotion(null)}
              className="icon-btn"
              aria-label="Cancel promotion"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );

  if (compact) {
    return (
      <div className={`board-frame-mini select-none ${className}`.trim()}>
        {grid}
      </div>
    );
  }

  return (
    <div className={`relative select-none ${className}`.trim()}>
      <div className={`board-frame ${flashClass}`} style={frameStyle}>
        <div
          className={withEvalBar ? "grid" : ""}
          style={
            withEvalBar
              ? { gridTemplateColumns: "26px minmax(0, 1fr)" }
              : undefined
          }
        >
          {withEvalBar && (
            <div
              className="relative bg-[#1A1C20] border-r border-[var(--hairline)] overflow-hidden"
              role="meter"
              title={evalScore ? scoreHelp(evalScore) : "0.0 means the position is about equal."}
              aria-label={`Evaluation ${evalTooltip}`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(whitePct)}
            >
              <div
                className="absolute left-0 right-0 bg-[#EAECEF]"
                style={{
                  height: `${whitePct}%`,
                  transition: "height 400ms cubic-bezier(0.2, 0.8, 0.2, 1)",
                  ...(orientation === "w" ? { bottom: 0 } : { top: 0 }),
                }}
              />
              <div className="absolute left-0 right-0 top-1/2 h-px bg-[rgba(128,128,128,0.35)] pointer-events-none" />
              <span
                className={`num absolute inset-x-0 text-center text-[9.5px] font-semibold leading-none tracking-[-0.04em] pointer-events-none ${
                  scoreAtBottom ? "bottom-[5px]" : "top-[5px]"
                } ${whiteAdv ? "text-[#111214]" : "text-[#F2F3F5]"}`}
              >
                {compactEval}
              </span>
            </div>
          )}
          {grid}
        </div>
      </div>
      {footer}
    </div>
  );
}
