import {
  resolveLiveAssistPolicy,
  type SpeedProfileId,
} from "@grounded-chess/chess-core";
import type { CoachModeOverride } from "@grounded-chess/hybrid-ai";
import {
  DEFAULT_MODE_OVERRIDE,
  DEFAULT_SPEED_PROFILE,
  DEFAULT_WEB_LAB_URL,
  INITIAL_RUNTIME_STATUS,
  isChessComUrl,
  isFromExtensionPage,
  overlayCarriesEngineOutput,
  isCoachModeOverride,
  isSpeedProfileId,
  normalizeDebugTokenInput,
  OFFSCREEN_PAGE,
  OPTIONS_PAGE,
  STORAGE_KEYS,
  type BackgroundToContentMessage,
  type BackgroundToOffscreenMessage,
  type ContentToBackgroundMessage,
  type OffscreenRuntimeStatus,
  type OffscreenSettingsResponse,
  type OffscreenToBackgroundMessage,
  type OptionsStateResponse,
  type OptionsToBackgroundMessage,
  type OverlayView,
  type PopupStateResponse,
  type PopupToBackgroundMessage,
} from "./protocol.js";

const OFFSCREEN_PATH = OFFSCREEN_PAGE;

let hydrated = false;
let hydratePromise: Promise<void> | null = null;
let offscreenCreating: Promise<void> | null = null;

let connectedTabId: number | null = null;
let speedProfile: SpeedProfileId = DEFAULT_SPEED_PROFILE;
let modeOverride: CoachModeOverride = DEFAULT_MODE_OVERRIDE;
let lastOverlayView: OverlayView | null = null;
let runtimeStatus: OffscreenRuntimeStatus = { ...INITIAL_RUNTIME_STATUS };

async function hydrateState(): Promise<void> {
  if (hydrated) return;
  if (!hydratePromise) {
    hydratePromise = (async () => {
      try {
        const stored = await chrome.storage.local.get([
          STORAGE_KEYS.connectedTabId,
          STORAGE_KEYS.speedProfile,
          STORAGE_KEYS.modeOverride,
        ]);
        const storedProfile = stored[STORAGE_KEYS.speedProfile];
        if (isSpeedProfileId(storedProfile)) {
          speedProfile = storedProfile;
        }
        const storedMode = stored[STORAGE_KEYS.modeOverride];
        if (isCoachModeOverride(storedMode)) {
          modeOverride = storedMode;
        }
        const storedTab = stored[STORAGE_KEYS.connectedTabId];
        if (typeof storedTab === "number" && Number.isInteger(storedTab)) {
          try {
            const tab = await chrome.tabs.get(storedTab);
            if (isChessComUrl(tab.url)) {
              connectedTabId = storedTab;
            } else {
              connectedTabId = null;
              await chrome.storage.local.remove(STORAGE_KEYS.connectedTabId);
            }
          } catch {
            connectedTabId = null;
            await chrome.storage.local.remove(STORAGE_KEYS.connectedTabId);
          }
        }
      } catch {
        // Storage unavailable; proceed with defaults.
      }
      hydrated = true;
      updateActionBadge();
    })();
  }
  return hydratePromise;
}

function updateActionBadge(): void {
  if (connectedTabId !== null) {
    void chrome.action.setBadgeText({ text: "ON" }).catch(() => undefined);
    void chrome.action
      .setBadgeBackgroundColor({ color: "#195e47" })
      .catch(() => undefined);
  } else {
    void chrome.action.setBadgeText({ text: "" }).catch(() => undefined);
  }
}

async function hasOffscreenDocument(): Promise<boolean> {
  const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_PATH);
  if (typeof chrome.runtime.getContexts === "function") {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
      documentUrls: [offscreenUrl],
    });
    return contexts.length > 0;
  }
  return false;
}

async function ensureOffscreenDocument(): Promise<void> {
  if (await hasOffscreenDocument()) return;
  if (offscreenCreating) {
    await offscreenCreating;
    return;
  }

  offscreenCreating = (async () => {
    try {
      await chrome.offscreen.createDocument({
        url: OFFSCREEN_PATH,
        reasons: [chrome.offscreen.Reason.WORKERS],
        justification:
          "Run Stockfish 19 WASM engine and Firebase AI Logic hybrid inference",
      });
    } catch (error) {
      // Ignore error if an offscreen document already exists from a concurrent wake.
      const msg = error instanceof Error ? error.message : String(error);
      if (!msg.toLowerCase().includes("single offscreen")) {
        throw error;
      }
    } finally {
      offscreenCreating = null;
    }
  })();

  await offscreenCreating;
}

