/// <reference path="./build-env.d.ts" />

export type BuildEnvRecord = Record<string, string | boolean | undefined>;

function processEnvValue(key: string): string | undefined {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } })
    .process?.env;
  return env?.[key];
}

/**
 * Runs a getter that touches `import.meta.env`. Outside Vite (plain Node scripts)
 * `import.meta.env` does not exist, so the getter throws and the process
 * environment is used instead.
 */
function readKey(
  key: string,
  getter: () => string | boolean | undefined,
): string | boolean | undefined {
  try {
    const value = getter();
    return value === undefined ? processEnvValue(key) : value;
  } catch {
    return processEnvValue(key);
  }
}

/**
 * Build-time configuration. Vite inlines `import.meta.env.KEY` only when code
 * spells it exactly that way, so every key is read with a direct property
 * access (an optional chain such as `import.meta?.env` is never replaced and
 * leaves the build unconfigured).
 */
export function readBuildEnv(): BuildEnvRecord {
  return {
    VITE_FIREBASE_API_KEY: readKey("VITE_FIREBASE_API_KEY", () => import.meta.env.VITE_FIREBASE_API_KEY),
    VITE_FIREBASE_AUTH_DOMAIN: readKey("VITE_FIREBASE_AUTH_DOMAIN", () => import.meta.env.VITE_FIREBASE_AUTH_DOMAIN),
    VITE_FIREBASE_PROJECT_ID: readKey("VITE_FIREBASE_PROJECT_ID", () => import.meta.env.VITE_FIREBASE_PROJECT_ID),
    VITE_FIREBASE_STORAGE_BUCKET: readKey("VITE_FIREBASE_STORAGE_BUCKET", () => import.meta.env.VITE_FIREBASE_STORAGE_BUCKET),
    VITE_FIREBASE_MESSAGING_SENDER_ID: readKey("VITE_FIREBASE_MESSAGING_SENDER_ID", () => import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID),
    VITE_FIREBASE_APP_ID: readKey("VITE_FIREBASE_APP_ID", () => import.meta.env.VITE_FIREBASE_APP_ID),
    VITE_RECAPTCHA_ENTERPRISE_SITE_KEY: readKey("VITE_RECAPTCHA_ENTERPRISE_SITE_KEY", () => import.meta.env.VITE_RECAPTCHA_ENTERPRISE_SITE_KEY),
    VITE_RECAPTCHA_SITE_KEY: readKey("VITE_RECAPTCHA_SITE_KEY", () => import.meta.env.VITE_RECAPTCHA_SITE_KEY),
    VITE_FIREBASE_APPCHECK_DEBUG_TOKEN: readKey("VITE_FIREBASE_APPCHECK_DEBUG_TOKEN", () => import.meta.env.VITE_FIREBASE_APPCHECK_DEBUG_TOKEN),
  };
}

/** True only in a Vite dev build (`import.meta.env.DEV`). Production builds are false. */
export function isDevBuild(): boolean {
  try {
    return import.meta.env.DEV === true;
  } catch {
    return false;
  }
}
