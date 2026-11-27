import {
  SPEED_PROFILES,
  type SpeedProfileId,
} from "@grounded-chess/chess-core";
import {
  CHROME_NANO_FLAGS_HINT,
  warmUpOnDeviceModel,
  type CoachModeOverride,
} from "@grounded-chess/hybrid-ai";
import { el, pillNode, type PillVariant } from "./dom.js";
import {
  describeExtensionAnswerRoute,
  describeExtensionAppCheckState,
  VALID_SPEED_PROFILES,
  type ExtensionAppCheckState,
  type PopupStateResponse,
  type PopupToBackgroundMessage,
} from "./protocol.js";

const MODE_OPTIONS: ReadonlyArray<{ id: CoachModeOverride; label: string }> = [
  { id: "auto", label: "Auto" },
  { id: "prefer_on_device", label: "Prefer On-Device" },
  { id: "only_on_device", label: "Only On-Device" },
  { id: "prefer_in_cloud", label: "Prefer In-Cloud" },
];

const root = document.getElementById("app");
if (!root) {
  throw new Error("Popup mount element #app not found.");
}

let state: PopupStateResponse | null = null;
let actionError = "";
let busyConnect = false;
let localWarmingUp = false;
let localWarmUpProgress = 0;

function sendMessage<T>(message: PopupToBackgroundMessage): Promise<T> {
  return chrome.runtime.sendMessage(message) as Promise<T>;
}

function formatNanoBadge(current: PopupStateResponse): {
  label: string;
  variant: "ok" | "cloud" | "warm" | "err" | "";
} {
  if (localWarmingUp || current.runtime.warmingUp) {
    const pct = Math.round(
      Math.max(localWarmUpProgress, current.runtime.warmUpProgress) * 100,
    );
    return {
      label: pct > 0 ? `Downloading ${pct}%` : "Warming Up…",
      variant: "warm",
    };
  }
  // The offscreen document is where inference runs, so its view is the truth.
  if (!current.runtime.onDeviceApiPresent) {
    return { label: "Not available here", variant: "" };
  }
  switch (current.runtime.deviceStatus.availability) {
    case "available":
      return { label: "Ready", variant: "ok" };
    case "downloadable":
      return { label: "Downloadable", variant: "warm" };
    case "downloading":
      return { label: "Downloading", variant: "warm" };
    case "unavailable":
      return { label: "Unavailable", variant: "" };
    case "unsupported":
    default:
      return { label: "Not available here", variant: "" };
  }
}

function formatEngineBadge(current: PopupStateResponse): {
  label: string;
  variant: "ok" | "warm" | "err" | "";
} {
  switch (current.runtime.engineState) {
    case "ready":
      return { label: "Ready", variant: "ok" };
    case "loading":
      return { label: "Loading…", variant: "warm" };
    case "error":
      return { label: "Engine Error", variant: "err" };
    case "idle":
    default:
      return { label: "Standby", variant: "" };
  }
}

const APP_CHECK_VARIANT: Record<ExtensionAppCheckState, PillVariant> = {
  off: "",
  no_token: "warm",
  checking: "warm",
  accepted: "ok",
  rejected: "err",
};