async function readAppCheckDebugToken(): Promise<string | null> {
  try {
    const stored = await chrome.storage.local.get(STORAGE_KEYS.appCheckDebugToken);
    const value = stored[STORAGE_KEYS.appCheckDebugToken];
    return typeof value === "string" && value.trim() ? value.trim() : null;
  } catch {
    return null;
  }
}

/**
 * App Check reads the debug token once, when Firebase starts in the offscreen
 * document, so a new token needs a new document. The content script resends
 * its board within seconds, and the new document applies the fair-play rule
 * again before any engine search.
 */
async function restartOffscreenDocument(): Promise<void> {
  if (await hasOffscreenDocument()) {
    await chrome.offscreen.closeDocument().catch(() => undefined);
  }
  runtimeStatus = { ...INITIAL_RUNTIME_STATUS };
  await ensureOffscreenDocument();
  if (connectedTabId !== null) {
    await sendToOffscreen({
      target: "offscreen",
      type: "OFFSCREEN_CONFIG",
      speedProfile,
      modeOverride,
      reanalyze: false,
    });
  }
}

async function getOptionsState(): Promise<OptionsStateResponse> {
  const statusRes = await sendToOffscreen<{
    ok?: boolean;
    status?: OffscreenRuntimeStatus;
  }>({ target: "offscreen", type: "OFFSCREEN_GET_STATUS" }).catch(() => null);
  if (statusRes?.status) {
    runtimeStatus = statusRes.status;
  }
  return {
    ok: true,
    hasToken: (await readAppCheckDebugToken()) !== null,
    runtime: runtimeStatus,
  };
}

async function sendToOffscreen<T = unknown>(
  message: BackgroundToOffscreenMessage,
): Promise<T | null> {
  await ensureOffscreenDocument();
  return chrome.runtime.sendMessage(message).catch(() => null) as Promise<T | null>;
}

async function sendToTab(
  tabId: number,
  message: BackgroundToContentMessage,
): Promise<boolean> {
  try {
    await chrome.tabs.sendMessage(tabId, message);
    return true;
  } catch {
    return false;
  }
}

async function detachCurrentTab(): Promise<void> {
  const previous = connectedTabId;
  connectedTabId = null;
  lastOverlayView = null;
  await chrome.storage.local.remove(STORAGE_KEYS.connectedTabId);
  updateActionBadge();

  if (previous !== null) {
    await sendToTab(previous, { type: "EXT_DETACH" });
  }
  if (await hasOffscreenDocument()) {
    await chrome.runtime
      .sendMessage({
        target: "offscreen",
        type: "OFFSCREEN_RESET",
      } satisfies BackgroundToOffscreenMessage)
      .catch(() => undefined);
  }
}

async function attachTab(
  tabId: number,
): Promise<{ ok: boolean; error?: string }> {
  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    return { ok: false, error: "Tab is no longer open." };
  }

  if (!isChessComUrl(tab.url)) {
    return { ok: false, error: "Open a Chess.com game or analysis tab first." };
  }

  if (connectedTabId !== null && connectedTabId !== tabId) {
    await sendToTab(connectedTabId, { type: "EXT_DETACH" });
  }

  connectedTabId = tabId;
  lastOverlayView = null;
  await chrome.storage.local.set({ [STORAGE_KEYS.connectedTabId]: tabId });
  updateActionBadge();

  await sendToOffscreen({ target: "offscreen", type: "OFFSCREEN_RESET" });
  await sendToOffscreen({
    target: "offscreen",
    type: "OFFSCREEN_CONFIG",
    speedProfile,
    modeOverride,
    reanalyze: false,
  });

  const delivered = await sendToTab(tabId, {
    type: "EXT_ATTACH",
    speedProfile,
    modeOverride,
  });
  if (!delivered) {
    return {
      ok: false,
      error: "Reload this Chess.com tab once to activate the content script.",
    };
  }
  return { ok: true };
}

