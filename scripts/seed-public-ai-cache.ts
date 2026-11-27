/**
 * Seeds the shared, read-only demo answers (Firestore `publicAiCache`) with
 * real, verified cloud Scouting Reports for every preset agent and historical
 * pack, so users can see a saved answer (labelled as one) when cloud inference
 * tier does not answer.
 *
 *   node --import ./scripts/ts-source-resolution.ts scripts/seed-public-ai-cache.ts           # dry run
 *   node --import ./scripts/ts-source-resolution.ts scripts/seed-public-ai-cache.ts --write   # ask and store
 *   (or: pnpm seed:ai-cache [--write] [--force] [--only <id,id>])
 *
 * The dry run signs in anonymously, prints the seeding uid, checks it against
 * firestore.rules and prints the plan; it asks no model and writes nothing.
 * --write refuses unless firestore.rules names this uid, then asks the cloud
 * through the app's own coach (same routing, retries, deadlines and move
 * check) and stores only fresh, verified cloud answers.
 *
 * Configuration comes from the environment, or from the repository's .env
 * (read, never printed): VITE_FIREBASE_API_KEY, VITE_FIREBASE_PROJECT_ID,
 * VITE_FIREBASE_APP_ID, optional VITE_FIREBASE_AUTH_DOMAIN and
 * VITE_FIREBASE_APPCHECK_DEBUG_TOKEN (a registered App Check debug token).
 * The anonymous account's refresh token is kept in .seed-ai-cache/auth.json
 * (git-ignored, owner-only), so every run is the same uid. Tokens are never
 * printed.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildPublicCacheSeedPlan,
  candidateDocIds,
  createSeedingCoach,
  parseSeedArgs,
  policyFromRemoteConfigTemplate,
  runPublicCacheSeeding,
  SEED_USAGE,
  SeedWriteDeniedError,
  toFirestoreRestFields,
  type PublicCacheWriter,
  type SeedingFirebaseConfig,
} from "../packages/hybrid-ai/src/public-cache-seeding.ts";
import type { CachedAiAnswer } from "../packages/hybrid-ai/src/answer-cache.ts";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const AUTH_STATE_DIR = join(REPO_ROOT, ".seed-ai-cache");
const AUTH_STATE_PATH = join(AUTH_STATE_DIR, "auth.json");
/** Pause between Scouting Reports, so the free tier's per-minute limit is not hit. */
const PAUSE_BETWEEN_REQUESTS_MS = 4_000;

function print(line: string): void {
  process.stdout.write(`${line}\n`);
}

function readEnv(key: string): string {
  const value = process.env[key];
  return typeof value === "string" ? value.trim() : "";
}

function loadDotEnv(): void {
  const path = join(REPO_ROOT, ".env");
  if (existsSync(path)) process.loadEnvFile(path);
}

function readFirebaseConfig(): SeedingFirebaseConfig {
  const config = {
    apiKey: readEnv("VITE_FIREBASE_API_KEY"),
    projectId: readEnv("VITE_FIREBASE_PROJECT_ID"),
    appId: readEnv("VITE_FIREBASE_APP_ID"),
    authDomain: readEnv("VITE_FIREBASE_AUTH_DOMAIN") || undefined,
  };
  const missing = (["apiKey", "projectId", "appId"] as const).filter((key) => !config[key]);
  if (missing.length > 0) {
    throw new Error(
      "Set VITE_FIREBASE_API_KEY, VITE_FIREBASE_PROJECT_ID and VITE_FIREBASE_APP_ID (in the environment or .env).",
    );
  }
  return config;
}

/** A registered App Check debug token string, or null (`true` asks the SDK to make one, which a script cannot register). */
function readDebugToken(): string | null {
  const token = readEnv("VITE_FIREBASE_APPCHECK_DEBUG_TOKEN");
  return token && token !== "true" && token !== "1" && token !== "false" && token !== "0" ? token : null;
}

interface AuthState {
  uid: string;
  refreshToken: string;
}

function readAuthState(): AuthState | null {
  if (!existsSync(AUTH_STATE_PATH)) return null;
  const parsed: unknown = JSON.parse(readFileSync(AUTH_STATE_PATH, "utf8"));
  if (parsed !== null && typeof parsed === "object" && "uid" in parsed && "refreshToken" in parsed) {
    const { uid, refreshToken } = parsed;
    if (typeof uid === "string" && typeof refreshToken === "string") return { uid, refreshToken };
  }
  throw new Error(`${AUTH_STATE_PATH} is not a seeding sign-in file.`);
}

function writeAuthState(state: AuthState): void {
  mkdirSync(AUTH_STATE_DIR, { recursive: true, mode: 0o700 });
  writeFileSync(AUTH_STATE_PATH, `${JSON.stringify(state)}\n`, { mode: 0o600 });
  chmodSync(AUTH_STATE_PATH, 0o600);
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  const body: unknown = await response.json().catch(() => null);
  return body !== null && typeof body === "object" ? (body as Record<string, unknown>) : {};
}

/**
 * Anonymous sign-in over the Identity Toolkit REST API, which the JS SDK
 * cannot persist in Node: the first run creates the account and keeps its
 * refresh token; later runs refresh it, so the uid stays the same.
 */
