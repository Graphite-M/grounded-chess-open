import type {
  BoardSnapshot,
  GroundedFact,
  LiveAssistPolicy,
  SpeedProfileId,
  TriptychStep,
} from "@grounded-chess/chess-core";
import type {
  AppCheckMode,
  ChromeNanoAvailability,
  CoachInferenceSource,
  CoachModeOverride,
  DeviceModelStatus,
  HybridInferenceMode,
  SavedAnswerInfo,
  TelemetrySummary,
} from "@grounded-chess/hybrid-ai";
// Firebase-free entry: protocol.ts is bundled into the content script and the service worker.
import { EMPTY_TELEMETRY_SUMMARY } from "@grounded-chess/hybrid-ai/answer-source";

export const STORAGE_KEYS = {
  speedProfile: "grounded_chess_speed_profile",
  modeOverride: "grounded_chess_mode_override",
  connectedTabId: "grounded_chess_connected_tab_id",
  /** Entered by the tester in the options page; never part of the repository or the bundle. */
  appCheckDebugToken: "grounded_chess_app_check_debug_token",
} as const;

export const OFFSCREEN_PAGE = "offscreen.html";
export const OPTIONS_PAGE = "options.html";

/** Firebase App Check debug tokens are UUIDs (Firebase console > App Check > Manage debug tokens). */
const DEBUG_TOKEN_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function normalizeDebugTokenInput(
  raw: string,
): { ok: true; token: string } | { ok: false; reason: string } {
  const token = raw.trim();
  if (!token) return { ok: false, reason: "Paste a debug token first." };
  if (!DEBUG_TOKEN_PATTERN.test(token)) {
    return { ok: false, reason: "That is not an App Check debug token (a UUID)." };
  }
  return { ok: true, token };
}

