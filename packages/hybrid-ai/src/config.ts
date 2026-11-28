import {
  getApp,
  getApps,
  initializeApp,
  FirebaseError,
  type FirebaseApp,
} from "firebase/app";
import {
  CustomProvider,
  getToken as getAppCheckToken,
  ReCaptchaEnterpriseProvider,
  ReCaptchaV3Provider,
  initializeAppCheck,
  type AppCheck,
} from "firebase/app-check";
import { getAuth, type Auth } from "firebase/auth";
import {
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  persistentSingleTabManager,
  type Firestore,
} from "firebase/firestore";
import {
  fetchAndActivate,
  getRemoteConfig,
  getValue,
  type RemoteConfig,
} from "firebase/remote-config";
import { getAI, GoogleAIBackend, ThinkingLevel, type AI } from "firebase/ai";
import { isDevBuild, readBuildEnv } from "./build-env.js";
import { readFirebaseConfigFromHosting } from "./hosting-config.js";
import { createLogger } from "./logger.js";
import type {
  AppCheckMode,
  AppCheckTokenCheck,
  FirebaseClientConfig,
  HybridInferenceMode,
  RuntimePolicy,
} from "./types.js";

const log = createLogger("firebase");

export const DEFAULT_CLOUD_FALLBACK_MODEL = "gemini-3.5-flash-lite";
export const DEFAULT_CLOUD_DEEP_REVIEW_MODEL = "gemini-3.5-flash-lite";

/** The only cloud models Remote Config may select. */
export const ALLOWED_CLOUD_MODELS: readonly string[] = [
  "gemini-3.5-flash-lite",
  "gemini-3.8-flash",
  "gemini-4-hydrogen",
];

/**
 * How a cloud model spends its output budget. Thinking tokens count against
 * `maxOutputTokens`, so a thinking model needs room for its thoughts on top of
 * the answer, or it stops with `MAX_TOKENS` before writing any text.
 */
export interface CloudModelProfile {
  /** Thinking level to request; unset keeps the model's default. */
  thinkingLevel?: ThinkingLevel;
  /** Output tokens added to each task's answer budget for thinking. */
  thinkingHeadroomTokens: number;
}

/** Per-model headroom leaves room for internal reasoning within output limits. */
const CLOUD_MODEL_PROFILES: Readonly<Record<string, CloudModelProfile>> = {
  "gemini-4-hydrogen": { thinkingLevel: ThinkingLevel.LOW, thinkingHeadroomTokens: 3072 },
  "gemini-3.5-flash-lite": { thinkingHeadroomTokens: 0 },
  "gemini-3.8-flash": { thinkingHeadroomTokens: 2048 },
};

const UNKNOWN_MODEL_PROFILE: CloudModelProfile = { thinkingHeadroomTokens: 2048 };

export function cloudModelProfile(model: string): CloudModelProfile {
  return CLOUD_MODEL_PROFILES[model] ?? UNKNOWN_MODEL_PROFILE;
}

/** Deprecated families: Gemini 1.x/2.x and the Gemini 3.1–3.7 Flash variants. */
const DEPRECATED_MODEL_PATTERN = /^gemini-(?:1\.|2\.|3\.[1-7]-flash)/i;

export const DEFAULT_RUNTIME_POLICY: RuntimePolicy = {
  hybridInferenceMode: "prefer_on_device",
  cloudFallbackModel: DEFAULT_CLOUD_FALLBACK_MODEL,
  cloudDeepReviewModel: DEFAULT_CLOUD_DEEP_REVIEW_MODEL,
  deepReviewMinMoves: 8,
  stockfishQuickMs: 800,
  stockfishDeepMs: 2200,
  source: "defaults",
};

