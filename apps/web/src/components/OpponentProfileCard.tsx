import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2, RefreshCw, ScanSearch } from "lucide-react";
import {
  isBuiltInAgent,
  openingRehearsal,
  shortOpeningName,
  strengthLevelName,
  stripEcoCode,
  type OpponentTwinProfile,
} from "@grounded-chess/chess-core";
import type { OpponentScoutingReport } from "@grounded-chess/hybrid-ai";
import { useApp } from "../context/AppContext";
import { CoachBadgeRow } from "./CoachBadgeRow";
import { OpeningRehearsal } from "./OpeningRehearsal";
import { HelpTip } from "./HelpTip";
import { agentLevelHelp, styleBarHelp } from "../help/helpText";

type ScoutState =
  | { status: "idle" }
  | { status: "loading"; requestId: number }
  | { status: "error"; message: string };

function StyleBar({ label, value }: { label: string; value: number }) {
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100);
  return (
    <div className="grid grid-cols-[84px_minmax(0,1fr)_28px] items-center gap-3">
      <span className="text-[12.5px] text-[var(--ink-2)] min-w-0">
        <HelpTip tip={styleBarHelp(label, pct)}>{label}</HelpTip>
      </span>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        className="h-1.5 rounded-full bg-[var(--surface-3)] overflow-hidden"
      >
        <div
          className="h-full rounded-full bg-[var(--ink)] transition-[width] duration-300"
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className="num text-[11px] text-[var(--ink-3)] text-right">{pct}</span>
    </div>
  );
}