function render(): void {
  if (!root) return;
  if (!state) {
    root.replaceChildren(el("div", "status-card", "Loading…"));
    return;
  }

  const current = state;
  const fragment = document.createDocumentFragment();

  // 1. Header
  const header = el("header", "header");
  header.append(el("h1", "title", "Grounded Chess"));
  const connPill = el(
    "span",
    current.connected ? "conn-pill conn-pill--on" : "conn-pill",
  );
  connPill.append(
    el("span", "dot"),
    document.createTextNode(current.connected ? "Connected" : "Idle"),
  );
  header.append(connPill);
  fragment.append(header);

  // 2. Primary Connect / Disconnect action
  const actionRow = el("div", "action-row");
  const connectBtn = el(
    "button",
    current.connected ? "btn btn--disconnect" : "btn btn--primary",
    current.connected
      ? "Disconnect"
      : current.activeTabIsChessCom
        ? "Connect This Chess.com Tab"
        : "Open Chess.com to Connect",
  );
  connectBtn.type = "button";
  connectBtn.disabled =
    busyConnect || (!current.connected && !current.activeTabIsChessCom);
  connectBtn.addEventListener("click", () => {
    void handleToggleConnect();
  });
  actionRow.append(connectBtn);

  if (current.connected && current.activeTabId !== null) {
    const showBtn = el("button", "btn btn--subtle", "Show Panel");
    showBtn.type = "button";
    showBtn.addEventListener("click", () => {
      if (current.activeTabId !== null) {
        void sendMessage({
          type: "POPUP_SHOW_PANEL",
          tabId: current.activeTabId,
        });
      }
    });
    actionRow.append(showBtn);
  }
  fragment.append(actionRow);

  if (actionError) {
    fragment.append(el("p", "error-banner", actionError));
  }

  // 3. Speed Profile Selector
  const speedSection = el("section", "section");
  speedSection.append(el("span", "section-label", "Speed Profile"));
  const speedGrid = el("div", "segmented segmented--4");
  speedGrid.setAttribute("role", "group");
  speedGrid.setAttribute("aria-label", "Speed Profile");
  for (const id of VALID_SPEED_PROFILES) {
    const btn = el("button", "seg-btn", SPEED_PROFILES[id].label);
    btn.type = "button";
    btn.setAttribute("aria-pressed", String(current.speedProfile === id));
    btn.addEventListener("click", () => {
      void handleSpeedChange(id);
    });
    speedGrid.append(btn);
  }
  speedSection.append(speedGrid);
  fragment.append(speedSection);

  // 4. Hybrid Mode Selector
  const modeSection = el("section", "section");
  modeSection.append(el("span", "section-label", "Hybrid Mode"));
  const modeGrid = el("div", "segmented segmented--2");
  modeGrid.setAttribute("role", "group");
  modeGrid.setAttribute("aria-label", "Hybrid Mode");
  for (const opt of MODE_OPTIONS) {
    const btn = el("button", "seg-btn", opt.label);
    btn.type = "button";
    btn.setAttribute("aria-pressed", String(current.modeOverride === opt.id));
    btn.addEventListener("click", () => {
      void handleModeChange(opt.id);
    });
    modeGrid.append(btn);
  }
  modeSection.append(modeGrid);
  fragment.append(modeSection);

  // 5. Live Status Pills (Engine, Gemini Nano + Warm Up, App Check / Sync)
  const statusCard = el("section", "status-card");

  const engineRow = el("div", "status-row");
  const engineMeta = formatEngineBadge(current);
  engineRow.append(
    el("span", "status-name", "Engine"),
    pillNode(engineMeta.label, engineMeta.variant),
  );
  statusCard.append(engineRow);

  const nanoRow = el("div", "status-row");
  const nanoMeta = formatNanoBadge(current);
  nanoRow.append(
    el("span", "status-name", "Gemini Nano"),
    pillNode(nanoMeta.label, nanoMeta.variant),
  );
  statusCard.append(nanoRow);

  const routeRow = el("div", "status-row");
  routeRow.append(
    el("span", "status-name", "Answers"),
    pillNode(
      describeExtensionAnswerRoute(current.runtime.answerRoute),
      current.runtime.answerRoute === "offline_coach" ? "" : "cloud",
    ),
  );
  statusCard.append(routeRow);

  const appCheckRow = el("div", "status-row");
  appCheckRow.append(
    el("span", "status-name", "App Check"),
    pillNode(
      describeExtensionAppCheckState(current.runtime.appCheckState),
      APP_CHECK_VARIANT[current.runtime.appCheckState],
    ),
  );
  statusCard.append(appCheckRow);

  const syncRow = el("div", "status-row");
  const firestore = current.runtime.syncMode === "firestore";
  syncRow.append(
    el("span", "status-name", "Sync"),
    pillNode(firestore ? "Firestore" : "Local Sync", firestore ? "cloud" : "warm"),
  );
  statusCard.append(syncRow);

  if (current.runtime.appCheckState === "no_token" || current.runtime.appCheckState === "rejected") {
    const tokenBtn = el("button", "btn btn--subtle", "Set App Check token");
    tokenBtn.type = "button";
    tokenBtn.addEventListener("click", () => {
      void chrome.runtime.openOptionsPage();
    });
    statusCard.append(tokenBtn);
  }

  if (!current.runtime.deviceStatus.ready) {
    const warmBtn = el(
      "button",
      "btn btn--warmup",
      localWarmingUp || current.runtime.warmingUp
        ? "Warming up Gemini Nano…"
        : "Warm Up Gemini Nano",
    );
    warmBtn.type = "button";
    warmBtn.disabled = localWarmingUp || current.runtime.warmingUp;
    warmBtn.addEventListener("click", () => {
      void handleWarmUpNano();
    });
    statusCard.append(warmBtn);
  }

  fragment.append(statusCard);

  // 6. Footer: Telemetry summary + Open Web Lab link
  const footer = el("footer", "footer");
  const summary = current.runtime.telemetrySummary;
  const statText =
    summary.onDeviceCalls + summary.inCloudCalls > 0
      ? `${summary.onDeviceCalls} on device · ${summary.inCloudCalls} cloud`
      : current.runtime.savedMistakesCount > 0
        ? `${current.runtime.savedMistakesCount} saved drills`
        : "No AI answers yet";
  footer.append(el("span", "telemetry-stat", statText));

  const webLabBtn = el("button", "weblab-link", "Open Web Lab ↗");
  webLabBtn.type = "button";
  webLabBtn.addEventListener("click", () => {
    void chrome.tabs.create({ url: current.webLabUrl });
  });
  footer.append(webLabBtn);
  fragment.append(footer);

  root.replaceChildren(fragment);
}