export interface GroundedFirebaseServices {
  app: FirebaseApp | null;
  auth: Auth | null;
  db: Firestore | null;
  ai: AI | null;
  appCheck: AppCheck | null;
  remoteConfig: RemoteConfig | null;
  policy: RuntimePolicy;
  appCheckMode: AppCheckMode;
  configured: boolean;
  configStatusLabel: string;
  /** Why App Check is in its current mode (problems and warnings), or null when all is well. */
  appCheckDetail: string | null;
  /** Outcome of the first App Check token exchange; never rejects. */
  firstAppCheckToken: Promise<AppCheckTokenCheck>;
  /** Rechecks the SDK's cached App Check token before each cloud-capable coach attempt. */
  checkAppCheckToken: () => Promise<AppCheckTokenCheck>;
}

export interface InitGroundedFirebaseOptions {
  appName?: string;
  isDev?: boolean;
  isExtension?: boolean;
  loadHostingConfig?: boolean;
  skipRemoteConfigFetch?: boolean;
  minimumFetchIntervalMillis?: number;
}

const VALID_HYBRID_MODES = new Set<HybridInferenceMode>([
  "prefer_on_device",
  "only_on_device",
  "prefer_in_cloud",
  "only_in_cloud",
]);

let singletonCache: {
  key: string;
  promise: Promise<GroundedFirebaseServices>;
} | null = null;

/**
 * Ensures `window` exists on `globalThis` for Web Worker / Service Worker safety
 * when initializing `@firebase/ai` or Chrome Prompt API adapters.
 */
export function ensureWindowPolyfill(): void {
  if (typeof window === "undefined") {
    (globalThis as Record<string, unknown>).window = globalThis;
  }
}

/**
 * Detects whether the code is executing inside a Chrome Extension (MV3) origin.
 */
export function isChromeExtensionRuntime(): boolean {
  const g = globalThis as {
    chrome?: { runtime?: { id?: string } };
    location?: { protocol?: string };
  };
  return (
    typeof g.chrome !== "undefined" &&
    Boolean(g.chrome?.runtime?.id) &&
    typeof g.location !== "undefined" &&
    g.location?.protocol === "chrome-extension:"
  );
}

function readEnvRecord(
  envOverride?: Record<string, string | boolean | undefined>,
): Record<string, string | boolean | undefined> {
  return envOverride ?? readBuildEnv();
}

function readStringEnv(
  env: Record<string, string | boolean | undefined>,
  key: string,
): string {
  const val = env[key];
  return typeof val === "string" ? val.trim() : "";
}

function parseDebugToken(raw: string | boolean | undefined): string | boolean | undefined {
  if (typeof raw === "boolean") {
    return raw ? true : undefined;
  }
  if (typeof raw !== "string") {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "false" || trimmed === "0") {
    return undefined;
  }
  if (trimmed === "true" || trimmed === "1") {
    return true;
  }
  return trimmed;
}

/**
 * Reads Firebase client configuration from Vite `import.meta.env` (or an explicit env record).
 */
export function readFirebaseConfigFromEnv(
  envOverride?: Record<string, string | boolean | undefined>,
): FirebaseClientConfig {
  const env = readEnvRecord(envOverride);
  return {
    apiKey: readStringEnv(env, "VITE_FIREBASE_API_KEY"),
    authDomain: readStringEnv(env, "VITE_FIREBASE_AUTH_DOMAIN") || undefined,
    projectId: readStringEnv(env, "VITE_FIREBASE_PROJECT_ID"),
    storageBucket: readStringEnv(env, "VITE_FIREBASE_STORAGE_BUCKET") || undefined,
    messagingSenderId:
      readStringEnv(env, "VITE_FIREBASE_MESSAGING_SENDER_ID") || undefined,
    appId: readStringEnv(env, "VITE_FIREBASE_APP_ID"),
    recaptchaEnterpriseSiteKey:
      readStringEnv(env, "VITE_RECAPTCHA_ENTERPRISE_SITE_KEY") || undefined,
    recaptchaSiteKey:
      readStringEnv(env, "VITE_RECAPTCHA_SITE_KEY") || undefined,
    appCheckDebugToken: parseDebugToken(env.VITE_FIREBASE_APPCHECK_DEBUG_TOKEN),
  };
}

