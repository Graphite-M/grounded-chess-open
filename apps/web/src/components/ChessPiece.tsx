/**
 * cburnett chess pieces, rendered inline.
 *
 * Path geometry: "cburnett" set by Colin M.L. Burnett (Wikimedia Commons),
 * as distributed by Lichess (lichess-org/lila public/piece/cburnett).
 * Used under the BSD 3-Clause license (one of the set's three licenses:
 * GFDL / BSD / GPL). See the repository NOTICE file.
 *
 * Pieces are inlined (not `<use href>`) so the shared ivory / obsidian
 * gradients declared once in <PieceDefs /> resolve on every piece.
 */
import type { ReactNode } from "react";

export type PieceColor = "w" | "b";
export type PieceType = "p" | "n" | "b" | "r" | "q" | "k";

export const PIECE_GRADIENT_WHITE_ID = "gc-piece-ivory";
export const PIECE_GRADIENT_BLACK_ID = "gc-piece-obsidian";
export const PIECE_GRADIENT_MONO_ID = "gc-piece-mono";

export interface PiecePalette {
  /** body fill (may be a `url(#id) <fallback>` paint) */
  fill: string;
  /** outline stroke */
  stroke: string;
  /** interior detail strokes (cburnett's inner lines) */
  detail: string;
}

const IVORY: PiecePalette = {
  fill: `url(#${PIECE_GRADIENT_WHITE_ID}) #F6F3EC`,
  stroke: "#18191C",
  detail: "#18191C",
};

const OBSIDIAN: PiecePalette = {
  fill: `url(#${PIECE_GRADIENT_BLACK_ID}) #24262A`,
  stroke: "#111214",
  detail: "#E5E7EB",
};

export const MONOCHROME_PALETTE: PiecePalette = {
  fill: `url(#${PIECE_GRADIENT_MONO_ID}) #E4E6EA`,
  stroke: "#18191C",
  detail: "#18191C",
};

/**
 * Shared gradient defs. Render exactly once near the App root.
 * userSpaceOnUse keeps the light falloff identical across every sub-path
 * of a piece (no seams between e.g. the knight's head and mane).
 */
export function PieceDefs() {
  return (
    <svg
      width="0"
      height="0"
      aria-hidden="true"
      focusable="false"
      style={{ position: "absolute", width: 0, height: 0, overflow: "hidden" }}
    >
      <defs>
        <linearGradient
          id={PIECE_GRADIENT_WHITE_ID}
          gradientUnits="userSpaceOnUse"
          x1="0"
          y1="6"
          x2="0"
          y2="40"
        >
          <stop offset="0" stopColor="#FFFEFC" />
          <stop offset="1" stopColor="#EAE5DB" />
        </linearGradient>
        <linearGradient
          id={PIECE_GRADIENT_BLACK_ID}
          gradientUnits="userSpaceOnUse"
          x1="0"
          y1="6"
          x2="0"
          y2="40"
        >
          <stop offset="0" stopColor="#35383E" />
          <stop offset="1" stopColor="#18191C" />
        </linearGradient>
        <linearGradient
          id={PIECE_GRADIENT_MONO_ID}
          gradientUnits="userSpaceOnUse"
          x1="0"
          y1="6"
          x2="0"
          y2="40"
        >
          <stop offset="0" stopColor="#F2F3F5" />
          <stop offset="1" stopColor="#B8BDC4" />
        </linearGradient>
      </defs>
    </svg>
  );
}

/* ─── cburnett geometry (45×45 viewBox) ─── */

const BISHOP_BASE_W =
  "M9 36c3.39-.97 10.11.43 13.5-2 3.39 2.43 10.11 1.03 13.5 2 0 0 1.65.54 3 2-.68.97-1.65.99-3 .5-3.39-.97-10.11.46-13.5-1-3.39 1.46-10.11.03-13.5 1-1.35.49-2.32.47-3-.5 1.35-1.94 3-2 3-2z";
const BISHOP_BASE_B =
  "M9 36c3.4-1 10.1.4 13.5-2 3.4 2.4 10.1 1 13.5 2 0 0 1.6.5 3 2-.7 1-1.6 1-3 .5-3.4-1-10.1.5-13.5-1-3.4 1.5-10.1 0-13.5 1-1.4.5-2.3.5-3-.5 1.4-2 3-2 3-2z";
const BISHOP_MITRE =
  "M15 32c2.5 2.5 12.5 2.5 15 0 .5-1.5 0-2 0-2 0-2.5-2.5-4-2.5-4 5.5-1.5 6-11.5-5-15.5-11 4-10.5 14-5 15.5 0 0-2.5 1.5-2.5 4 0 0-.5.5 0 2z";
const QUEEN_SKIRT =
  "M9 26c0 2 1.5 2 2.5 4 1 1.5 1 1 .5 3.5-1.5 1-1.5 2.5-1.5 2.5-1.5 1.5.5 2.5.5 2.5 6.5 1 16.5 1 23 0 0 0 1.5-1 0-2.5 0 0 .5-1.5-1-2.5-.5-2.5-.5-2 .5-3.5 1-2 2.5-2 2.5-4-8.5-1.5-18.5-1.5-27 0z";
