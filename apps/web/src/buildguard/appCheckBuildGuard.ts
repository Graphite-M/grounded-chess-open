/** A public production web build must never bundle an App Check debug token. */
export interface AppCheckBuildEnv {
  VITE_FIREBASE_APPCHECK_DEBUG_TOKEN?: string;
  VITE_RECAPTCHA_ENTERPRISE_SITE_KEY?: string;
  VITE_RECAPTCHA_SITE_KEY?: string;
}

function hasValue(value: string | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

/** Returns the error message when the build must fail, otherwise null. */
export function appCheckBuildGuardError(mode: string, env: AppCheckBuildEnv): string | null {
  if (mode !== "production") return null;
  if (!hasValue(env.VITE_FIREBASE_APPCHECK_DEBUG_TOKEN)) return null;
  return (
    "Production build refused: VITE_FIREBASE_APPCHECK_DEBUG_TOKEN is set. A debug token would be " +
    "public in the hosted bundle. Remove it from the production environment (.env.production.local, " +
    "shell, or CI variables) and use a reCAPTCHA site key instead."
  );
}