async function loadState(): Promise<void> {
  try {
    const res = await sendMessage<PopupStateResponse>({
      type: "POPUP_GET_STATE",
    });
    state = res;
    render();
  } catch (err) {
    actionError =
      err instanceof Error ? err.message : "Unable to read extension state.";
    render();
  }
}

async function handleToggleConnect(): Promise<void> {
  if (!state || busyConnect) return;
  busyConnect = true;
  actionError = "";
  render();

  try {
    if (state.connected) {
      state = await sendMessage<PopupStateResponse>({
        type: "POPUP_DISCONNECT",
      });
    } else if (state.activeTabId !== null) {
      const res = await sendMessage<
        PopupStateResponse & { attachOk?: boolean; error?: string }
      >({
        type: "POPUP_CONNECT_TAB",
        tabId: state.activeTabId,
      });
      state = res;
      if (res.attachOk === false && res.error) {
        actionError = res.error;
      }
    }
  } catch (err) {
    actionError = err instanceof Error ? err.message : "Connection failed.";
  } finally {
    busyConnect = false;
    render();
  }
}

async function handleSpeedChange(profile: SpeedProfileId): Promise<void> {
  if (!state || state.speedProfile === profile) return;
  state = { ...state, speedProfile: profile };
  render();
  await sendMessage({ type: "SET_SPEED_PROFILE", profile }).catch(() => undefined);
}

async function handleModeChange(mode: CoachModeOverride): Promise<void> {
  if (!state || state.modeOverride === mode) return;
  state = { ...state, modeOverride: mode };
  render();
  await sendMessage({ type: "SET_MODE_OVERRIDE", mode }).catch(() => undefined);
}

async function handleWarmUpNano(): Promise<void> {
  if (!state || localWarmingUp) return;
  localWarmingUp = true;
  localWarmUpProgress = 0;
  actionError = "";
  render();

  try {
    // Run warm-up directly in the popup click gesture so Chrome grants user activation
    // for downloading the shared extension-origin Gemini Nano model.
    const popupStatus = await warmUpOnDeviceModel(null, (progress) => {
      localWarmUpProgress = progress;
      render();
    });
    // Inference runs in the offscreen document, so show its status, not the popup's.
    const refreshed = await sendMessage<{
      ok?: boolean;
      runtime?: PopupStateResponse["runtime"];
    }>({ type: "REFRESH_RUNTIME_STATUS" }).catch(() => null);
    if (refreshed?.runtime && state) {
      state = { ...state, runtime: refreshed.runtime };
    }
    if (!popupStatus.supported) {
      actionError = CHROME_NANO_FLAGS_HINT;
    } else if (!popupStatus.ready) {
      actionError = popupStatus.detail;
    } else if (refreshed?.runtime && !refreshed.runtime.onDeviceApiPresent) {
      actionError = `Gemini Nano is ready here but not in the extension's background page. Answers: ${describeExtensionAnswerRoute(refreshed.runtime.answerRoute)}.`;
    }
  } catch (err) {
    actionError =
      err instanceof Error ? err.message : "Failed to warm up Gemini Nano.";
  } finally {
    localWarmingUp = false;
    render();
  }
}

void loadState();
