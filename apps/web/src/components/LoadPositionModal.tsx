import { useState } from "react";
import { X } from "lucide-react";
import { positionFromText } from "@grounded-chess/chess-core";
import type { Chess } from "chess.js";

interface LoadPositionModalProps {
  open: boolean;
  onClose: () => void;
  onLoad: (board: Chess) => void;
}

export function LoadPositionModal({
  open,
  onClose,
  onLoad,
}: LoadPositionModalProps) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleSubmit = () => {
    try {
      const board = positionFromText(text);
      setError(null);
      setText("");
      onLoad(board);
      onClose();
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : "Could not read position or game moves",
      );
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-[4px] p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="load-position-title"
        className="fade-up w-full max-w-lg rounded-[10px] bg-[var(--surface-1)] border border-[var(--hairline-2)] shadow-[var(--shadow-pop)] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="h-[52px] pl-5 pr-3.5 flex items-center justify-between border-b border-[var(--hairline)]">
          <h3
            id="load-position-title"
            className="text-[15px] font-semibold tracking-[-0.015em] text-[var(--ink)]"
          >
            Import Position
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="icon-btn"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3">
          <textarea
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              if (error) setError(null);
            }}
            rows={5}
            placeholder="Paste position or game moves"
            aria-invalid={error ? true : undefined}
            spellCheck={false}
            className={`num block w-full resize-y rounded-[8px] border bg-[var(--surface-2)] px-3 py-2.5 text-[12px] leading-relaxed text-[var(--ink)] placeholder:text-[var(--ink-3)] transition-colors duration-150 focus:outline-none focus:border-[rgba(242,243,245,0.35)] ${
              error ? "border-[var(--blunder-line)]" : "border-[var(--hairline-2)]"
            }`}
          />

          {error && (
            <div className="text-[12px] text-[var(--blunder)]">{error}</div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="h-8 px-3.5 rounded-[7px] text-[12.5px] font-medium text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--surface-2)] transition-colors"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSubmit}
              className="h-8 px-4 rounded-[7px] text-[12.5px] font-semibold bg-[#F2F3F5] text-[#111214] hover:bg-white transition-colors"
            >
              Import
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
