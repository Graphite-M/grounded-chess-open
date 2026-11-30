import { useLayoutEffect, useRef, useState } from "react";
import { SlidersHorizontal, Wifi, WifiOff } from "lucide-react";
import { describeLastAnswerSource } from "@grounded-chess/hybrid-ai";
import { useApp, type AppTab } from "../context/AppContext";
import { ChessPiece, MONOCHROME_PALETTE } from "./ChessPiece";

const TABS: Array<{ id: AppTab; label: string }> = [
  { id: "live", label: "Play" },
  { id: "review", label: "Review" },
  { id: "training", label: "Training" },
];

export function TopNav() {
  const {
    activeTab,
    setActiveTab,
    setDrawerOpen,
    effectiveOnline,
    simulatedOffline,
    telemetrySummary,
    warmingUp,
  } = useApp();

  // Name a source only after a real answer: the last answer shown, never a guess
  // from configuration or connectivity.
  const lastSource = telemetrySummary.lastSource;
  const pillLabel = describeLastAnswerSource(telemetrySummary) ?? "Hybrid AI";
  const toneClass =
    lastSource === "on_device"
      ? "tone-device"
      : lastSource === "in_cloud"
        ? "tone-cloud"
        : "tone-fallback";

  // Crisp 2px neutral-white indicator under the active tab
  const navRef = useRef<HTMLElement | null>(null);
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [underline, setUnderline] = useState<{
    left: number;
    width: number;
  } | null>(null);

  useLayoutEffect(() => {
    const measure = () => {
      const nav = navRef.current;
      const btn = tabRefs.current[activeTab];
      if (!nav || !btn) return;
      const navRect = nav.getBoundingClientRect();
      const r = btn.getBoundingClientRect();
      setUnderline({
        left: r.left - navRect.left + 4,
        width: Math.max(0, r.width - 8),
      });
    };
    measure();
    window.addEventListener("resize", measure);
    void document.fonts?.ready.then(measure);
    return () => window.removeEventListener("resize", measure);
  }, [activeTab]);

  return (
    <header
      className="sticky top-0 z-30 h-[52px] border-b border-[rgba(255,255,255,0.07)]"
      style={{
        background: "rgba(17, 18, 20, 0.88)",
        backdropFilter: "blur(12px)",
        WebkitBackdropFilter: "blur(12px)",
      }}
    >
      <div className="top-nav-inner max-w-[1440px] mx-auto h-full px-2 sm:px-6 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-1 sm:gap-4">
        {/* Monochrome Brand */}
        <div className="flex items-center gap-2 min-w-0">
          <ChessPiece
            type="n"
            color="w"
            palette={MONOCHROME_PALETTE}
            flat
            className="w-[20px] h-[20px] shrink-0"
          />
          <span className="hidden md:inline text-[15px] font-medium tracking-[-0.015em] text-[var(--ink)] truncate">
            Grounded Chess
          </span>
          <a
            href="https://github.com/Graphite-M/grounded-chess-open"
            target="_blank"
            rel="noopener noreferrer"
            className="text-[12px] text-[var(--ink-2)] underline underline-offset-2 hover:text-[var(--ink)]"
            aria-label="Grounded Chess source on GitHub"
          >
            GitHub
          </a>
        </div>

        {/* Primary tabs */}
        <nav
          ref={navRef}
          className="primary-tabs relative h-[52px] flex items-stretch"
          aria-label="Primary"
        >
          {TABS.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                ref={(el) => {
                  tabRefs.current[tab.id] = el;
                }}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                aria-current={active ? "page" : undefined}
                className={`primary-tab px-1.5 sm:px-4 text-[12px] sm:text-[13px] font-medium whitespace-nowrap transition-colors duration-150 ${
                  active
                    ? "text-[var(--ink)]"
                    : "text-[var(--ink-2)] hover:text-[var(--ink)]"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
          {underline && (
            <span
              aria-hidden="true"
              className="absolute bottom-[-1px] h-[2px] rounded-full bg-[var(--ink)]"
              style={{
                left: underline.left,
                width: underline.width,
                transition:
                  "left 200ms cubic-bezier(0.2, 0.8, 0.2, 1), width 200ms cubic-bezier(0.2, 0.8, 0.2, 1)",
              }}
            />
          )}
        </nav>

        {/* Compact right status pill */}
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            className={`${toneClass} h-[28px] flex items-center gap-2 pl-2.5 pr-2 rounded-full bg-[var(--surface-1)] border border-[var(--hairline)] hover:border-[var(--hairline-2)] hover:bg-[var(--surface-2)] transition-colors shrink-0`}
            aria-label="Open Hybrid AI controls and telemetry"
          >
            <span
              className={`status-dot ${warmingUp ? "status-dot-live" : ""}`}
            />
            <span className="hidden sm:inline max-w-[240px] truncate text-[12px] font-medium text-[var(--ink)]">
              {pillLabel}
            </span>
            <span className="w-px h-3 bg-[var(--hairline-2)]" />
            {effectiveOnline ? (
              <Wifi
                className="w-3.5 h-3.5 text-[var(--on-device)]"
                aria-label="Online"
              />
            ) : (
              <WifiOff
                className="w-3.5 h-3.5 text-[var(--blunder)]"
                aria-label={simulatedOffline ? "Simulated offline" : "Offline"}
              />
            )}
            <SlidersHorizontal className="w-3.5 h-3.5 text-[var(--ink-3)]" />
          </button>
        </div>
      </div>
    </header>
  );
}
