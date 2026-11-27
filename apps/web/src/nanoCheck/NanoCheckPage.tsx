import { useCallback, useRef, useState } from "react";
import { Download, Loader2, Play, Square, Flame } from "lucide-react";
import type { AI } from "firebase/ai";
import {
  createNanoCheckSession,
  NANO_CHECK_CASES,
  runNanoCheck,
  type NanoCheckOutcome,
  type NanoCheckRecord,
  type NanoCheckReport,
  type NanoCheckSession,
  type NanoCheckSummary,
} from "@grounded-chess/hybrid-ai";
import { useApp } from "../context/AppContext";
import { nanoCheckFileName } from "./nanoCheckRoute";

const OUTCOME_LABEL: Record<NanoCheckOutcome, string> = {
  accepted: "Accepted",
  rejected: "Rejected",
  timeout: "Timeout",
  unavailable: "Not ready",
  error: "Error",
  cloud_after_rejection: "Cloud after rejection",
  cloud_answered: "Cloud answered",
};

const OUTCOME_COLOR: Record<NanoCheckOutcome, string> = {
  accepted: "var(--best)",
  rejected: "var(--blunder)",
  timeout: "var(--mistake)",
  unavailable: "var(--ink-3)",
  error: "var(--blunder)",
  cloud_after_rejection: "var(--cloud)",
  cloud_answered: "var(--cloud)",
};