async function getPopupState(explicitTabId?: number): Promise<PopupStateResponse> {
  let activeTab: chrome.tabs.Tab | undefined;
  if (typeof explicitTabId === "number") {
    activeTab = await chrome.tabs.get(explicitTabId).catch(() => undefined);
  } else {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    activeTab = tabs[0];
  }

  const activeTabId = activeTab?.id ?? null;
  const activeTabUrl = activeTab?.url ?? "";
  const activeTabIsChessCom = isChessComUrl(activeTabUrl);

  // Pull fresh status from offscreen document so popup always shows real Gemini Nano + Stockfish state.
  const statusRes = await sendToOffscreen<{
    ok?: boolean;
    status?: OffscreenRuntimeStatus;
  }>({
    target: "offscreen",
    type: "OFFSCREEN_GET_STATUS",
  }).catch(() => null);
  if (statusRes?.status) {
    runtimeStatus = statusRes.status;
  }

  return {
    ok: true,
    connected: connectedTabId !== null && connectedTabId === activeTabId,
    connectedTabId,
    activeTabId,
    activeTabIsChessCom,
    activeTabUrl,
    speedProfile,
    modeOverride,
    runtime: runtimeStatus,
    overlayStatus: lastOverlayView?.status ?? null,
    webLabUrl: DEFAULT_WEB_LAB_URL,
  };
}

type IncomingMessage =
  | ContentToBackgroundMessage
  | PopupToBackgroundMessage
  | OptionsToBackgroundMessage
  | OffscreenToBackgroundMessage;