/**
 * Returns true when the required Firebase credentials (`apiKey`, `projectId`, `appId`)
 * are present and non-placeholder.
 */
export function isFirebaseConfigured(
  config: Partial<FirebaseClientConfig> | null | undefined,
): config is FirebaseClientConfig {
  if (!config) return false;
  const apiKey = config.apiKey?.trim() ?? "";
  const projectId = config.projectId?.trim() ?? "";
  const appId = config.appId?.trim() ?? "";
  if (!apiKey || !projectId || !appId) return false;
  if (
    apiKey.includes("YOUR_") ||
    projectId.includes("YOUR_") ||
    appId.includes("YOUR_")
  ) {
    return false;
  }
  return true;
}

/**
 * Accepts only allowed cloud model ids. The allowlist is checked first, so
 * `gemini-3.5-flash-lite` survives although it sits in the 3.1–3.7 range.
 */
export function sanitizeModelName(candidate: string, fallback: string): string {
  const trimmed = candidate.trim();
  if (!trimmed) return fallback;
  if (ALLOWED_CLOUD_MODELS.includes(trimmed)) return trimmed;
  log.warn(
    DEPRECATED_MODEL_PATTERN.test(trimmed)
      ? `Model "${trimmed}" is deprecated; using ${fallback}.`
      : `Model "${trimmed}" is not on the allowed list; using ${fallback}.`,
  );
  return fallback;
}

function parsePositiveInt(raw: string, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    return fallback;
  }
  return parsed;
}

export function normalizeRuntimePolicy(
  raw: Partial<Record<string, string | number>>,
  source: "remote_config" | "defaults" = "remote_config",
): RuntimePolicy {
  const rawMode = String(raw.hybrid_inference_mode ?? raw.hybridInferenceMode ?? "")
    .trim() as HybridInferenceMode;
  const hybridInferenceMode = VALID_HYBRID_MODES.has(rawMode)
    ? rawMode
    : DEFAULT_RUNTIME_POLICY.hybridInferenceMode;

  const cloudFallbackModel = sanitizeModelName(
    String(raw.cloud_fallback_model ?? raw.cloudFallbackModel ?? ""),
    DEFAULT_RUNTIME_POLICY.cloudFallbackModel,
  );
  const cloudDeepReviewModel = sanitizeModelName(
    String(raw.cloud_deep_review_model ?? raw.cloudDeepReviewModel ?? ""),
    DEFAULT_RUNTIME_POLICY.cloudDeepReviewModel,
  );
  const deepReviewMinMoves = parsePositiveInt(
    String(raw.deep_review_min_moves ?? raw.deepReviewMinMoves ?? ""),
    DEFAULT_RUNTIME_POLICY.deepReviewMinMoves,
    1,
    200,
  );
  const stockfishQuickMs = parsePositiveInt(
    String(raw.stockfish_quick_ms ?? raw.stockfishQuickMs ?? ""),
    DEFAULT_RUNTIME_POLICY.stockfishQuickMs,
    100,
    10_000,
  );
  const stockfishDeepMs = parsePositiveInt(
    String(raw.stockfish_deep_ms ?? raw.stockfishDeepMs ?? ""),
    DEFAULT_RUNTIME_POLICY.stockfishDeepMs,
    200,
    30_000,
  );

  return {
    hybridInferenceMode,
    cloudFallbackModel,
    cloudDeepReviewModel,
    deepReviewMinMoves,
    stockfishQuickMs,
    stockfishDeepMs,
    source,
  };
}