const KING_CROSS_HEAD =
  "M22.5 25s4.5-7.5 3-10.5c0 0-1-2.5-3-2.5s-3 2.5-3 2.5c-1.5 3 3 10.5 3 10.5";
const KING_BANDS =
  "M11.5 30c5.5-3 15.5-3 21 0m-21 3.5c5.5-3 15.5-3 21 0m-21 3.5c5.5-3 15.5-3 21 0";

function renderPiece(
  type: PieceType,
  color: PieceColor,
  pal: PiecePalette,
): ReactNode {
  const { fill: f, stroke: s, detail: d } = pal;
  const isW = color === "w";
  const common = {
    fillRule: "evenodd" as const,
    stroke: s,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    strokeWidth: 1.5,
  };

  switch (type) {
    case "p":
      return (
        <path
          fill={f}
          stroke={s}
          strokeLinecap="round"
          strokeWidth={1.5}
          d={
            isW
              ? "M22.5 9c-2.21 0-4 1.79-4 4 0 .89.29 1.71.78 2.38C17.33 16.5 16 18.59 16 21c0 2.03.94 3.84 2.41 5.03-3 1.06-7.41 5.55-7.41 13.47h23c0-7.92-4.41-12.41-7.41-13.47 1.47-1.19 2.41-3 2.41-5.03 0-2.41-1.33-4.5-3.28-5.62.49-.67.78-1.49.78-2.38 0-2.21-1.79-4-4-4z"
              : "M22.5 9a4 4 0 0 0-3.22 6.38 6.48 6.48 0 0 0-.87 10.65c-3 1.06-7.41 5.55-7.41 13.47h23c0-7.92-4.41-12.41-7.41-13.47a6.46 6.46 0 0 0-.87-10.65A4.01 4.01 0 0 0 22.5 9z"
          }
        />
      );

    case "n":
      return (
        <g fill="none" {...common}>
          <path fill={f} d="M22 10c10.5 1 16.5 8 16 29H15c0-9 10-6.5 8-21" />
          <path
            fill={f}
            d="M24 18c.38 2.91-5.55 7.37-8 9-3 2-2.82 4.34-5 4-1.042-.94 1.41-3.04 0-3-1 0 .19 1.23-1 2-1 0-4.003 1-4-4 0-2 6-12 6-12s1.89-1.9 2-3.5c-.73-.994-.5-2-.5-3 1-1 3 2.5 3 2.5h2s.78-1.992 2.5-3c1 0 1 3 1 3"
          />
          {isW ? (
            <path
              fill={d}
              d="M9.5 25.5a.5.5 0 1 1-1 0 .5.5 0 1 1 1 0m5.433-9.75a.5 1.5 30 1 1-.866-.5.5 1.5 30 1 1 .866.5"
            />
          ) : (
            <>
              <path
                fill={d}
                stroke={d}
                d="M9.5 25.5a.5.5 0 1 1-1 0 .5.5 0 1 1 1 0m5.43-9.75a.5 1.5 30 1 1-.86-.5.5 1.5 30 1 1 .86.5"
              />
              <path
                fill={d}
                stroke="none"
                d="m24.55 10.4-.45 1.45.5.15c3.15 1 5.65 2.49 7.9 6.75S35.75 29.06 35.25 39l-.05.5h2.25l.05-.5c.5-10.06-.88-16.85-3.25-21.34s-5.79-6.64-9.19-7.16z"
              />
            </>
          )}
        </g>
      );

    case "b":
      return (
        <g fill="none" {...common}>
          <g fill={f} strokeLinecap="butt">
            <path d={isW ? BISHOP_BASE_W : BISHOP_BASE_B} />
            <path d={BISHOP_MITRE} />
            <path d="M25 8a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0z" />
          </g>
          <path
            stroke={d}
            strokeLinejoin="miter"
            d="M17.5 26h10M15 30h15m-7.5-14.5v5M20 18h5"
          />
        </g>
      );

    case "r":
      return isW ? (
        <g fill={f} {...common}>
          <path
            strokeLinecap="butt"
            d="M9 39h27v-3H9zm3-3v-4h21v4zm-1-22V9h4v2h5V9h5v2h5V9h4v5"
          />
          <path d="m34 14-3 3H14l-3-3" />
          <path
            strokeLinecap="butt"
            strokeLinejoin="miter"
            d="M31 17v12.5H14V17"
          />
          <path d="m31 29.5 1.5 2.5h-20l1.5-2.5" />
          <path fill="none" stroke={d} strokeLinejoin="miter" d="M11 14h23" />
        </g>
      ) : (
        <g fill={f} {...common}>
          <path
            strokeLinecap="butt"
            d="M9 39h27v-3H9zm3.5-7 1.5-2.5h17l1.5 2.5zm-.5 4v-4h21v4z"
          />
          <path
            strokeLinecap="butt"
            strokeLinejoin="miter"
            d="M14 29.5v-13h17v13z"
          />
          <path
            strokeLinecap="butt"
            d="M14 16.5 11 14h23l-3 2.5zM11 14V9h4v2h5V9h5v2h5V9h4v5z"
          />
          <path
            fill="none"
            stroke={d}
            strokeLinejoin="miter"
            strokeWidth={1}
            d="M12 35.5h21m-20-4h19m-18-2h17m-17-13h17M11 14h23"
          />
        </g>
      );

    case "q":
      return isW ? (
        <g fill={f} {...common}>
          <path d="M8 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0m16.5-4.5a2 2 0 1 1-4 0 2 2 0 1 1 4 0M41 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0M16 8.5a2 2 0 1 1-4 0 2 2 0 1 1 4 0M33 9a2 2 0 1 1-4 0 2 2 0 1 1 4 0" />
          <path
            strokeLinecap="butt"
            d="M9 26c8.5-1.5 21-1.5 27 0l2-12-7 11V11l-5.5 13.5-3-15-3 15-5.5-14V25L7 14z"
          />
          <path strokeLinecap="butt" d={QUEEN_SKIRT} />
          <path
            fill="none"
            stroke={d}
            d="M11.5 30c3.5-1 18.5-1 22 0M12 33.5c6-1 15-1 21 0"
          />
        </g>
      ) : (
        <g fill={f} {...common}>
          <g stroke="none">
            <circle cx="6" cy="12" r="2.75" />
            <circle cx="14" cy="9" r="2.75" />
            <circle cx="22.5" cy="8" r="2.75" />
            <circle cx="31" cy="9" r="2.75" />
            <circle cx="39" cy="12" r="2.75" />
          </g>
          <path
            strokeLinecap="butt"
            d="M9 26c8.5-1.5 21-1.5 27 0l2.5-12.5L31 25l-.3-14.1-5.2 13.6-3-14.5-3 14.5-5.2-13.6L14 25 6.5 13.5z"
          />
          <path strokeLinecap="butt" d={QUEEN_SKIRT} />
          <path fill="none" strokeLinecap="butt" d="M11 38.5a35 35 1 0 0 23 0" />
          <path
            fill="none"
            stroke={d}
            d="M11 29a35 35 1 0 1 23 0m-21.5 2.5h20m-21 3a35 35 1 0 0 22 0m-23 3a35 35 1 0 0 24 0"
          />
        </g>
      );

    case "k":
      return isW ? (
        <g fill="none" {...common}>
          <path strokeLinejoin="miter" d="M22.5 11.63V6M20 8h5" />
          <path
            fill={f}
            strokeLinecap="butt"
            strokeLinejoin="miter"
            d={KING_CROSS_HEAD}
          />
          <path
            fill={f}
            d="M11.5 37c5.5 3.5 15.5 3.5 21 0v-7s9-4.5 6-10.5c-4-6.5-13.5-3.5-16 4V27v-3.5c-3.5-7.5-13-10.5-16-4-3 6 5 10 5 10z"
          />
          <path stroke={d} d={KING_BANDS} />
        </g>
      ) : (
        <g fill="none" {...common}>
          <path strokeLinejoin="miter" d="M22.5 11.6V6" />
          <path
            fill={f}
            strokeLinecap="butt"
            strokeLinejoin="miter"
            d={KING_CROSS_HEAD}
          />
          <path
            fill={f}
            d="M11.5 37a22.3 22.3 0 0 0 21 0v-7s9-4.5 6-10.5c-4-6.5-13.5-3.5-16 4V27v-3.5c-3.5-7.5-13-10.5-16-4-3 6 5 10 5 10z"
          />
          <path strokeLinejoin="miter" d="M20 8h5" />
          <path
            stroke={d}
            d="M32 29.5s8.5-4 6-9.7C34.1 14 25 18 22.5 24.6v2.1-2.1C20 18 9.9 14 7 19.9c-2.5 5.6 4.8 9 4.8 9"
          />
          <path stroke={d} d={KING_BANDS} />
        </g>
      );
  }
}

export interface ChessPieceProps {
  type: PieceType;
  color: PieceColor;
  className?: string;
  /** compact = lighter single-layer shadow for mini boards */
  compact?: boolean;
  /** override material (e.g. monochrome brand mark) */
  palette?: PiecePalette;
  /** disables the ground shadow entirely */
  flat?: boolean;
  title?: string;
}

const PIECE_NAMES: Record<PieceType, string> = {
  p: "pawn",
  n: "knight",
  b: "bishop",
  r: "rook",
  q: "queen",
  k: "king",
};

export function pieceLabel(color: PieceColor, type: PieceType): string {
  return `${color === "w" ? "White" : "Black"} ${PIECE_NAMES[type]}`;
}

export function ChessPiece({
  type,
  color,
  className = "",
  compact = false,
  palette,
  flat = false,
  title,
}: ChessPieceProps) {
  const pal = palette ?? (color === "w" ? IVORY : OBSIDIAN);
  const shadowClass = flat
    ? ""
    : compact
      ? "chess-piece-compact"
      : "chess-piece";
  return (
    <svg
      viewBox="0 0 45 45"
      className={`${shadowClass} ${className}`.trim()}
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title}
      focusable="false"
    >
      {renderPiece(type, color, pal)}
    </svg>
  );
}