chrome.runtime.onMessage.addListener(
  (rawMessage: unknown, sender, sendResponse) => {
    if (!rawMessage || typeof rawMessage !== "object") return;
    // Ignore messages explicitly addressed to the offscreen runtime.
    if (
      "target" in rawMessage &&
      (rawMessage as { target?: string }).target === "offscreen"
    ) {
      return;
    }
    const message = rawMessage as IncomingMessage;

    void (async () => {
      await hydrateState();

      switch (message.type) {
        case "CONTENT_READY": {
          const tabId = sender.tab?.id ?? null;
          const isConnected = tabId !== null && tabId === connectedTabId;
          // Fail closed after a reload: never replay engine output onto a page where
          // help is not allowed without fresh game-over evidence.
          const replayable =
            lastOverlayView !== null &&
            (resolveLiveAssistPolicy(message.path, { gameOver: false }).allowed ||
              !overlayCarriesEngineOutput(lastOverlayView));
          sendResponse({
            ok: true,
            connected: isConnected,
            speedProfile,
            modeOverride,
            overlayView: isConnected && replayable ? lastOverlayView : null,
          });
          return;
        }

        case "BOARD_SNAPSHOT": {
          const tabId = sender.tab?.id ?? null;
          if (tabId === null || tabId !== connectedTabId) {
            sendResponse({ ok: false });
            return;
          }
          await sendToOffscreen({
            target: "offscreen",
            type: "OFFSCREEN_SNAPSHOT",
            tabId,
            snapshot: message.snapshot,
            error: message.error,
            path: message.path,
            seq: message.seq,
            gameOver: message.gameOver === true,
            reviewRequested: message.reviewRequested === true,
            speedProfile,
            modeOverride,
          });
          sendResponse({ ok: true });
          return;
        }

        case "SET_SPEED_PROFILE": {
          if (isSpeedProfileId(message.profile)) {
            speedProfile = message.profile;
            await chrome.storage.local.set({
              [STORAGE_KEYS.speedProfile]: speedProfile,
            });
            if (connectedTabId !== null) {
              await sendToTab(connectedTabId, {
                type: "EXT_CONFIG_SYNC",
                speedProfile,
                modeOverride,
              });
            }
            if (await hasOffscreenDocument()) {
              await sendToOffscreen({
                target: "offscreen",
                type: "OFFSCREEN_CONFIG",
                speedProfile,
                reanalyze: connectedTabId !== null,
              });
            }
          }
          sendResponse({ ok: true, speedProfile });
          return;
        }

        case "SET_MODE_OVERRIDE": {
          if (isCoachModeOverride(message.mode)) {
            modeOverride = message.mode;
            await chrome.storage.local.set({
              [STORAGE_KEYS.modeOverride]: modeOverride,
            });
            if (connectedTabId !== null) {
              await sendToTab(connectedTabId, {
                type: "EXT_CONFIG_SYNC",
                speedProfile,
                modeOverride,
              });
            }
            if (await hasOffscreenDocument()) {
              await sendToOffscreen({
                target: "offscreen",
                type: "OFFSCREEN_CONFIG",
                modeOverride,
                reanalyze: connectedTabId !== null,
              });
            }
          }
          sendResponse({ ok: true, modeOverride });
          return;
        }

        case "RETRY_ANALYSIS": {
          const tabId = sender.tab?.id ?? null;
          if (tabId !== null && tabId === connectedTabId) {
            await sendToOffscreen({
              target: "offscreen",
              type: "OFFSCREEN_RETRY",
            });
          }
          sendResponse({ ok: true });
          return;
        }

        case "POPUP_GET_STATE": {
          const state = await getPopupState(message.tabId);
          sendResponse(state);
          return;
        }

        case "POPUP_CONNECT_TAB": {
          const res = await attachTab(message.tabId);
          const state = await getPopupState(message.tabId);
          sendResponse({ ...state, attachOk: res.ok, error: res.error });
          return;
        }

        case "POPUP_DISCONNECT": {
          await detachCurrentTab();
          const state = await getPopupState();
          sendResponse(state);
          return;
        }

        case "POPUP_SHOW_PANEL": {
          if (connectedTabId === message.tabId) {
            await sendToTab(message.tabId, { type: "EXT_SHOW_PANEL" });
          }
          sendResponse({ ok: true });
          return;
        }

        case "WARM_UP_NANO": {
          const res = await sendToOffscreen<{
            ok?: boolean;
            status?: OffscreenRuntimeStatus;
          }>({
            target: "offscreen",
            type: "OFFSCREEN_WARM_UP_NANO",
          });
          if (res?.status) {
            runtimeStatus = res.status;
          }
          sendResponse({ ok: true, runtime: runtimeStatus });
          return;
        }

        case "REFRESH_RUNTIME_STATUS": {
          const res = await sendToOffscreen<{
            ok?: boolean;
            status?: OffscreenRuntimeStatus;
          }>({
            target: "offscreen",
            type: "OFFSCREEN_GET_STATUS",
          });
          if (res?.status) {
            runtimeStatus = res.status;
          }
          sendResponse({ ok: true, runtime: runtimeStatus });
          return;
        }

        case "OFFSCREEN_OVERLAY_UPDATE": {
          if (message.tabId === connectedTabId) {
            lastOverlayView = message.view;
            await sendToTab(message.tabId, {
              type: "OVERLAY_UPDATE",
              view: message.view,
            });
          }
          sendResponse({ ok: true });
          return;
        }

        case "OFFSCREEN_RUNTIME_STATUS": {
          runtimeStatus = message.status;
          sendResponse({ ok: true });
          return;
        }

        case "OFFSCREEN_GET_SETTINGS": {
          // The token goes only to the extension's own offscreen document.
          const fromOffscreen = isFromExtensionPage(
            sender,
            chrome.runtime.getURL(OFFSCREEN_PATH),
          );
          const response: OffscreenSettingsResponse = fromOffscreen
            ? { ok: true, appCheckDebugToken: await readAppCheckDebugToken() }
            : { ok: false, appCheckDebugToken: null };
          sendResponse(response);
          return;
        }

        case "OPTIONS_GET_STATE":
        case "OPTIONS_SET_APP_CHECK_TOKEN": {
          if (!isFromExtensionPage(sender, chrome.runtime.getURL(OPTIONS_PAGE))) {
            sendResponse({ ok: false });
            return;
          }
          if (message.type === "OPTIONS_SET_APP_CHECK_TOKEN") {
            if (message.token === null) {
              await chrome.storage.local.remove(STORAGE_KEYS.appCheckDebugToken);
            } else {
              const parsed = normalizeDebugTokenInput(message.token);
              if (!parsed.ok) {
                sendResponse({ ok: false, error: parsed.reason });
                return;
              }
              await chrome.storage.local.set({
                [STORAGE_KEYS.appCheckDebugToken]: parsed.token,
              });
            }
            await restartOffscreenDocument();
          }
          sendResponse(await getOptionsState());
          return;
        }
      }
    })();

    return true;
  },
);

chrome.tabs.onRemoved.addListener((tabId) => {
  void hydrateState().then(() => {
    if (connectedTabId === tabId) {
      void detachCurrentTab();
    }
  });
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (!changeInfo.url) return;
  void hydrateState().then(() => {
    if (connectedTabId === tabId && !isChessComUrl(changeInfo.url)) {
      void detachCurrentTab();
    }
  });
});

void hydrateState();