export function readRuntimePolicyFromRemoteConfig(
  remoteConfig: RemoteConfig,
): RuntimePolicy {
  try {
    return normalizeRuntimePolicy(
      {
        hybrid_inference_mode: getValue(remoteConfig, "hybrid_inference_mode").asString(),
        cloud_fallback_model: getValue(remoteConfig, "cloud_fallback_model").asString(),
        cloud_deep_review_model: getValue(remoteConfig, "cloud_deep_review_model").asString(),
        deep_review_min_moves: getValue(remoteConfig, "deep_review_min_moves").asString(),
        stockfish_quick_ms: getValue(remoteConfig, "stockfish_quick_ms").asString(),
        stockfish_deep_ms: getValue(remoteConfig, "stockfish_deep_ms").asString(),
      },
      "remote_config",
    );
  } catch {
    return { ...DEFAULT_RUNTIME_POLICY };
  }
}

function isDevEnvironment(explicitIsDev?: boolean): boolean {
  return typeof explicitIsDev === "boolean" ? explicitIsDev : isDevBuild();
}

export type AppCheckAttestation = "recaptcha_enterprise" | "recaptcha_v3" | "none";

export type AppCheckPlan =
  | {
      mode: "recaptcha_enterprise" | "recaptcha_v3";
      siteKey: string;
      warning: string | null;
    }
  | {
      mode: "debug_token";
      /** `true` lets the SDK create a token and print it once for registration. */
      debugToken: string | true;
      attestation: AppCheckAttestation;
      siteKey: string | null;
      warning: string | null;
    }
  | { mode: "not_configured"; reason: string };

export interface AppCheckPlanInput {
  /** Vite dev build (`import.meta.env.DEV`). */
  isDev: boolean;
  /** Chrome MV3 extension origin: reCAPTCHA cannot load under its CSP. */
  isExtension: boolean;
  debugToken?: string | boolean;
  recaptchaEnterpriseSiteKey?: string;
  recaptchaSiteKey?: string;
}

/**
 * Chooses the App Check provider for the two stages:
 * - DEV web (`pnpm dev`): use configured reCAPTCHA when no debug token was
 *   explicitly requested; otherwise use debug-token mode. With no reCAPTCHA
 *   key, blank debug-token configuration keeps the generated-token workflow.
 * - PROD web (Firebase Hosting build): ReCaptchaEnterpriseProvider when
 *   VITE_RECAPTCHA_ENTERPRISE_SITE_KEY is set, else ReCaptchaV3Provider when
 *   VITE_RECAPTCHA_SITE_KEY is set. Public web builds never use a debug token;
 *   the Vite build guard rejects one before bundling.
 * - Extension (built in production mode): only a debug token works, because MV3
 *   content security policy blocks the reCAPTCHA script.
 */
export function resolveAppCheckPlan(input: AppCheckPlanInput): AppCheckPlan {
  const tokenString =
    typeof input.debugToken === "string" ? input.debugToken.trim() : "";
  // `true` (or the string "true") asks the SDK to generate a token to register.
  const wantsGeneratedToken = input.debugToken === true || tokenString === "true";
  const token: string | true | null = wantsGeneratedToken
    ? true
    : tokenString
      ? tokenString
      : null;
  const enterpriseKey = input.recaptchaEnterpriseSiteKey?.trim() || null;
  const v3Key = input.recaptchaSiteKey?.trim() || null;

  if (input.isExtension) {
    if (token !== null || input.isDev) {
      return {
        mode: "debug_token",
        debugToken: token ?? true,
        attestation: "none",
        siteKey: null,
        warning: null,
      };
    }
    return {
      mode: "not_configured",
      reason:
        "No App Check debug token is set. The extension cannot load reCAPTCHA, so add a registered debug token in the extension's options.",
    };
  }

  if (input.isDev && (token !== null || (!enterpriseKey && !v3Key))) {
    const attestation = enterpriseKey
      ? "recaptcha_enterprise"
      : v3Key
        ? "recaptcha_v3"
        : "none";
    return {
      mode: "debug_token",
      debugToken: token ?? true,
      attestation,
      siteKey: enterpriseKey ?? v3Key,
      warning: null,
    };
  }

  const ignoredToken =
    token !== null
      ? "VITE_FIREBASE_APPCHECK_DEBUG_TOKEN is ignored in a production web build because a reCAPTCHA key is set."
      : null;
  if (enterpriseKey) {
    return { mode: "recaptcha_enterprise", siteKey: enterpriseKey, warning: ignoredToken };
  }
  if (v3Key) {
    return { mode: "recaptcha_v3", siteKey: v3Key, warning: ignoredToken };
  }
  return {
    mode: "not_configured",
    reason:
      "No App Check provider for this production build: set VITE_RECAPTCHA_ENTERPRISE_SITE_KEY or VITE_RECAPTCHA_SITE_KEY. Debug tokens are only for local development and the extension options page.",
  };
}