async function signInAnonymously(apiKey: string): Promise<{ uid: string; idToken: string }> {
  const key = encodeURIComponent(apiKey);
  const saved = readAuthState();
  if (saved) {
    const response = await fetch(`https://securetoken.googleapis.com/v1/token?key=${key}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ "grant_type": "refresh_token", "refresh_token": saved.refreshToken }),
    });
    const body = await readJson(response);
    const idToken = body["id_token"];
    const refreshToken = body["refresh_token"];
    const uid = body["user_id"];
    if (!response.ok || typeof idToken !== "string" || typeof refreshToken !== "string" || uid !== saved.uid) {
      throw new Error(
        `Could not refresh the seeding account's sign-in (HTTP ${response.status}). Its uid is ${saved.uid}; ${AUTH_STATE_PATH} holds its sign-in.`,
      );
    }
    writeAuthState({ uid: saved.uid, refreshToken });
    return { uid: saved.uid, idToken };
  }
  const response = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${key}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ returnSecureToken: true }),
  });
  const body = await readJson(response);
  const { idToken, refreshToken, localId } = body;
  if (!response.ok || typeof idToken !== "string" || typeof refreshToken !== "string" || typeof localId !== "string") {
    throw new Error(
      `Anonymous sign-in failed (HTTP ${response.status}). Is Anonymous sign-in enabled in Firebase Authentication?`,
    );
  }
  writeAuthState({ uid: localId, refreshToken });
  return { uid: localId, idToken };
}

/** Exchanges a registered App Check debug token for an App Check token, as the SDK does in debug mode. */
async function exchangeDebugToken(
  config: SeedingFirebaseConfig,
  debugToken: string,
): Promise<{ token: string; expireTimeMillis: number }> {
  const url =
    `https://content-firebaseappcheck.googleapis.com/v1/projects/${encodeURIComponent(config.projectId)}` +
    `/apps/${encodeURIComponent(config.appId)}:exchangeDebugToken?key=${encodeURIComponent(config.apiKey)}`;
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ "debug_token": debugToken }),
  });
  const body = await readJson(response);
  const token = body.token;
  const ttl = typeof body.ttl === "string" ? /^([\d.]+)s$/.exec(body.ttl)?.[1] : undefined;
  if (!response.ok || typeof token !== "string" || ttl === undefined) {
    throw new Error(
      `App Check rejected the debug token (HTTP ${response.status}). Register it in the Firebase console (App Check > Apps > Manage debug tokens).`,
    );
  }
  return { token, expireTimeMillis: Date.now() + Number(ttl) * 1000 };
}

/** `publicAiCache` over the Firestore REST API, signed in as the seeding account. */
function restWriter(
  config: SeedingFirebaseConfig,
  idToken: string,
  appCheckToken: (() => Promise<{ token: string }>) | null,
): PublicCacheWriter {
  const documentUrl = (docId: string) =>
    `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(config.projectId)}` +
    `/databases/(default)/documents/publicAiCache/${encodeURIComponent(docId)}`;
  const headers = async (): Promise<Record<string, string>> => ({
    "Authorization": `Bearer ${idToken}`,
    "Content-Type": "application/json",
    ...(appCheckToken ? { "X-Firebase-AppCheck": (await appCheckToken()).token } : {}),
  });
  return {
    async existingModels(requestId) {
      const found: string[] = [];
      for (const { modelId, docId } of candidateDocIds(requestId)) {
        const response = await fetch(documentUrl(docId), { headers: await headers() });
        if (response.status === 403) return null;
        if (response.ok) found.push(modelId);
        else if (response.status !== 404) {
          throw new Error(`Reading publicAiCache/${docId} failed (HTTP ${response.status}).`);
        }
      }
      return found;
    },
    async write(docId: string, entry: CachedAiAnswer) {
      const response = await fetch(documentUrl(docId), {
        method: "PATCH",
        headers: await headers(),
        body: JSON.stringify({ fields: toFirestoreRestFields(entry) }),
      });
      if (response.status === 403) {
        throw new SeedWriteDeniedError(`Firestore refused publicAiCache/${docId} (403).`);
      }
      if (!response.ok) {
        throw new Error(`Writing publicAiCache/${docId} failed (HTTP ${response.status}).`);
      }
    },
  };
}

async function main(): Promise<number> {
  const args = parseSeedArgs(process.argv.slice(2).filter((arg) => arg !== "--"));
  if (args.help) {
    print(SEED_USAGE);
    return 0;
  }
  loadDotEnv();
  const config = readFirebaseConfig();
  const rulesText = readFileSync(join(REPO_ROOT, "firestore.rules"), "utf8");
  const policy = policyFromRemoteConfigTemplate(
    readFileSync(join(REPO_ROOT, "remoteconfig.template.json"), "utf8"),
  );
  const plan = await buildPublicCacheSeedPlan(args.only);
  const debugToken = readDebugToken();
  if (args.write && !debugToken) {
    print(
      "No VITE_FIREBASE_APPCHECK_DEBUG_TOKEN: AI Logic and Firestore are asked without App Check. If the project enforces App Check, they refuse and nothing is stored.",
    );
  }
  let appCheck: Promise<{ token: string; expireTimeMillis: number }> | null = null;
  const appCheckToken = debugToken
    ? () => (appCheck ??= exchangeDebugToken(config, debugToken))
    : null;

  const { uid, idToken } = await signInAnonymously(config.apiKey);
  print(`Cloud models from remoteconfig.template.json: deep ${policy.cloudDeepReviewModel}, fast ${policy.cloudFallbackModel}.`);
  const result = await runPublicCacheSeeding({
    args,
    uid,
    rulesText,
    plan,
    writer: restWriter(config, idToken, appCheckToken),
    createCoach: () => createSeedingCoach({ config, policy, appCheckToken }),
    print,
    pause: () => new Promise((done) => setTimeout(done, PAUSE_BETWEEN_REQUESTS_MS)),
  });
  if (args.write) {
    print(
      `Stored ${result.written.length}, skipped ${result.skipped.length}, without a verified answer ${result.failed.length}.`,
    );
  }
  return result.exitCode;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  },
);