/** True when a runtime message comes from the extension page at `pageUrl`. */
export function isFromExtensionPage(sender: { url?: string }, pageUrl: string): boolean {
  return typeof sender.url === "string" && sender.url.split(/[?#]/)[0] === pageUrl;
}

/**
 * App Check as far as the extension can know. Whether the server enforces it
 * is not visible to the client, so "no_token" does not stop cloud answers.
 */
export type ExtensionAppCheckState = "off" | "no_token" | "checking" | "accepted" | "rejected";

export function describeExtensionAppCheckState(state: ExtensionAppCheckState): string {
  switch (state) {
    case "no_token":
      return "No debug token";
    case "checking":
      return "Checking token…";
    case "accepted":
      return "Token accepted";
    case "rejected":
      return "Token rejected";
    case "off":
    default:
      return "Off (no Firebase)";
  }
}

export const DEFAULT_SPEED_PROFILE: SpeedProfileId = "blitz";
export const DEFAULT_MODE_OVERRIDE: CoachModeOverride = "auto";
export const DEFAULT_WEB_LAB_URL =
  (import.meta.env.VITE_WEB_LAB_URL as string | undefined)?.trim() ||
  "http://localhost:5173";

export const VALID_SPEED_PROFILES: readonly SpeedProfileId[] = [
  "bullet",
  "blitz",
  "rapid",
  "full",
];

export const VALID_MODE_OVERRIDES: readonly CoachModeOverride[] = [
  "auto",
  "prefer_on_device",
  "only_on_device",
  "prefer_in_cloud",
  "only_in_cloud",
];

export type OverlayStatus =
  | "pending"
  | "thinking"
  | "ready"
  | "opponent-turn"
  | "terminal"
  | "unavailable"
  | "unsupported"
  | "paused"
  | "review-offer"
  | "needs-sync";

export interface OverlayBestMove {
  san: string;
  uci: string;
  from: string;
  to: string;
  evalDisplay: string;
  depth: number;
  elapsedMs: number;
}

export interface OverlayCoachView {
  headline: string;
  explanation: string;
  tacticalPlan: string;
  inferenceSource: CoachInferenceSource;
  modelId: string | null;
  modelLabel: string;
  /** Set when a saved answer is shown because no model answered now. */
  savedAnswer: SavedAnswerInfo | null;
  latencyMs: number;
  groundedPassed: boolean;
  flaggedMoves: string[];
  /** A model answered, failed the move check, and the offline coach was shown instead. */
  rejectedModelAnswer: boolean;
  fallbackReason?: string;
}

export interface OverlayView {
  key: string;
  status: OverlayStatus;
  orientation: "w" | "b";
  turn?: "w" | "b";
  speedProfile: SpeedProfileId;
  modeOverride: CoachModeOverride;
  message?: string;
  terminalLabel?: string;
  bestMove?: OverlayBestMove;
  steps?: TriptychStep[];
  coach?: OverlayCoachView;
  coachPending?: boolean;
  facts?: GroundedFact[];
  savedMistakesCount?: number;
  canRetry?: boolean;
  canReview?: boolean;
}

/** Views that carry engine or coach output and are only legal when help is allowed. */
export function overlayCarriesEngineOutput(view: OverlayView): boolean {
  return (
    view.status === "thinking" ||
    view.status === "ready" ||
    view.status === "opponent-turn" ||
    view.bestMove !== undefined ||
    (view.steps?.length ?? 0) > 0 ||
    view.coach !== undefined ||
    (view.facts?.length ?? 0) > 0
  );
}

/**
 * The one view shown when the fair-play policy blocks help (see
 * `resolveLiveAssistPolicy` in chess-core). Used by both the content script and
 * the offscreen document so they never disagree.
 */
export function buildBlockedPolicyView(
  policy: LiveAssistPolicy,
  path: string,
  speedProfile: SpeedProfileId,
  modeOverride: CoachModeOverride,
): OverlayView {
  if (policy.mode === "review_offer") {
    return {
      key: `review-offer:${path}`,
      status: "review-offer",
      orientation: "w",
      speedProfile,
      modeOverride,
      canReview: true,
    };
  }
  return {
    key: `${policy.mode}:${path}`,
    status: policy.mode === "paused" ? "paused" : "unsupported",
    orientation: "w",
    speedProfile,
    modeOverride,
    message: policy.message ?? undefined,
  };
}

/**
 * Where the extension's coach answers can come from, detected at runtime in the
 * offscreen document (which is where inference runs).
 */
export type ExtensionAnswerRoute =
  | "on_device_then_cloud"
  | "on_device_only"
  | "cloud_only"
  | "offline_coach";

/**
 * Gemini Nano can take part in answers here: Chrome offers `LanguageModel` in
 * the offscreen document and does not report the model as unavailable on this
 * device. When Chrome has the API but no model for this device, the cloud
 * answers, and the status says so.
 */
export function onDeviceModelUsable(
  onDeviceApiPresent: boolean,
  availability: ChromeNanoAvailability,
): boolean {
  return onDeviceApiPresent && availability !== "unavailable" && availability !== "unsupported";
}

export function resolveExtensionAnswerRoute(
  onDeviceApiPresent: boolean,
  firebaseConfigured: boolean,
): ExtensionAnswerRoute {
  if (onDeviceApiPresent) {
    return firebaseConfigured ? "on_device_then_cloud" : "on_device_only";
  }
  return firebaseConfigured ? "cloud_only" : "offline_coach";
}

export function describeExtensionAnswerRoute(route: ExtensionAnswerRoute): string {
  switch (route) {
    case "on_device_then_cloud":
      return "Gemini Nano, then cloud";
    case "on_device_only":
      return "Gemini Nano only";
    case "cloud_only":
      return "Cloud (no Gemini Nano here)";
    case "offline_coach":
    default:
      return "Offline coach (no AI)";
  }
}

export interface OffscreenRuntimeStatus {
  /** Chrome's `LanguageModel` exists in the offscreen document. */
  onDeviceApiPresent: boolean;
  answerRoute: ExtensionAnswerRoute;
  engineState: "idle" | "loading" | "ready" | "error";
  engineDetail: string;
  deviceStatus: DeviceModelStatus;
  warmingUp: boolean;
  warmUpProgress: number;
  firebaseConfigured: boolean;
  appCheckMode: AppCheckMode;
  appCheckState: ExtensionAppCheckState;
  /** Why the token was rejected or App Check is not set up, in plain English. */
  appCheckDetail: string | null;
  syncMode: "firestore" | "local_storage";
  syncUid: string;
  savedMistakesCount: number;
  telemetrySummary: TelemetrySummary;
  policyMode: HybridInferenceMode;
  policySource: "remote_config" | "defaults";
}

export const INITIAL_RUNTIME_STATUS: OffscreenRuntimeStatus = {
  onDeviceApiPresent: false,
  answerRoute: "offline_coach",
  engineState: "idle",
  engineDetail: "Stockfish 19 WASM",
  deviceStatus: {
    availability: "unavailable",
    supported: false,
    ready: false,
    canDownload: false,
    detail: "Checking Gemini Nano status…",
    chromeFlagsHint: "",
  },
  warmingUp: false,
  warmUpProgress: 0,
  firebaseConfigured: false,
  appCheckMode: "disabled",
  appCheckState: "off",
  appCheckDetail: null,
  syncMode: "local_storage",
  syncUid: "local-demo-user",
  savedMistakesCount: 0,
  telemetrySummary: { ...EMPTY_TELEMETRY_SUMMARY },
  policyMode: "prefer_on_device",
  policySource: "defaults",
};

export interface PopupStateResponse {
  ok: true;
  connected: boolean;
  connectedTabId: number | null;
  activeTabId: number | null;
  activeTabIsChessCom: boolean;
  activeTabUrl: string;
  speedProfile: SpeedProfileId;
  modeOverride: CoachModeOverride;
  runtime: OffscreenRuntimeStatus;
  overlayStatus: OverlayStatus | null;
  webLabUrl: string;
}

export function isChessComUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" &&
      (parsed.hostname === "www.chess.com" || parsed.hostname === "chess.com")
    );
  } catch {
    return false;
  }
}