/**
 * Provider for debug-token mode when no reCAPTCHA script may or can load. In
 * debug mode the SDK exchanges the debug token and never calls this provider;
 * if debug mode is somehow off, it fails loudly instead of sending an empty token.
 */
function debugTokenOnlyProvider(): CustomProvider {
  return new CustomProvider({
    getToken: () =>
      Promise.reject(
        new Error(
          "App Check debug mode is not active and this build has no reCAPTCHA provider.",
        ),
      ),
  });
}

function providerForPlan(
  plan: Exclude<AppCheckPlan, { mode: "not_configured" }>,
): ReCaptchaEnterpriseProvider | ReCaptchaV3Provider | CustomProvider {
  const attestation = plan.mode === "debug_token" ? plan.attestation : plan.mode;
  if (attestation === "recaptcha_enterprise" && plan.siteKey) {
    return new ReCaptchaEnterpriseProvider(plan.siteKey);
  }
  if (attestation === "recaptcha_v3" && plan.siteKey) {
    return new ReCaptchaV3Provider(plan.siteKey);
  }
  return debugTokenOnlyProvider();
}

/**
 * Starts the first App Check token in the background. Firebase AI Logic waits
 * for a token before every request, so fetching it at start-up keeps the
 * reCAPTCHA Enterprise round trip off the first AI answer. Later tokens come
 * from the SDK's cache.
 */
function warmUpAppCheckToken(
  appCheck: AppCheck,
  forceRefresh: boolean,
  mode: AppCheckMode,
): Promise<AppCheckTokenCheck> {
  const started = Date.now();
  return readAppCheckTokenCheck(appCheck, mode, forceRefresh).then((check) => {
    if (check.state === "accepted") {
      log.info(`App Check token ready after ${Date.now() - started} ms.`);
    } else if (check.state === "rejected") {
      log.warn(`App Check could not get a token: ${check.reason}`);
    }
    return check;
  });
}

/** Plain-English reason for a failed App Check token exchange. */
export function describeAppCheckTokenFailure(
  err: unknown,
  mode?: AppCheckMode,
): string {
  if (err instanceof FirebaseError) {
    if (err.code === "appCheck/fetch-network-error") {
      return "App Check could not reach Firebase (network error).";
    }
    if (err.code === "appCheck/initial-throttle" || err.code === "appCheck/throttled") {
      const status = err.customData?.httpStatus;
      const statusLabel = typeof status === "number" ? ` after a ${status} response` : "";
      return `App Check is waiting to retry a token exchange${statusLabel}. The local engine is still available; retry later.`;
    }
    if (err.code === "appCheck/fetch-status-error") {
      const status = err.customData?.httpStatus;
      if (status === 401 || status === 403 || status === 400) {
        if (mode === "debug_token") {
          return "Firebase rejected the App Check debug token. Register it in the Firebase console (App Check > Apps > Manage debug tokens).";
        }
        return `Firebase declined the App Check check (${status}). The local engine is still available; retry later.`;
      }
    }
    if (err.code === "appCheck/fetch-parse-error") {
      return "Firebase returned an unreadable App Check response.";
    }
  }

  const message = err instanceof Error ? err.message : "";
  if (/network|failed to fetch/i.test(message)) {
    return "App Check could not reach Firebase (network error).";
  }
  return "App Check could not get a token.";
}

