import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ChessBoard, squareLabel } from "./ChessBoard";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

describe("Board squares have accessible names and keyboard access", () => {
  it("names a square by its coordinate and piece", () => {
    expect(squareLabel("e4", { color: "w", type: "p" })).toBe("e4, white pawn");
    expect(squareLabel("d8", { color: "b", type: "q" })).toBe("d8, black queen");
    expect(squareLabel("e5", undefined)).toBe("e5, empty");
  });

  it("makes every square of an interactive board a button with one tab stop", () => {
    const markup = renderToStaticMarkup(<ChessBoard fen={START} interactive />);
    expect(markup.match(/role="button"/g)).toHaveLength(64);
    expect(markup.match(/tabindex="0"/g)).toHaveLength(1);
    expect(markup.match(/tabindex="-1"/g)).toHaveLength(63);
    expect(markup).toContain('aria-label="e2, white pawn"');
    expect(markup).toContain('aria-label="e4, empty"');
    expect(markup).toContain('aria-label="Chess board"');
  });

  it("names the squares of a read-only board without making them focusable", () => {
    const markup = renderToStaticMarkup(<ChessBoard fen={START} interactive={false} />);
    expect(markup).toContain('aria-label="g8, black knight"');
    expect(markup).not.toContain("tabindex");
    expect(markup).not.toContain('role="button"');
  });

  it("hides a compact preview board from assistive technology", () => {
    const markup = renderToStaticMarkup(<ChessBoard fen={START} compact />);
    expect(markup).toContain('aria-hidden="true"');
    expect(markup).not.toContain("aria-label=\"e2");
  });
});
