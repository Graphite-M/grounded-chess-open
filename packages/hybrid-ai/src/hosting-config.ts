import type { FirebaseClientConfig } from "./types.js";

const CONFIG_TIMEOUT_MS = 3_000;
const CONFIG_MAX_BYTES = 16_384;

const hostingConfigPromises = new Map<string, Promise<Partial<FirebaseClientConfig> | null>>();

export interface ExpectedFirebaseHostingConfig {
  projectId?: string;
  appId?: string;
}

function isFirebaseHostingOrigin(location: Location): boolean {
  if (location.protocol !== "https:") return false;
  return location.hostname.endsWith(".web.app") || location.hostname.endsWith(".firebaseapp.com");
}

function readConfigString(config: Record<string, unknown>, key: string): string | undefined {
  const value = config[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * Reads the public Firebase client configuration exposed by Firebase Hosting.
 * The request is same-origin, bounded, and restricted to Firebase Hosting
 * domains. Failure leaves the application in its offline demo mode.
 */
export function readFirebaseConfigFromHosting(
  expected: ExpectedFirebaseHostingConfig = {},
): Promise<Partial<FirebaseClientConfig> | null> {
  if (typeof window === "undefined" || !isFirebaseHostingOrigin(window.location)) {
    return Promise.resolve(null);
  }
  const origin = window.location.origin;
  const cacheKey = `${origin}::${expected.projectId ?? ""}::${expected.appId ?? ""}`;
  const existing = hostingConfigPromises.get(cacheKey);
  if (existing) return existing;

  const configPromise = (async () => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), CONFIG_TIMEOUT_MS);
    try {
      const response = await fetch(new URL("/__/firebase/init.json", origin), {
        method: "GET",
        mode: "same-origin",
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
        signal: controller.signal,
      });
      if (!response.ok) return null;
      const body = await response.text();
      if (body.length > CONFIG_MAX_BYTES) return null;

      const parsed: unknown = JSON.parse(body);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
      const config = parsed as Record<string, unknown>;
      const apiKey = readConfigString(config, "apiKey");
      const hostingProjectId = readConfigString(config, "projectId");
      const hostingAppId = readConfigString(config, "appId");
      const projectId = expected.projectId?.trim() || hostingProjectId;
      const appId = expected.appId?.trim() || hostingAppId;
      if (!apiKey || !hostingProjectId || !projectId || !appId) return null;
      if (hostingProjectId !== projectId) return null;
      if (hostingAppId && hostingAppId !== appId) return null;

      return {
        apiKey,
        projectId,
        appId,
        authDomain: readConfigString(config, "authDomain"),
        storageBucket: readConfigString(config, "storageBucket"),
        messagingSenderId: readConfigString(config, "messagingSenderId"),
      };
    } catch {
      return null;
    } finally {
      window.clearTimeout(timeout);
    }
  })();

  hostingConfigPromises.set(cacheKey, configPromise);
  return configPromise;
}