/**
 * Calls the public SDK API for each cloud-capable attempt. It honors the SDK's
 * cached token and retry throttling, and its typed FirebaseError rejects the
 * check when a token cannot be issued.
 */
function readAppCheckTokenCheck(
  appCheck: AppCheck,
  mode: AppCheckMode,
  forceRefresh = false,
): Promise<AppCheckTokenCheck> {
  return getAppCheckToken(appCheck, forceRefresh)
    .then((): AppCheckTokenCheck => ({ state: "accepted" }))
    .catch((err: unknown): AppCheckTokenCheck => ({
      state: "rejected",
      reason: describeAppCheckTokenFailure(err, mode),
    }));
}

/** Plain label for the App Check state, shared by the web drawer and the extension popup. */
export function describeAppCheckMode(mode: AppCheckMode): string {
  switch (mode) {
    case "debug_token":
      return "Debug token";
    case "recaptcha_enterprise":
      return "reCAPTCHA Enterprise";
    case "recaptcha_v3":
      return "reCAPTCHA v3";
    case "not_configured":
      return "Not set up";
    case "failed":
      return "Failed to start";
    case "disabled":
    default:
      return "Off (no Firebase)";
  }
}

function initFirestoreSafely(
  app: FirebaseApp,
  isExtension: boolean,
): Firestore {
  // Prefer multi-tab persistent cache on Web; single-tab in Extensions; fallback to default getFirestore.
  if (!isExtension) {
    try {
      return initializeFirestore(app, {
        localCache: persistentLocalCache({
          tabManager: persistentMultipleTabManager(),
        }),
      });
    } catch {
      // Fall through to single-tab or existing instance.
    }
  }
  try {
    return initializeFirestore(app, {
      localCache: persistentLocalCache({
        tabManager: persistentSingleTabManager({}),
      }),
    });
  } catch {
    return getFirestore(app);
  }
}

async function initRemoteConfigSafely(
  app: FirebaseApp,
  options: InitGroundedFirebaseOptions,
): Promise<{ remoteConfig: RemoteConfig | null; policy: RuntimePolicy }> {
  // Remote Config requires browser IndexedDB/fetch globals; guard for Node/worker/offline environments.
  if (typeof indexedDB === "undefined") {
    return { remoteConfig: null, policy: { ...DEFAULT_RUNTIME_POLICY } };
  }
  try {
    const remoteConfig = getRemoteConfig(app);
    remoteConfig.defaultConfig = {
      hybrid_inference_mode: DEFAULT_RUNTIME_POLICY.hybridInferenceMode,
      cloud_fallback_model: DEFAULT_RUNTIME_POLICY.cloudFallbackModel,
      cloud_deep_review_model: DEFAULT_RUNTIME_POLICY.cloudDeepReviewModel,
      deep_review_min_moves: DEFAULT_RUNTIME_POLICY.deepReviewMinMoves,
      stockfish_quick_ms: DEFAULT_RUNTIME_POLICY.stockfishQuickMs,
      stockfish_deep_ms: DEFAULT_RUNTIME_POLICY.stockfishDeepMs,
    };
    remoteConfig.settings = {
      fetchTimeoutMillis: 8_000,
      minimumFetchIntervalMillis:
        options.minimumFetchIntervalMillis ??
        (isDevEnvironment(options.isDev) ? 60_000 : 300_000),
    };

    if (!options.skipRemoteConfigFetch) {
      try {
        await fetchAndActivate(remoteConfig);
      } catch {
        // Offline or unconfigured Remote Config template — fall back cleanly to defaultConfig.
      }
    }
    return {
      remoteConfig,
      policy: readRuntimePolicyFromRemoteConfig(remoteConfig),
    };
  } catch {
    return { remoteConfig: null, policy: { ...DEFAULT_RUNTIME_POLICY } };
  }
}

