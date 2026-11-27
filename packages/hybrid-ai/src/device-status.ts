import {
  getGenerativeModel,
  InferenceMode,
  type AI,
  type LanguageModelExpected,
} from "firebase/ai";
import { ensureWindowPolyfill } from "./config.js";
import type { ChromeNanoAvailability, DeviceModelStatus } from "./types.js";

export const DEFAULT_ON_DEVICE_EXPECTED_IO: {
  expectedInputs: LanguageModelExpected[];
  expectedOutputs: LanguageModelExpected[];
} = {
  expectedInputs: [{ type: "text", languages: ["en"] }],
  expectedOutputs: [{ type: "text", languages: ["en"] }],
};

/**
 * Current requirements for Chrome's built-in Gemini Nano (Prompt API). The
 * Prompt API reached web pages in desktop Chrome 148 with no flag or origin
 * trial: https://developer.chrome.com/docs/ai/prompt-api and
 * https://chromestatus.com/feature/5134603979063296 ; hardware:
 * https://developer.chrome.com/docs/ai/get-started . The note on Dev and Canary
 * builds is the owner's observation in Chrome 160 Dev (the page reported "The
 * feature flag gating model execution was disabled"); no Chrome doc says so.
 */
export const CHROME_NANO_FLAGS_HINT =
  "Needs desktop Chrome 148 or later (no flag needed; extensions: Chrome 138+) on Windows 10/11, macOS 13+, Linux or a Chromebook Plus, with about 22 GB free disk and 16 GB RAM with 4 CPU cores or a GPU with more than 4 GB of VRAM. Check that On-device AI is on in chrome://settings/ai and look at chrome://on-device-internals. Chrome Dev and Canary builds may have on-device AI switched off (\"The feature flag gating model execution was disabled\"); use stable Chrome.";

interface ChromeLanguageModelMonitor {
  addEventListener(
    eventType: "downloadprogress",
    listener: (event: { loaded?: number; total?: number }) => void,
  ): void;
}

interface ChromeLanguageModelSession {
  prompt(input: string, options?: { responseConstraint?: object; signal?: AbortSignal }): Promise<string>;
  promptStreaming?(
    input: string,
    options?: { responseConstraint?: object; signal?: AbortSignal },
  ): AsyncIterable<string>;
  destroy?(): void;
}

export interface ChromeLanguageModelAPI {
  availability(options?: {
    expectedInputs?: LanguageModelExpected[];
    expectedOutputs?: LanguageModelExpected[];
  }): Promise<string>;
  create(options?: {
    expectedInputs?: LanguageModelExpected[];
    expectedOutputs?: LanguageModelExpected[];
    initialPrompts?: Array<{
      role: "system" | "user" | "assistant";
      content: string | Array<{ type: "text"; value: string }>;
    }>;
    monitor?: (monitor: ChromeLanguageModelMonitor) => void;
    signal?: AbortSignal;
  }): Promise<ChromeLanguageModelSession>;
}

export function getChromeLanguageModelAPI(): ChromeLanguageModelAPI | null {
  const g = globalThis as {
    LanguageModel?: ChromeLanguageModelAPI;
    window?: { LanguageModel?: ChromeLanguageModelAPI };
  };
  const api = g.LanguageModel ?? g.window?.LanguageModel;
  if (api && typeof api.availability === "function") {
    return api;
  }
  return null;
}

function normalizeAvailability(raw: string): ChromeNanoAvailability {
  switch (raw) {
    case "available":
    case "readily":
      return "available";
    case "downloadable":
    case "after-download":
      return "downloadable";
    case "downloading":
      return "downloading";
    case "unavailable":
    case "no":
      return "unavailable";
    default:
      return "unavailable";
  }
}