function seconds(ms: number | null): string {
  if (ms === null) return "—";
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

function SummaryTable({ summary }: { summary: NanoCheckSummary }) {
  const rows: Array<[string, string]> = [
    ["Positions", String(summary.total)],
    ["Accepted", String(summary.accepted)],
    ["Rejected", String(summary.rejected)],
    ["Timeout", String(summary.timeout)],
    ["Not ready", String(summary.unavailable)],
    ["Error", String(summary.error)],
    ["Median time", seconds(summary.medianLatencyMs)],
    ["Longest time", seconds(summary.maxLatencyMs)],
  ];
  return (
    <table className="text-[13px] border-collapse" data-testid="nano-check-summary">
      <tbody>
        {rows.map(([name, value]) => (
          <tr key={name} className="border-t border-[var(--hairline)]">
            <th scope="row" className="text-left font-medium text-[var(--ink-2)] pr-6 py-1.5">
              {name}
            </th>
            <td className="num text-[var(--ink)] py-1.5">{value}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function RecordRow({ record, index }: { record: NanoCheckRecord; index: number }) {
  return (
    <tr className="border-t border-[var(--hairline)] align-top">
      <td className="num text-[var(--ink-3)] py-2 pr-3">{index}</td>
      <td className="py-2 pr-3">
        <div className="text-[var(--ink)]">{record.label}</div>
        <div className="text-[var(--ink-3)] text-[12px]">{record.category}</div>
      </td>
      <td className="py-2 pr-3 whitespace-nowrap font-semibold" style={{ color: OUTCOME_COLOR[record.outcome] }}>
        {OUTCOME_LABEL[record.outcome]}
      </td>
      <td className="num py-2 pr-3 whitespace-nowrap text-[var(--ink-2)]">{record.latencyMs} ms</td>
      <td className="py-2 text-[var(--ink-2)] max-w-[60ch]">{record.reason ?? record.shownAnswer.explanation}</td>
    </tr>
  );
}

function RecordTable({ records }: { records: readonly NanoCheckRecord[] }) {
  return (
    <table className="w-full text-[13px] border-collapse">
      <thead>
        <tr className="text-left text-[var(--ink-3)] text-[12px]">
          <th className="font-medium pb-1.5 pr-3">#</th>
          <th className="font-medium pb-1.5 pr-3">Position</th>
          <th className="font-medium pb-1.5 pr-3">Result</th>
          <th className="font-medium pb-1.5 pr-3">Time</th>
          <th className="font-medium pb-1.5">Check or answer</th>
        </tr>
      </thead>
      <tbody>
        {records.map((record, index) => (
          <RecordRow key={`${record.mode}-${record.caseId}-${index}`} record={record} index={index + 1} />
        ))}
      </tbody>
    </table>
  );
}

interface CheckSessions {
  ai: AI | null;
  online: boolean;
  only: ReturnType<typeof createNanoCheckSession>;
  auto: ReturnType<typeof createNanoCheckSession> | null;
}

const buttonClass =
  "h-9 px-3.5 inline-flex items-center gap-2 rounded-[7px] text-[13px] font-semibold disabled:opacity-40 transition-colors";
const loadedModule = new URL(import.meta.url).pathname;

export function NanoCheckPage() {
  const { services, policy, deviceStatus, warmingUp, warmUpNano, refreshDeviceStatus, effectiveOnline } = useApp();
  const sessionsRef = useRef<CheckSessions | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [records, setRecords] = useState<NanoCheckRecord[]>([]);
  const [report, setReport] = useState<(NanoCheckReport & { modulePath: string; warmUpMs: number | null }) | null>(null);
  const warmUpMs = useRef<number | null>(null);
  const busy = useRef(false);
  const [warmingSession, setWarmingSession] = useState(false);
  const [running, setRunning] = useState(false);
  const [warmed, setWarmed] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const ensureSessions = useCallback((): CheckSessions => {
    const ai = services?.ai ?? null;
    const current = sessionsRef.current;
    if (current && current.ai === ai && current.online === effectiveOnline) return current;
    const created: CheckSessions = {
      ai,
      online: effectiveOnline,
      only: createNanoCheckSession({ ai, policy, mode: "only_on_device" }),
      auto: ai && effectiveOnline ? createNanoCheckSession({ ai, policy, mode: "auto" }) : null,
    };
    sessionsRef.current = created;
    return created;
  }, [services, policy, effectiveOnline]);

  const warmUp = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setWarmingSession(true);
    warmUpMs.current = null;
    setFailure(null);
    setWarmed(null);
    try {
      if (!deviceStatus.ready) {
        await warmUpNano();
        await refreshDeviceStatus();
      }
      const outcome = await ensureSessions().only.coach.warmUpDeviceGeneration();
      warmUpMs.current = outcome.kind === "done" ? outcome.generationMs : null;
      setWarmed(
        outcome.kind === "done" ? `Gemini Nano loaded in ${seconds(outcome.generationMs)}` : outcome.reason,
      );
    } catch (err: unknown) {
      setFailure(err instanceof Error ? err.message : "Warm up failed");
    } finally {
      setWarmingSession(false);
      busy.current = false;
    }
  }, [deviceStatus.ready, ensureSessions, refreshDeviceStatus, warmUpNano]);

  const run = useCallback(async () => {
    if (busy.current) return;
    const sessions = ensureSessions();
    busy.current = true;
    const controller = new AbortController();
    abortRef.current = controller;
    setRecords([]);
    setReport(null);
    setFailure(null);
    setRunning(true);
    try {
      const only: NanoCheckSession = sessions.only.session;
      const result = await runNanoCheck({
        sessions: { only_on_device: only, auto: sessions.auto?.session ?? null },
        userAgent: navigator.userAgent,
        signal: controller.signal,
        onRecord: (record) => setRecords((current) => [...current, record]),
      });
      setReport({ ...result, modulePath: loadedModule, warmUpMs: warmUpMs.current });
    } catch (err: unknown) {
      setFailure(err instanceof Error ? err.message : "The check stopped");
    } finally {
      setRunning(false);
      busy.current = false;
    }
  }, [ensureSessions]);

  const download = useCallback(() => {
    if (!report) return;
    const file = {
      ...report,
      device: { availability: deviceStatus.availability, detail: deviceStatus.detail },
    };
    const blob = new Blob([JSON.stringify(file, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = nanoCheckFileName(report.finishedAt);
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }, [report, deviceStatus.availability, deviceStatus.detail]);

  const autoAttempts = report?.auto.attempts ?? [];

  return (
    <main className="min-h-screen bg-[var(--bg)] text-[var(--ink)] px-4 py-8" data-testid="nano-check">
      <div className="mx-auto max-w-[980px] space-y-6">
        <h1 className="text-[20px] font-semibold">Gemini Nano check</h1>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => void warmUp()}
            disabled={running || warmingSession || warmingUp}
            className={`${buttonClass} bg-[var(--surface-2)] border border-[var(--hairline-2)] hover:bg-[var(--surface-3)] text-[var(--ink)]`}
          >
            {warmingSession || warmingUp ? <Loader2 className="w-4 h-4 animate-spin" /> : <Flame className="w-4 h-4" />}
            Warm up
          </button>
          <button
            type="button"
            onClick={() => void run()}
            disabled={running || warmingSession || warmingUp}
            className={`${buttonClass} bg-[#F2F3F5] text-[#111214] hover:bg-white`}
          >
            {running ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
            {report ? "Run again" : "Run"}
          </button>
          {running && (
            <button
              type="button"
              onClick={() => abortRef.current?.abort()}
              className={`${buttonClass} bg-[var(--surface-2)] border border-[var(--hairline-2)] text-[var(--ink)]`}
            >
              <Square className="w-4 h-4" />
              Stop
            </button>
          )}
          <button
            type="button"
            onClick={download}
            disabled={!report}
            className={`${buttonClass} bg-[var(--surface-2)] border border-[var(--hairline-2)] hover:bg-[var(--surface-3)] text-[var(--ink)]`}
          >
            <Download className="w-4 h-4" />
            Download results (JSON)
          </button>
        </div>

        <div className="text-[13px] text-[var(--ink-2)] space-y-1" aria-live="polite">
          <div>Build <code>{loadedModule}</code></div>
          <div>
            Gemini Nano: <span className="text-[var(--ink)]">{deviceStatus.availability}</span>
            {warmed ? ` · ${warmed}` : ""}
          </div>
          {running && (
            <div>
              Position {Math.min(records.length + 1, NANO_CHECK_CASES.length)} of {NANO_CHECK_CASES.length}
            </div>
          )}
          {failure && <div className="text-[var(--blunder)]">{failure}</div>}
        </div>

        {report && <SummaryTable summary={report.summary} />}
        {records.length > 0 && <RecordTable records={records} />}

        {report && (
          <section className="space-y-2" data-testid="nano-check-auto">
            <h2 className="text-[15px] font-semibold">Cloud after a Gemini Nano rejection</h2>
            <p className="text-[13px] text-[var(--ink-2)]">{report.auto.note}</p>
            {autoAttempts.length > 0 && <RecordTable records={autoAttempts} />}
          </section>
        )}
      </div>
    </main>
  );
}