function buildDemoServices(): GroundedFirebaseServices {
  return {
    app: null,
    auth: null,
    db: null,
    ai: null,
    appCheck: null,
    remoteConfig: null,
    policy: { ...DEFAULT_RUNTIME_POLICY },
    appCheckMode: "disabled",
    configured: false,
    configStatusLabel:
      "Demo / Local Only — add .env for Cloud Fallback & Firestore Sync",
    appCheckDetail: null,
    firstAppCheckToken: Promise.resolve({ state: "none" }),
    checkAppCheckToken: async () => ({ state: "none" }),
  };
}

/**
 * Initializes Firebase in strict verified SDK order:
 *   1. `initializeApp`
 *   2. `initializeAppCheck` (Dual Web / Extension MV3 CSP-safe strategy)
 *   3. `getAuth`
 *   4. `initializeFirestore` (offline persistent cache)
 *   5. `getRemoteConfig` + `fetchAndActivate` (offline-safe)
 *   6. `getAI(app, { backend: new GoogleAIBackend() })`
 *
 * Returns a cached singleton promise per app/project configuration. When `.env` is
 * not configured, returns a graceful Demo / Local-Only descriptor so Chrome Built-in AI
 * and deterministic grounding still operate cleanly.
 * Web builds may opt in to reading their public app configuration from Firebase
 * Hosting at the same origin. Extensions and local preview builds never use it.
 */
export function initGroundedFirebase(
  config?: Partial<FirebaseClientConfig> | null,
  options: InitGroundedFirebaseOptions = {},
): Promise<GroundedFirebaseServices> {
  const resolved = config ?? readFirebaseConfigFromEnv();
  if (
    (config !== undefined && config !== null) ||
    isFirebaseConfigured(resolved) ||
    !options.loadHostingConfig ||
    options.isExtension === true ||
    isChromeExtensionRuntime()
  ) {
    return initGroundedFirebaseResolved(resolved, options);
  }

  return readFirebaseConfigFromHosting({
    projectId: resolved.projectId,
    appId: resolved.appId,
  }).then((hostingConfig) =>
    initGroundedFirebaseResolved(
      hostingConfig
        ? {
            ...hostingConfig,
            recaptchaEnterpriseSiteKey: resolved.recaptchaEnterpriseSiteKey,
            recaptchaSiteKey: resolved.recaptchaSiteKey,
          }
        : resolved,
      options,
    ),
  );
}

