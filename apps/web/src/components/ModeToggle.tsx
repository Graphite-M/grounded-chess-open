import { useApp, type LiveMode } from "../context/AppContext";

const MODES: Array<{ id: LiveMode; label: string }> = [
  { id: "play", label: "Play Agent" },
  { id: "free", label: "Free Board" },
];

/** Tab 1 mode switch: Play Agent (default) | Free Board. */
export function ModeToggle() {
  const { liveMode, setLiveMode } = useApp();
  return (
    <div
      role="radiogroup"
      aria-label="Mode"
      className="inline-flex h-8 rounded-[8px] bg-[var(--surface-1)] border border-[var(--hairline)] p-0.5"
    >
      {MODES.map((mode) => {
        const active = liveMode === mode.id;
        return (
          <button
            key={mode.id}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => setLiveMode(mode.id)}
            className={`px-3 rounded-[6px] text-[12.5px] font-medium transition-colors ${
              active
                ? "bg-[var(--surface-3)] text-[var(--ink)]"
                : "text-[var(--ink-3)] hover:text-[var(--ink-2)]"
            }`}
          >
            {mode.label}
          </button>
        );
      })}
    </div>
  );
}
