import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import {
  Cpu,
  Download,
  LogIn,
  LogOut,
  RefreshCw,
  Trash2,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import {
  describeAppCheckMode,
  formatMeasured,
  type CoachModeOverride,
} from "@grounded-chess/hybrid-ai";
import { useApp } from "../context/AppContext";
import { RouteLogEntry } from "./RouteLogEntry";

type ModeSegment = "auto" | "device" | "cloud";

const MODE_SEGMENTS: Array<{
  id: ModeSegment;
  label: string;
  target: CoachModeOverride;
  title: string;
}> = [
  { id: "auto", label: "Auto", target: "auto", title: "Auto (Remote Config)" },
  {
    id: "device",
    label: "On-Device",
    target: "prefer_on_device",
    title: "Prefer On-Device",
  },
  {
    id: "cloud",
    label: "Cloud",
    target: "prefer_in_cloud",
    title: "Prefer In-Cloud",
  },
];

function segmentFor(mode: CoachModeOverride): ModeSegment {
  if (mode === "prefer_on_device" || mode === "only_on_device") return "device";
  if (mode === "prefer_in_cloud") return "cloud";
  return "auto";
}

const SEGMENT_ACTIVE: Record<ModeSegment, string> = {
  auto: "bg-[var(--surface-3)] text-[var(--ink)] border-[var(--hairline-2)]",
  device:
    "bg-[var(--on-device-bg)] text-[var(--on-device)] border-[var(--on-device-line)]",
  cloud: "bg-[var(--cloud-bg)] text-[var(--cloud)] border-[var(--cloud-line)]",
};

const EASE = "ease-[cubic-bezier(0.2,0.8,0.2,1)]";

function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: () => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={onChange}
      className={`relative inline-flex h-[18px] w-8 shrink-0 items-center rounded-full border transition-colors duration-150 disabled:opacity-40 ${
        checked
          ? "bg-[var(--ink)] border-[var(--ink)]"
          : "bg-[var(--surface-3)] border-[var(--hairline-2)]"
      }`}
    >
      <span
        className={`absolute top-1/2 h-3.5 w-3.5 -translate-y-1/2 rounded-full shadow-[0_1px_2px_rgba(0,0,0,0.45)] transition-[left,background-color] duration-150 ${EASE} ${
          checked ? "left-[15px] bg-[#111214]" : "left-[1px] bg-[var(--ink-2)]"
        }`}
      />
    </button>
  );
}