function initGroundedFirebaseResolved(
  resolved: Partial<FirebaseClientConfig>,
  options: InitGroundedFirebaseOptions,
): Promise<GroundedFirebaseServices> {
  if (!isFirebaseConfigured(resolved)) {
    return Promise.resolve(buildDemoServices());
  }

  const appName = options.appName ?? "[DEFAULT]";
  const cacheKey = `${appName}::${resolved.projectId}::${resolved.appId}`;
  if (singletonCache && singletonCache.key === cacheKey) {
    return singletonCache.promise;
  }

  const promise = (async (): Promise<GroundedFirebaseServices> => {
    ensureWindowPolyfill();

    const existing = getApps().find((a) => a.name === appName);
    const app = existing
      ? getApp(appName)
      : initializeApp(
          {
            apiKey: resolved.apiKey,
            authDomain: resolved.authDomain,
            projectId: resolved.projectId,
            storageBucket: resolved.storageBucket,
            messagingSenderId: resolved.messagingSenderId,
            appId: resolved.appId,
          },
          appName === "[DEFAULT]" ? undefined : appName,
        );

    const isExtension = options.isExtension ?? isChromeExtensionRuntime();
    const isDev = isDevEnvironment(options.isDev);

    // CRITICAL: Initialize App Check BEFORE getAI().
    const plan = resolveAppCheckPlan({
      isDev,
      isExtension,
      debugToken: resolved.appCheckDebugToken,
      recaptchaEnterpriseSiteKey: resolved.recaptchaEnterpriseSiteKey,
      recaptchaSiteKey: resolved.recaptchaSiteKey,
    });
    let appCheck: AppCheck | null = null;
    let appCheckMode: AppCheckMode;
    let appCheckDetail: string | null = null;
    if (plan.mode === "not_configured") {
      appCheckMode = "not_configured";
      appCheckDetail = plan.reason;
      log.error(`App Check is not set up. ${plan.reason}`);
    } else {
      if (plan.warning) {
        appCheckDetail = plan.warning;
        log.warn(plan.warning);
      }
      try {
        if (plan.mode === "debug_token") {
          // Must be set before initializeAppCheck; the SDK reads it once.
          (globalThis as Record<string, unknown>).FIREBASE_APPCHECK_DEBUG_TOKEN =
            plan.debugToken;
        }
        appCheck = initializeAppCheck(app, {
          provider: providerForPlan(plan),
          isTokenAutoRefreshEnabled: true,
        });
        appCheckMode = plan.mode;
      } catch {
        appCheck = null;
        appCheckMode = "failed";
        appCheckDetail = "App Check could not start. Cloud AI requests are disabled.";
        log.error(appCheckDetail);
      }
    }
    // The extension reports this check as "Token accepted" or "Token rejected",
    // so it exchanges the current debug token instead of reusing a cached App
    // Check token that an earlier, different debug token produced.
    const checkAppCheckTokenForCloud = (): Promise<AppCheckTokenCheck> =>
      appCheck
        ? readAppCheckTokenCheck(appCheck, appCheckMode)
        : Promise.resolve({
            state: "rejected",
            reason:
              appCheckMode === "not_configured"
                ? "App Check is not configured for cloud requests."
                : "App Check is unavailable, so cloud requests are disabled.",
          });
    const firstAppCheckToken: Promise<AppCheckTokenCheck> = appCheck
      ? warmUpAppCheckToken(appCheck, isExtension, appCheckMode)
      : Promise.resolve({ state: "none" });

    // CRITICAL: Initialize Auth BEFORE getAI().
    const auth = getAuth(app);

    // Offline-persistent Firestore cache.
    const db = initFirestoreSafely(app, isExtension);

    // Offline-safe Remote Config fetch.
    const { remoteConfig, policy } = await initRemoteConfigSafely(app, options);

    // CRITICAL: Call getAI strictly AFTER initializeAppCheck and getAuth.
    const ai = getAI(app, { backend: new GoogleAIBackend() });

    return {
      app,
      auth,
      db,
      ai,
      appCheck,
      remoteConfig,
      policy,
      appCheckMode,
      configured: true,
      configStatusLabel: "Configured",
      appCheckDetail,
      firstAppCheckToken,
      checkAppCheckToken: checkAppCheckTokenForCloud,
    };
  })();

  singletonCache = { key: cacheKey, promise };
  return promise;
}

/**
 * Re-fetches Firebase Remote Config and updates `services.policy` in place.
 */
export async function refreshRemoteConfigPolicy(
  services: GroundedFirebaseServices,
): Promise<RuntimePolicy> {
  if (!services.remoteConfig) {
    return services.policy;
  }
  try {
    await fetchAndActivate(services.remoteConfig);
    services.policy = readRuntimePolicyFromRemoteConfig(services.remoteConfig);
  } catch {
    // Keep existing policy when offline.
  }
  return services.policy;
}

/**
 * Resets the internal singleton cache (useful for unit tests).
 */
export function resetGroundedFirebaseCache(): void {
  singletonCache = null;
}
