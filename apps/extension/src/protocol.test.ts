import { describe, expect, it } from "vitest";
import {
  describeExtensionAnswerRoute,
  describeExtensionAppCheckState,
  isFromExtensionPage,
  normalizeDebugTokenInput,
  onDeviceModelUsable,
  resolveExtensionAnswerRoute,
} from "./protocol";

const OFFSCREEN_URL = "chrome-extension://abcdefghijklmnop/offscreen.html";
const SYNTHETIC_DEBUG_TOKEN = "00000000-0000-4000-8000-000000000001";

describe("App Check debug token entered in the options page", () => {
  it("accepts a registered debug token (a UUID) and trims it", () => {
    expect(normalizeDebugTokenInput(`  ${SYNTHETIC_DEBUG_TOKEN} \n`)).toEqual({
      ok: true,
      token: SYNTHETIC_DEBUG_TOKEN,
    });
  });

  it("refuses an empty value or anything that is not a debug token", () => {
    expect(normalizeDebugTokenInput("   ")).toEqual({ ok: false, reason: "Paste a debug token first." });
    expect(normalizeDebugTokenInput("AIzaSyD-a-web-api-key")).toEqual({
      ok: false,
      reason: "That is not an App Check debug token (a UUID).",
    });
  });

  it("hands the token only to the extension's own offscreen document", () => {
    expect(isFromExtensionPage({ url: OFFSCREEN_URL }, OFFSCREEN_URL)).toBe(true);
    expect(isFromExtensionPage({ url: `${OFFSCREEN_URL}?x=1` }, OFFSCREEN_URL)).toBe(true);
    // A content script's sender URL is the Chess.com page.
    expect(isFromExtensionPage({ url: "https://www.chess.com/analysis" }, OFFSCREEN_URL)).toBe(false);
    expect(
      isFromExtensionPage({ url: "chrome-extension://abcdefghijklmnop/popup.html" }, OFFSCREEN_URL),
    ).toBe(false);
    expect(isFromExtensionPage({}, OFFSCREEN_URL)).toBe(false);
  });
});

describe("Honest extension status", () => {
  it("names the App Check state as far as the client can know it", () => {
    expect(describeExtensionAppCheckState("no_token")).toBe("No debug token");
    expect(describeExtensionAppCheckState("checking")).toBe("Checking token…");
    expect(describeExtensionAppCheckState("accepted")).toBe("Token accepted");
    expect(describeExtensionAppCheckState("rejected")).toBe("Token rejected");
    expect(describeExtensionAppCheckState("off")).toBe("Off (no Firebase)");
  });

  it("says the cloud answers when Chrome offers no Gemini Nano in the offscreen document", () => {
    expect(describeExtensionAnswerRoute(resolveExtensionAnswerRoute(false, true))).toBe(
      "Cloud (no Gemini Nano here)",
    );
    expect(describeExtensionAnswerRoute(resolveExtensionAnswerRoute(true, true))).toBe(
      "Gemini Nano, then cloud",
    );
    expect(describeExtensionAnswerRoute(resolveExtensionAnswerRoute(false, false))).toBe(
      "Offline coach (no AI)",
    );
  });

  it("says the cloud answers when Chrome has the API but no Gemini Nano for this device", () => {
    // Seen live in headless Chrome 158: LanguageModel exists, the model is unavailable.
    expect(onDeviceModelUsable(true, "unavailable")).toBe(false);
    expect(onDeviceModelUsable(true, "unsupported")).toBe(false);
    expect(onDeviceModelUsable(true, "downloadable")).toBe(true);
    expect(onDeviceModelUsable(true, "available")).toBe(true);
    expect(onDeviceModelUsable(false, "available")).toBe(false);
    expect(
      describeExtensionAnswerRoute(resolveExtensionAnswerRoute(onDeviceModelUsable(true, "unavailable"), true)),
    ).toBe("Cloud (no Gemini Nano here)");
  });
});