export function isSpeedProfileId(value: unknown): value is SpeedProfileId {
  return (
    typeof value === "string" &&
    (VALID_SPEED_PROFILES as readonly string[]).includes(value)
  );
}

export function isCoachModeOverride(value: unknown): value is CoachModeOverride {
  return (
    typeof value === "string" &&
    (VALID_MODE_OVERRIDES as readonly string[]).includes(value)
  );
}

export interface OptionsStateResponse {
  ok: true;
  hasToken: boolean;
  runtime: OffscreenRuntimeStatus;
}

export interface OffscreenSettingsResponse {
  ok: boolean;
  appCheckDebugToken: string | null;
}

// Options page -> Background messages (accepted only from the options page)
export type OptionsToBackgroundMessage =
  | { type: "OPTIONS_GET_STATE" }
  | { type: "OPTIONS_SET_APP_CHECK_TOKEN"; token: string | null };

// Content -> Background messages
export type ContentToBackgroundMessage =
  | { type: "CONTENT_READY"; path: string }
  | {
      type: "BOARD_SNAPSHOT";
      snapshot: BoardSnapshot | null;
      error?: string;
      path: string;
      seq: number;
      gameOver: boolean;
      reviewRequested: boolean;
    }
  | { type: "SET_SPEED_PROFILE"; profile: SpeedProfileId }
  | { type: "RETRY_ANALYSIS" };

// Popup -> Background messages
export type PopupToBackgroundMessage =
  | { type: "POPUP_GET_STATE"; tabId?: number }
  | { type: "POPUP_CONNECT_TAB"; tabId: number }
  | { type: "POPUP_DISCONNECT" }
  | { type: "POPUP_SHOW_PANEL"; tabId: number }
  | { type: "SET_SPEED_PROFILE"; profile: SpeedProfileId }
  | { type: "SET_MODE_OVERRIDE"; mode: CoachModeOverride }
  | { type: "WARM_UP_NANO" }
  | { type: "REFRESH_RUNTIME_STATUS" };

// Background -> Content messages
export type BackgroundToContentMessage =
  | {
      type: "EXT_ATTACH";
      speedProfile: SpeedProfileId;
      modeOverride: CoachModeOverride;
    }
  | { type: "EXT_DETACH" }
  | { type: "EXT_SHOW_PANEL" }
  | { type: "OVERLAY_UPDATE"; view: OverlayView }
  | {
      type: "EXT_CONFIG_SYNC";
      speedProfile: SpeedProfileId;
      modeOverride: CoachModeOverride;
    };

// Background -> Offscreen messages (explicit target: "offscreen")
export type BackgroundToOffscreenMessage =
  | {
      target: "offscreen";
      type: "OFFSCREEN_SNAPSHOT";
      tabId: number;
      snapshot: BoardSnapshot | null;
      error?: string;
      path: string;
      seq: number;
      gameOver: boolean;
      reviewRequested: boolean;
      speedProfile: SpeedProfileId;
      modeOverride: CoachModeOverride;
    }
  | {
      target: "offscreen";
      type: "OFFSCREEN_CONFIG";
      speedProfile?: SpeedProfileId;
      modeOverride?: CoachModeOverride;
      reanalyze?: boolean;
    }
  | { target: "offscreen"; type: "OFFSCREEN_RETRY" }
  | { target: "offscreen"; type: "OFFSCREEN_RESET" }
  | { target: "offscreen"; type: "OFFSCREEN_GET_STATUS" }
  | { target: "offscreen"; type: "OFFSCREEN_WARM_UP_NANO" };

// Offscreen -> Background messages
export type OffscreenToBackgroundMessage =
  | { type: "OFFSCREEN_OVERLAY_UPDATE"; tabId: number; view: OverlayView }
  | { type: "OFFSCREEN_RUNTIME_STATUS"; status: OffscreenRuntimeStatus }
  /** The offscreen document has no chrome.storage; the background hands the token over. */
  | { type: "OFFSCREEN_GET_SETTINGS" };