export function OpponentProfileCard({ twin }: { twin: OpponentTwinProfile }) {
  const { coach, scoutingReports, rememberScoutingReport } = useApp();
  // A report is kept for the visit, per opponent and number of imported games,
  // so it is still there after leaving the view and coming back.
  const reportKey = `${twin.id}:${twin.gameCount}`;
  const deck = useMemo(() => openingRehearsal(twin), [twin]);
  const [rehearsalTwin, setRehearsalTwin] = useState<string | null>(null);
  const [scout, setScout] = useState<ScoutState>({ status: "idle" });
  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  // Switching opponents cancels any in-flight scouting request.
  useEffect(() => {
    requestSeqRef.current++;
    abortRef.current?.abort();
    abortRef.current = null;
    setScout({ status: "idle" });
  }, [twin.id]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const runScout = async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const requestId = ++requestSeqRef.current;
    setScout({ status: "loading", requestId });
    try {
      const report = await coach.generateScoutingReport(twin, controller.signal);
      if (controller.signal.aborted || requestSeqRef.current !== requestId) return;
      rememberScoutingReport(reportKey, report);
      setScout({ status: "idle" });
    } catch (err: unknown) {
      if (controller.signal.aborted || requestSeqRef.current !== requestId) return;
      if (err instanceof Error && err.name === "AbortError") return;
      setScout({
        status: "error",
        message: err instanceof Error ? err.message : "Scouting failed",
      });
    }
  };

  const builtIn = isBuiltInAgent(twin);
  const level = builtIn ? strengthLevelName(twin.style.targetElo) : null;
  // A built-in agent's openings are its set lines (no game counts); a twin's are its most played.
  const openings = twin.topOpenings.slice(0, builtIn ? 4 : 3);
  const report = scoutingReports[reportKey] ?? null;

  const scoutState = scout.status === "idle" && report ? "ready" : scout.status;

  return (
    <section className="card p-4" data-scout-state={scoutState}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-[var(--ink)]">
          Opponent Profile
        </h2>
        {report ? (
          <button
            type="button"
            onClick={() => void runScout()}
            disabled={scout.status === "loading"}
            className="icon-btn w-7 h-7 -mr-1 disabled:opacity-60"
            aria-label="Scout again"
            title="Scout again"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        ) : (
          <button
            type="button"
            disabled={scout.status === "loading"}
            onClick={() => void runScout()}
            className="h-8 px-3 inline-flex items-center gap-1.5 rounded-[7px] text-[12.5px] font-medium bg-[var(--cloud-bg)] text-[var(--cloud)] border border-[var(--cloud-line)] hover:brightness-110 disabled:opacity-60 transition"
          >
            {scout.status === "loading" ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <ScanSearch className="w-3.5 h-3.5" />
            )}
            <span>Scout Opponent</span>
          </button>
        )}
      </div>

      {level ? (
        <div className="mt-3.5 flex items-baseline justify-between gap-3 text-[12.5px]">
          <span className="text-[var(--ink-2)]">Level</span>
          <HelpTip tip={agentLevelHelp(twin)} className="text-[var(--ink)] text-right">
            {`R9 · ${level}`}
          </HelpTip>
        </div>
      ) : (
        <div className="mt-3.5 space-y-2">
          <StyleBar label="Aggression" value={twin.style.aggression} />
          <StyleBar label="Trades" value={twin.style.tradeTendency} />
          <StyleBar label="Sharpness" value={twin.style.tacticalSharpness} />
        </div>
      )}

      {openings.length > 0 && (
        <div className="mt-3.5 pt-3 border-t border-[var(--hairline)]">
          <div className="label mb-2">{builtIn ? "Set openings" : "Favorite openings"}</div>
          <ul className="space-y-1">
            {openings.map((o) => (
              <li
                key={`${o.color}-${o.name}`}
                className="h-8 flex items-center justify-between gap-3 px-2.5 rounded-[7px] bg-[var(--surface-2)] border border-[var(--hairline)]"
              >
                <span className="text-[12.5px] text-[var(--ink)] truncate min-w-0">
                  {shortOpeningName(o.name) === stripEcoCode(o.name) ? (
                    stripEcoCode(o.name)
                  ) : (
                    <HelpTip tip={`Full name: ${stripEcoCode(o.name)}.`}>
                      {shortOpeningName(o.name)}
                    </HelpTip>
                  )}
                </span>
                <span className="num text-[11px] text-[var(--ink-3)] shrink-0">
                  {o.color === "w" ? "as White" : "as Black"}
                  {builtIn ? null : ` · ${o.games} ${o.games === 1 ? "game" : "games"}`}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {deck.length > 0 && (
        <button type="button" className="mt-3 w-full rounded-[7px] border border-[var(--hairline-2)] px-3 py-2 text-[13px] font-medium hover:bg-[var(--surface-2)]"
          onClick={() => setRehearsalTwin(twin.id)}>Practise this opponent’s openings</button>
      )}
      {rehearsalTwin === twin.id && deck.length > 0 && (
        <OpeningRehearsal key={reportKey} twin={twin} deck={deck} onClose={() => setRehearsalTwin(null)}/>
      )}

      {scout.status === "loading" && (
        <div className="mt-3.5 pt-3.5 border-t border-[var(--hairline)] space-y-2.5" aria-busy="true">
          <div className="h-5 w-2/3 rounded-[5px] bg-[var(--surface-2)] animate-pulse" />
          <div className="h-3.5 w-full rounded bg-[var(--surface-2)] animate-pulse" />
          <div className="h-3.5 w-5/6 rounded bg-[var(--surface-2)] animate-pulse" />
        </div>
      )}

      {scout.status === "error" && (
        <div className="mt-3.5 pt-3.5 border-t border-[var(--hairline)] flex items-center justify-between gap-3">
          <span className="text-[12.5px] text-[var(--blunder)] truncate" title={scout.message}>
            {scout.message}
          </span>
          <button
            type="button"
            onClick={() => void runScout()}
            className="h-7 px-2.5 shrink-0 rounded-[6px] text-[12px] font-medium text-[var(--ink-2)] border border-[var(--hairline-2)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)] transition-colors"
          >
            Retry
          </button>
        </div>
      )}

      {report && (
        <div className="mt-3.5 pt-3.5 border-t border-[var(--hairline)] space-y-3 fade-up">
          <CoachBadgeRow
            answer={report}
          />
          <h3 className="text-[15px] font-semibold leading-snug tracking-[-0.01em] text-[var(--ink)]">
            {report.headline}
          </h3>
          <p className="text-[13.5px] leading-[1.55] text-[var(--ink-2)] max-w-[62ch]">
            {report.styleSummary}
          </p>
          <div className="grid grid-cols-1 gap-2">
            <div className="p-3 rounded-[8px] bg-[var(--surface-2)] border border-[var(--hairline)] space-y-1.5">
              <div className="label">Key openings</div>
              <div className="text-[13px] leading-snug text-[var(--ink)]">
                {report.keyOpenings}
              </div>
            </div>
            <div className="p-3 rounded-[8px] bg-[var(--surface-2)] border border-[var(--hairline)] space-y-1.5">
              <div className="label" style={{ color: "var(--blunder)" }}>
                Weakness to target
              </div>
              <div className="text-[13px] leading-snug text-[var(--ink)]">
                {report.weaknessToTarget}
              </div>
            </div>
          </div>
          {report.gamePlan.length > 0 && (
            <div className="space-y-2">
              <div className="label">Game plan</div>
              <ol className="space-y-1.5">
                {report.gamePlan.map((step, idx) => (
                  <li
                    key={idx}
                    className="flex items-start gap-2.5 text-[13px] leading-snug text-[var(--ink-2)]"
                  >
                    <span className="num text-[12px] text-[var(--ink-3)] pt-px">
                      {idx + 1}.
                    </span>
                    <span>{step}</span>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