function Section({
  label,
  aside,
  children,
}: {
  label: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="px-5 py-4 space-y-3">
      <div className="flex items-center justify-between gap-2 min-h-6">
        <h3 className="label">{label}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Row({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 min-h-8">
      <span className="text-[13px] text-[var(--ink-2)] truncate">{label}</span>
      {children}
    </div>
  );
}

const ghostBtn =
  "inline-flex items-center justify-center gap-1.5 h-8 px-3 rounded-[7px] text-[12px] font-medium border border-[var(--hairline-2)] bg-[var(--surface-2)] text-[var(--ink)] hover:bg-[var(--surface-3)] disabled:opacity-40 transition-colors";

export function HybridDrawer() {
  const {
    drawerOpen,
    setDrawerOpen,
    services,
    policy,
    refreshPolicy,
    modeOverride,
    setModeOverride,
    browserOnline,
    simulatedOffline,
    setSimulatedOffline,
    effectiveOnline,
    deviceStatus,
    refreshDeviceStatus,
    warmingUp,
    warmUpProgress,
    warmUpError,
    warmUpGenerationMs,
    warmUpNano,
    authUser,
    syncMode,
    authBusy,
    authError,
    signInWithGoogle,
    signOut,
    telemetryEntries,
    telemetrySummary,
    clearTelemetry,
  } = useApp();

  // The page behind the open drawer is inert (see AppLayout), so focus moves
  // into the drawer, Escape closes it, and focus returns to the opener.
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    if (!drawerOpen) return;
    // Read before the browser moves focus out of the now inert page, then
    // release it at once: a focused control inside the aria-hidden page makes
    // Chrome warn and ignore aria-hidden.
    const opener = document.activeElement;
    returnFocusRef.current = opener instanceof HTMLElement ? opener : null;
    if (opener instanceof HTMLElement && !opener.closest('[role="dialog"]')) opener.blur();
    // The drawer stays `visibility: hidden` for the first frames of its slide-in
    // transition, where focus() does nothing, so try again each frame until
    // the close button has focus (for at most about half a second).
    let frame = 0;
    let tries = 0;
    const focusCloseButton = () => {
      const button = closeButtonRef.current;
      button?.focus();
      if (button && document.activeElement !== button && ++tries < 30) {
        frame = requestAnimationFrame(focusCloseButton);
      }
    };
    frame = requestAnimationFrame(focusCloseButton);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDrawerOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [drawerOpen, setDrawerOpen]);

  useEffect(() => {
    if (drawerOpen) return;
    const opener = returnFocusRef.current;
    returnFocusRef.current = null;
    if (opener?.isConnected) opener.focus();
  }, [drawerOpen]);

  const appCheckLabel = describeAppCheckMode(services?.appCheckMode ?? "disabled");
  const appCheckProblem =
    services?.appCheckMode === "not_configured" || services?.appCheckMode === "failed";

  const activeSegment = segmentFor(modeOverride);

  // Latency sparkline of real model answers only (chronological, last 32).
  const sparkData = telemetryEntries
    .filter((e) => e.modelSource !== null)
    .slice(-32)
    .map((e) => e.latencyMs);
  const sparkW = 400;
  const sparkH = 32;
  const sparkMax = Math.max(1, ...sparkData);
  const sparkPoints =
    sparkData.length > 1
      ? sparkData
          .map((v, i) => {
            const x = (i / (sparkData.length - 1)) * sparkW;
            const y = sparkH - 2 - (v / sparkMax) * (sparkH - 4);
            return `${x.toFixed(1)},${y.toFixed(1)}`;
          })
          .join(" ")
      : null;

  const policyRows: Array<[string, ReactNode]> = [
    ["hybrid_inference_mode", policy.hybridInferenceMode],
    ["cloud_fallback_model", policy.cloudFallbackModel],
    ["cloud_deep_review_model", policy.cloudDeepReviewModel],
    ["deep_review_min_moves", policy.deepReviewMinMoves],
    ["stockfish_quick_ms", `${policy.stockfishQuickMs} ms`],
    ["stockfish_deep_ms", `${policy.stockfishDeepMs} ms`],
  ];

  const networkLabel = simulatedOffline
    ? "Simulated offline"
    : browserOnline
      ? "Online"
      : "Browser offline";
  // Downloading the model needs the network, so offline it waits for a connection.
  const warmUpBlocked = !effectiveOnline && !deviceStatus.ready;

  return (
    <div
      className={`fixed inset-0 z-50 ${drawerOpen ? "" : "pointer-events-none"}`}
      aria-hidden={!drawerOpen}
      inert={!drawerOpen}
    >
      {/* Scrim */}
      <div
        className={`absolute inset-0 bg-black/55 backdrop-blur-[4px] transition-[opacity,visibility] duration-[260ms] ${EASE} ${
          drawerOpen ? "opacity-100 visible" : "opacity-0 invisible"
        }`}
        onClick={() => setDrawerOpen(false)}
      />

      <aside
        className={`absolute right-0 top-0 h-full w-full sm:w-[440px] bg-[var(--surface-1)] border-l border-[var(--hairline)] shadow-[var(--shadow-pop)] flex flex-col overflow-hidden transition-[transform,visibility] duration-[260ms] ${EASE} ${
          drawerOpen ? "translate-x-0 visible" : "translate-x-full invisible"
        }`}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Hybrid Telemetry and Controls"
      >
        {/* Header */}
        <div className="h-[52px] px-5 border-b border-[var(--hairline)] flex items-center justify-between shrink-0">
          <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-[var(--ink)]">
            Hybrid AI
          </h2>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={() => setDrawerOpen(false)}
            className="icon-btn -mr-1.5"
            aria-label="Close drawer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto divide-y divide-[var(--hairline)]">
          {/* Mode */}
          <Section
            label="Mode"
            aside={
              <span
                className={`pill ${effectiveOnline ? "tone-device" : "tone-blunder"}`}
              >
                {effectiveOnline ? (
                  <Wifi className="w-3 h-3" />
                ) : (
                  <WifiOff className="w-3 h-3" />
                )}
                {networkLabel}
              </span>
            }
          >
            <div
              role="radiogroup"
              aria-label="Hybrid inference mode"
              className="grid grid-cols-3 gap-1 h-9 p-[3px] rounded-[8px] bg-[var(--surface-2)] border border-[var(--hairline)]"
            >
              {MODE_SEGMENTS.map((seg) => {
                const active = activeSegment === seg.id;
                return (
                  <button
                    key={seg.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    title={seg.title}
                    onClick={() => {
                      if (!active) setModeOverride(seg.target);
                    }}
                    className={`rounded-[6px] text-[12px] font-medium border transition-colors duration-150 ${
                      active
                        ? SEGMENT_ACTIVE[seg.id]
                        : "border-transparent text-[var(--ink-2)] hover:text-[var(--ink)]"
                    }`}
                  >
                    {seg.label}
                  </button>
                );
              })}
            </div>

            <div className="space-y-1">
              <Row label="On-device only">
                <Switch
                  label="Only On-Device (Offline)"
                  checked={modeOverride === "only_on_device"}
                  onChange={() =>
                    setModeOverride(
                      modeOverride === "only_on_device"
                        ? "prefer_on_device"
                        : "only_on_device",
                    )
                  }
                />
              </Row>
              <Row label="Simulate offline">
                <Switch
                  label="Simulate offline"
                  checked={simulatedOffline}
                  onChange={() => setSimulatedOffline(!simulatedOffline)}
                />
              </Row>
            </div>
          </Section>

          {/* On-device model */}
          <Section
            label="Gemini Nano"
            aside={
              <span
                className={`pill ${
                  deviceStatus.ready
                    ? "tone-device"
                    : deviceStatus.canDownload
                      ? "tone-cloud"
                      : ""
                }`}
              >
                <Cpu className="w-3 h-3" />
                {deviceStatus.availability}
              </span>
            }
          >
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={warmingUp || warmUpBlocked}
                onClick={() => void warmUpNano()}
                className={`${ghostBtn} flex-1`}
              >
                <Download className="w-3.5 h-3.5 text-[var(--on-device)]" />
                <span>
                  {warmingUp
                    ? `Warming up… ${warmUpProgress ?? 0}%`
                    : "Warm Up Gemini Nano"}
                </span>
              </button>
              <button
                type="button"
                onClick={() => void refreshDeviceStatus()}
                className="icon-btn"
                aria-label="Refresh device model status"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            </div>

            {warmUpProgress !== null && (
              <div className="flex items-center gap-3">
                <div className="h-1 flex-1 rounded-full bg-[var(--surface-3)] overflow-hidden">
                  <div
                    className="h-full bg-[var(--on-device)] transition-all duration-200"
                    style={{ width: `${warmUpProgress}%` }}
                  />
                </div>
                <span className="num text-[11px] text-[var(--ink-2)] w-9 text-right">
                  {warmUpProgress}%
                </span>
              </div>
            )}

            {warmUpGenerationMs !== null && (
              <div className="flex items-center justify-between text-[12px] text-[var(--ink-2)]">
                <span>Model loaded in</span>
                <span className="num">{(warmUpGenerationMs / 1000).toFixed(1)} s</span>
              </div>
            )}

            {warmUpError && (
              <div className="text-[12px] text-[var(--blunder)]">
                {warmUpError}
              </div>
            )}

            {(deviceStatus.availability === "unsupported" ||
              deviceStatus.availability === "unavailable") &&
              deviceStatus.chromeFlagsHint && (
                <p className="text-[12px] leading-[1.5] text-[var(--ink-3)]">
                  {deviceStatus.chromeFlagsHint}
                </p>
              )}
          </Section>

          {/* Telemetry */}
          <Section
            label="Telemetry"
            aside={
              telemetryEntries.length > 0 ? (
                <button
                  type="button"
                  onClick={clearTelemetry}
                  className="icon-btn !w-7 !h-7"
                  aria-label="Clear telemetry"
                  title="Clear"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              ) : null
            }
          >
            <div className="grid grid-cols-2 gap-px rounded-[8px] overflow-hidden bg-[var(--hairline)] border border-[var(--hairline)]">
              {[
                {
                  label: "On-Device",
                  value: telemetrySummary.onDeviceCalls,
                  color: "var(--on-device)",
                },
                {
                  label: "Cloud",
                  value: telemetrySummary.inCloudCalls,
                  color: "var(--cloud)",
                },
                {
                  label: "Avg latency",
                  value:
                    telemetrySummary.avgLatencyMs === null ? (
                      "—"
                    ) : (
                      <>
                        {telemetrySummary.avgLatencyMs}
                        <span className="text-[12px] text-[var(--ink-3)] ml-1">
                          ms
                        </span>
                      </>
                    ),
                  color: "var(--ink)",
                },
                {
                  label: "Passed check",
                  value: formatMeasured(
                    telemetrySummary.moveCheckPassRate,
                    (rate) => `${Math.round(rate * 100)}%`,
                  ),
                  color: "var(--ink)",
                },
              ].map((stat) => (
                <div
                  key={stat.label}
                  className="bg-[var(--surface-2)] px-3.5 py-3 space-y-1.5"
                >
                  <div className="label">{stat.label}</div>
                  <div
                    className="num text-[20px] font-semibold leading-none"
                    style={{ color: stat.color }}
                  >
                    {stat.value}
                  </div>
                </div>
              ))}
            </div>

            <svg
              viewBox={`0 0 ${sparkW} ${sparkH}`}
              preserveAspectRatio="none"
              className="w-full h-8 block"
              role="img"
              aria-label="Latency sparkline"
            >
              <line
                x1="0"
                x2={sparkW}
                y1={sparkH - 1}
                y2={sparkH - 1}
                stroke="var(--hairline-2)"
                strokeWidth="1"
                vectorEffect="non-scaling-stroke"
              />
              {sparkPoints && (
                <polyline
                  points={sparkPoints}
                  fill="none"
                  stroke="var(--ink-2)"
                  strokeWidth="1.5"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                />
              )}
            </svg>
          </Section>

          {/* Route log */}
          <Section label="Route log">
            {telemetryEntries.length === 0 ? (
              <div className="text-[12px] text-[var(--ink-3)] py-2">
                No calls yet
              </div>
            ) : (
              <ol className="relative">
                <span
                  aria-hidden
                  className="absolute left-[3.5px] top-2 bottom-2 w-px bg-[var(--hairline-2)]"
                />
                {[...telemetryEntries]
                  .reverse()
                  .slice(0, 20)
                  .map((entry) => (
                    <RouteLogEntry key={entry.id} entry={entry} />
                  ))}
              </ol>
            )}
          </Section>

          {/* Remote Config */}
          <Section
            label="Remote Config"
            aside={
              <div className="flex items-center gap-1">
                <span className="pill">{policy.source}</span>
                <button
                  type="button"
                  onClick={() => void refreshPolicy()}
                  className="icon-btn !w-7 !h-7"
                  aria-label="Refresh Remote Config"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
              </div>
            }
          >
            <dl className="space-y-1.5">
              {policyRows.map(([key, value]) => (
                <div
                  key={key}
                  className="flex items-center justify-between gap-3"
                >
                  <dt className="num text-[11px] text-[var(--ink-3)] truncate">
                    {key}
                  </dt>
                  <dd className="num text-[11px] text-[var(--ink)] text-right truncate">
                    {value}
                  </dd>
                </div>
              ))}
            </dl>
          </Section>

          {/* Account */}
          <Section label="Account">
            <div className="space-y-1">
              <Row label="App Check">
                <span className={`pill ${appCheckProblem ? "tone-blunder" : ""}`}>
                  {appCheckLabel}
                </span>
              </Row>
              {services?.appCheckDetail && (
                <p className="text-[12px] leading-[1.5] text-[var(--ink-3)]">
                  {services.appCheckDetail}
                </p>
              )}
              <Row label="Sync">
                <span className="pill">
                  {syncMode === "firestore" ? "Firestore Sync" : "Local Cache"}
                </span>
              </Row>
            </div>

            <div className="pt-3 border-t border-[var(--hairline)] flex items-center justify-between gap-3">
              <div
                className="min-w-0 text-[13px] font-medium text-[var(--ink)] truncate"
                title={authUser ? authUser.uid : undefined}
              >
                {authUser
                  ? authUser.isAnonymous
                    ? "Anonymous Session"
                    : authUser.displayName || authUser.email || "Google User"
                  : "Local Session"}
              </div>

              {authUser && !authUser.isAnonymous ? (
                <button
                  type="button"
                  disabled={authBusy}
                  onClick={() => void signOut()}
                  className={ghostBtn}
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Sign Out</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={authBusy || !services?.configured}
                  onClick={() => void signInWithGoogle()}
                  className="inline-flex items-center gap-1.5 h-8 px-3 rounded-[7px] text-[12px] font-semibold bg-[#F2F3F5] text-[#111214] hover:bg-white disabled:opacity-40 transition-colors"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  <span>Sign in with Google</span>
                </button>
              )}
            </div>
            {authError && (
              <div className="text-[12px] text-[var(--blunder)]">
                {authError}
              </div>
            )}
          </Section>
        </div>
      </aside>
    </div>
  );
}
