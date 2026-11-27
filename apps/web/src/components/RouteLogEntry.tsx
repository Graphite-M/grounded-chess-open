import { CheckCircle2, XCircle } from "lucide-react";
import { passedCheckLabel, type TelemetryEntry } from "@grounded-chess/hybrid-ai";

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function sourceDot(entry: TelemetryEntry): string {
  return entry.source === "on_device"
    ? "var(--on-device)"
    : entry.source === "in_cloud"
      ? "var(--cloud)"
      : "var(--ink-3)";
}

/**
 * One route log row: when, which task, which model answered, how long it took,
 * the check result, and, when the first choice did not answer, why.
 */
export function RouteLogEntry({ entry }: { entry: TelemetryEntry }) {
  return (
    <li className="relative py-1.5">
      <div className="flex items-center gap-3 min-h-5">
        <span
          className="relative z-[1] w-2 h-2 rounded-full shrink-0 ring-2 ring-[var(--surface-1)]"
          style={{ background: sourceDot(entry) }}
        />
        <span className="num text-[11px] text-[var(--ink-3)] shrink-0">
          {formatTime(entry.timestamp)}
        </span>
        <span className="min-w-0 flex-1 flex items-baseline gap-2">
          <span className="num text-[11px] text-[var(--ink-2)] shrink-0">{entry.task}</span>
          <span className="text-[12px] text-[var(--ink)] truncate" title={entry.modelLabel}>
            {entry.modelLabel}
          </span>
        </span>
        <span className="num text-[11px] text-[var(--ink-2)] text-right min-w-14 whitespace-nowrap shrink-0">
          {entry.modelSource === null ? "—" : `${entry.latencyMs} ms`}
        </span>
        {entry.rejected ? (
          <XCircle
            className="w-3.5 h-3.5 shrink-0 text-[var(--blunder)]"
            aria-label="AI reply rejected"
          />
        ) : (entry.modelSource !== null || entry.savedAnswer !== null) && entry.groundedPassed ? (
          <CheckCircle2
            className="w-3.5 h-3.5 shrink-0 text-[var(--on-device)]"
            aria-label={passedCheckLabel(entry.task)}
          />
        ) : (
          <span aria-hidden="true" className="w-3.5 h-3.5 shrink-0" />
        )}
      </div>
      {entry.fallbackReason && (
        <p className="pl-5 pt-1 text-[11.5px] leading-[1.45] text-[var(--ink-3)]">
          {entry.fallbackReason}
        </p>
      )}
    </li>
  );
}
