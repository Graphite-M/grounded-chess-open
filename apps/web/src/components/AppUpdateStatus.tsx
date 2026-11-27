import { useEffect } from "react";
import { X } from "lucide-react";
import { useRegisterSW } from "virtual:pwa-register/react";
import { createLogger } from "@grounded-chess/hybrid-ai";

const log = createLogger("pwa");

/** How long "Ready to work offline." stays before it hides itself. */
export const OFFLINE_READY_VISIBLE_MS = 6_000;

/** What the status shows: a waiting new version, a first offline-ready install, or nothing. */
export type AppUpdateNotice = "refresh" | "offline-ready" | null;

export interface AppUpdateStatusViewProps {
  notice: AppUpdateNotice;
  onReload: () => void;
  onDismiss: () => void;
}

/**
 * Service worker state for the status: registers the worker once (production
 * builds only; the dev build's hook is a no-op) and hides the offline-ready
 * note after a few seconds.
 */
export function useAppUpdateStatus(): AppUpdateStatusViewProps {
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    offlineReady: [offlineReady, setOfflineReady],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisterError(error: unknown) {
      log.error("Service worker registration failed", error);
    },
  });

  useEffect(() => {
    if (!offlineReady) return undefined;
    const timer = window.setTimeout(() => setOfflineReady(false), OFFLINE_READY_VISIBLE_MS);
    return () => window.clearTimeout(timer);
  }, [offlineReady, setOfflineReady]);

  return {
    notice: needRefresh ? "refresh" : offlineReady ? "offline-ready" : null,
    onReload: () => {
      // The waiting worker takes over and the page reloads into the new version.
      updateServiceWorker().catch((error: unknown) => {
        log.error("Could not switch to the new version", error);
      });
    },
    onDismiss: () => {
      setNeedRefresh(false);
      setOfflineReady(false);
    },
  };
}

/**
 * Calm bottom-right status (bottom-centre on narrow screens). The live region
 * is always in the page so screen readers announce the text when it appears.
 */
export function AppUpdateStatusView({ notice, onReload, onDismiss }: AppUpdateStatusViewProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed z-40 bottom-4 left-4 right-4 flex justify-center sm:justify-end pointer-events-none"
    >
      {notice !== null && (
        <div className="pointer-events-auto fade-up inline-flex items-center gap-2 min-h-10 max-w-full py-1 pl-3.5 pr-1 rounded-[var(--r-card)] bg-[var(--surface-2)] border border-[var(--hairline-2)] shadow-[var(--shadow-pop)]">
          <span className="text-[13px] text-[var(--ink)]">
            {notice === "refresh" ? "A new version is ready." : "Ready to work offline."}
          </span>
          {notice === "refresh" && (
            <button
              type="button"
              onClick={onReload}
              className="h-7 px-3 rounded-[7px] text-[12.5px] font-semibold bg-[#F2F3F5] text-[#111214] hover:bg-white transition-colors"
            >
              Reload
            </button>
          )}
          <button type="button" onClick={onDismiss} aria-label="Dismiss" className="icon-btn shrink-0">
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}

/** Tells the player when a new version is waiting, and once when the app works offline. */
export function AppUpdateStatus() {
  return <AppUpdateStatusView {...useAppUpdateStatus()} />;
}
