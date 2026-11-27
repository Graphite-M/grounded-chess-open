import { describe, expect, it } from "vitest";
import { appCheckBuildGuardError } from "./appCheckBuildGuard";

describe("appCheckBuildGuardError", () => {
  it("fails a production build with a debug token and an Enterprise key", () => {
    const message = appCheckBuildGuardError("production", {
      VITE_FIREBASE_APPCHECK_DEBUG_TOKEN: "abc-123",
      VITE_RECAPTCHA_ENTERPRISE_SITE_KEY: "key",
    });
    expect(message).toContain("VITE_FIREBASE_APPCHECK_DEBUG_TOKEN");
  });

  it("fails a production build with a debug token and a v3 key", () => {
    expect(
      appCheckBuildGuardError("production", {
        VITE_FIREBASE_APPCHECK_DEBUG_TOKEN: "true",
        VITE_RECAPTCHA_SITE_KEY: "key",
      }),
    ).not.toBeNull();
  });

  it("also fails when a production build has a debug token without a site key", () => {
    expect(
      appCheckBuildGuardError("production", { VITE_FIREBASE_APPCHECK_DEBUG_TOKEN: "registered-token" }),
    ).toContain("use a reCAPTCHA site key instead");
  });

  it("ignores a whitespace-only debug token", () => {
    expect(
      appCheckBuildGuardError("production", {
        VITE_FIREBASE_APPCHECK_DEBUG_TOKEN: "  ",
        VITE_RECAPTCHA_SITE_KEY: "key",
      }),
    ).toBeNull();
  });

  it("rejects a non-empty debug token when the reCAPTCHA key is blank", () => {
    expect(
      appCheckBuildGuardError("production", {
        VITE_FIREBASE_APPCHECK_DEBUG_TOKEN: "abc",
        VITE_RECAPTCHA_SITE_KEY: " ",
      }),
    ).not.toBeNull();
  });

  it("allows a production build without a token when no reCAPTCHA key is configured", () => {
    expect(appCheckBuildGuardError("production", {})).toBeNull();
  });

  it("never blocks other modes", () => {
    expect(
      appCheckBuildGuardError("development", {
        VITE_FIREBASE_APPCHECK_DEBUG_TOKEN: "abc",
        VITE_RECAPTCHA_SITE_KEY: "key",
      }),
    ).toBeNull();
  });
});