function buildStatus(availability: ChromeNanoAvailability): DeviceModelStatus {
  switch (availability) {
    case "available":
      return {
        availability,
        supported: true,
        ready: true,
        canDownload: false,
        detail: "Gemini Nano is ready on this device and works offline.",
        chromeFlagsHint: CHROME_NANO_FLAGS_HINT,
      };
    case "downloadable":
      return {
        availability,
        supported: true,
        ready: false,
        canDownload: true,
        detail:
          "Gemini Nano can run here but is not downloaded yet. Click Warm Up Gemini Nano to download it.",
        chromeFlagsHint: CHROME_NANO_FLAGS_HINT,
      };
    case "downloading":
      return {
        availability,
        supported: true,
        ready: false,
        canDownload: false,
        detail: "Chrome is downloading Gemini Nano.",
        chromeFlagsHint: CHROME_NANO_FLAGS_HINT,
      };
    case "unavailable":
      return {
        availability,
        supported: true,
        ready: false,
        canDownload: false,
        detail:
          "Chrome's built-in AI is present, but Gemini Nano is not available on this device or profile.",
        chromeFlagsHint: CHROME_NANO_FLAGS_HINT,
      };
    case "unsupported":
    default:
      return {
        availability: "unsupported",
        supported: false,
        ready: false,
        canDownload: false,
        detail:
          "This browser does not offer Chrome's built-in Gemini Nano. Answers come from the cloud model or the offline coach.",
        chromeFlagsHint: CHROME_NANO_FLAGS_HINT,
      };
  }
}

/**
 * Inspects Chrome Built-in AI (`LanguageModel.availability`) for English text-to-text
 * Gemini Nano readiness.
 */
export async function checkChromeNanoStatus(): Promise<DeviceModelStatus> {
  const api = getChromeLanguageModelAPI();
  if (!api) {
    return buildStatus("unsupported");
  }
  try {
    const raw = await api.availability(DEFAULT_ON_DEVICE_EXPECTED_IO);
    return buildStatus(normalizeAvailability(String(raw)));
  } catch {
    return buildStatus("unavailable");
  }
}

function hasUserActivation(): boolean {
  const nav = (globalThis as { navigator?: { userActivation?: { isActive: boolean } } })
    .navigator;
  // Without the User Activation API, let Chrome itself decide.
  return nav?.userActivation ? nav.userActivation.isActive : true;
}

/**
 * Triggers the on-device Gemini Nano download/warm-up on a user gesture.
 * Uses `firebase/ai`'s `model.initializeDeviceModel(onProgress)` when `ai` is available,
 * and falls back directly to Chrome's `LanguageModel.create()` monitor when running in
 * zero-config local demo mode (`ai === null`).
 *
 * `onProgress` receives normalized progress in `[0, 1]`.
 */
export async function warmUpOnDeviceModel(
  ai: AI | null,
  onProgress?: (progress: number) => void,
): Promise<DeviceModelStatus> {
  ensureWindowPolyfill();

  const emitProgress = (value: number) => {
    if (!onProgress) return;
    const clamped = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
    onProgress(clamped);
  };

  // No on-device model API at all: report it without pretending to make progress.
  const api = getChromeLanguageModelAPI();
  if (!api) {
    return buildStatus("unsupported");
  }
  const current = await checkChromeNanoStatus();
  if (current.availability === "unavailable") {
    return current;
  }
  // Chrome allows the model download only right after a click or key press.
  if (
    (current.availability === "downloadable" || current.availability === "downloading") &&
    !hasUserActivation()
  ) {
    throw new Error("Click Warm Up Gemini Nano to start the download.");
  }

  if (ai) {
    const model = getGenerativeModel(ai, {
      mode: InferenceMode.ONLY_ON_DEVICE,
      onDeviceParams: {
        createOptions: DEFAULT_ON_DEVICE_EXPECTED_IO,
      },
    });
    await model.initializeDeviceModel((progressValue: number) => {
      emitProgress(progressValue);
    });
    emitProgress(1);
    return checkChromeNanoStatus();
  }

  if (typeof api.create !== "function") {
    return buildStatus("unsupported");
  }

  const session = await api.create({
    ...DEFAULT_ON_DEVICE_EXPECTED_IO,
    monitor(monitor) {
      monitor.addEventListener("downloadprogress", (event) => {
        const loaded = typeof event.loaded === "number" ? event.loaded : 0;
        const total =
          typeof event.total === "number" && event.total > 0 ? event.total : 1;
        emitProgress(loaded > 1 ? loaded / total : loaded);
      });
    },
  });
  try {
    emitProgress(1);
  } finally {
    session.destroy?.();
  }
  return checkChromeNanoStatus();
}
