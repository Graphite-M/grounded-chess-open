import { expect, test } from "@playwright/test";

type Phase = "online" | "offline";

interface SeenRequest {
  url: string;
  phase: Phase;
}

interface FailedRequest {
  url: string;
  errorText: string;
}

interface SeenResponse {
  url: string;
  status: number;
  fromServiceWorker: boolean;
}

/** Not precached, so fetching it offline must fail. */
const UNCACHED_PROBE = "/stockfish/STOCKFISH_LICENSE.txt";

/**
 * Firebase AI Logic endpoints (Gemini Developer API and Vertex AI). Offline,
 * the app must not even try them. Other Firebase services (App Check's
 * reCAPTCHA script, Auth, Firestore, Remote Config) may try and fail: the
 * SDKs retry when the network returns, and the service worker never caches them.
 */
const AI_HOST = /^(firebasevertexai|generativelanguage|aiplatform)\.googleapis\.com$/;

test("after one online visit, a reload offline still runs the app, the engine and the Live Coach", async ({
  page,
  context,
  baseURL,
}) => {
  const appOrigin = new URL(baseURL ?? "http://localhost:4181").origin;
  let phase: Phase = "online";
  const requests: SeenRequest[] = [];
  const offlineResponses: SeenResponse[] = [];
  const offlineFailures: FailedRequest[] = [];
  context.on("request", (request) => {
    requests.push({ url: request.url(), phase });
  });
  context.on("requestfailed", (request) => {
    if (phase !== "offline") return;
    offlineFailures.push({ url: request.url(), errorText: request.failure()?.errorText ?? "" });
  });
  context.on("response", (response) => {
    if (phase !== "offline") return;
    offlineResponses.push({
      url: response.url(),
      status: response.status(),
      fromServiceWorker: response.fromServiceWorker(),
    });
  });

  // ── First visit, online: the service worker installs and precaches the app.
  await page.goto("/");
  await expect(page.getByText("Ready to work offline.")).toBeVisible({ timeout: 60_000 });
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  // With registerType "prompt" the first worker does not claim the open page,
  // so one online reload puts the page under its control.
  await page.reload();
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null), {
      timeout: 30_000,
    })
    .toBe(true);

  // ── Offline from here on: reload while disconnected.
  await context.setOffline(true);
  phase = "offline";
  const navigation = await page.reload();
  expect(navigation, "the offline reload got a response").not.toBeNull();
  expect(navigation?.fromServiceWorker(), "index.html came from the service worker").toBe(true);
  expect(await page.evaluate(() => navigator.onLine)).toBe(false);
  expect(await page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
  // A file outside the precache cannot be fetched, so the network really is off.
  const uncachedFetch = await page.evaluate(async (probe) => {
    try {
      await fetch(probe, { cache: "no-store" });
      return "fetched";
    } catch {
      return "failed";
    }
  }, UNCACHED_PROBE);
  expect(uncachedFetch, "a file that is not precached is unreachable offline").toBe("failed");

  // App shell: the top bar and its tabs.
  const primaryNav = page.getByRole("navigation", { name: "Primary" });
  for (const tab of ["Play", "Review", "Training"]) {
    await expect(primaryNav.getByRole("button", { name: tab, exact: true })).toBeVisible();
  }
  await expect(page.getByLabel("Offline", { exact: true })).toBeVisible();
  // "Ready to work offline." belongs to the first install only.
  await expect(page.getByText("Ready to work offline.")).toHaveCount(0);

  // Board: all 64 squares of the one board on the page.
  const main = page.locator("main");
  await expect(main.locator("[data-square]")).toHaveCount(64);

  // Engine (Free Board): Stockfish in WebAssembly finds best moves offline.
  await page.getByRole("radio", { name: "Free Board" }).click();
  const engineCard = main
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "Best Moves", exact: true }) });
  await expect(engineCard.getByTitle(/^Play /).first()).toBeVisible({ timeout: 60_000 });
  await expect(engineCard.getByText(/^Depth \d+$/)).toBeVisible({ timeout: 60_000 });

  // Live Coach (Play Agent): play 1.e4 by clicking squares, then ask the coach.
  await page.getByRole("radio", { name: "Play Agent" }).click();
  await expect(main.getByText("Your move", { exact: true }).first()).toBeVisible({
    timeout: 60_000,
  });
  await expect(main.locator("[data-square]")).toHaveCount(64);
  await main.locator('[data-square="e2"]').click();
  await main.locator('[data-square="e4"]').click();

  const coachCard = main.locator("section[data-feedback-state]");
  await expect(coachCard).toHaveAttribute("data-feedback-state", "graded", { timeout: 60_000 });
  const explain = coachCard.getByRole("button", { name: "Explain my move" });
  if (await explain.isVisible()) {
    await explain.click();
  }
  // The source label is a help term: a button whose description says what the source means.
  const sourceLabel = coachCard.getByRole("button", { name: /On device · Gemini Nano|Offline coach/ });
  await expect(sourceLabel).toBeVisible({ timeout: 60_000 });
  await expect(sourceLabel).toHaveAccessibleDescription(/^(On device|Offline coach \(no AI\)): /);

  // No AI request was even attempted offline. Requests to other hosts (with
  // Firebase configured: App Check's reCAPTCHA script, Auth, Firestore) may
  // fail without the network; the service worker never caches them.
  const offlineRequests = requests.filter((request) => request.phase === "offline");
  const offOrigin = offlineRequests
    .map((request) => request.url)
    .filter((url) => /^https?:/.test(url) && new URL(url).origin !== appOrigin);
  expect(
    offOrigin.filter((url) => AI_HOST.test(new URL(url).hostname)),
    "AI requests while offline",
  ).toEqual([]);

  // Firebase Hosting serves its optional client configuration under the same
  // origin. Offline it must stay out of the cache. The board and coach above
  // still have to work when the configuration request loses its connection.
  const hostingConfigUrl = new URL("/__/firebase/init.json", appOrigin).href;
  expect(offlineResponses.filter((response) =>
    response.url === hostingConfigUrl && response.fromServiceWorker && response.status === 200,
  )).toEqual([]);
  // Check all application assets. A reload may cancel an old worker fetch.
  expect(
    offlineFailures.filter(
      (failure) =>
        new URL(failure.url).origin === appOrigin &&
        new URL(failure.url).pathname !== UNCACHED_PROBE &&
        !(failure.url === hostingConfigUrl && failure.errorText === "net::ERR_INTERNET_DISCONNECTED") &&
        failure.errorText !== "net::ERR_ABORTED",
    ),
    "app files that failed offline",
  ).toEqual([]);

  // The Stockfish worker script and its WebAssembly came from the precache.
  for (const file of ["stockfish-19-lite-single.js", "stockfish-19-lite-single.wasm"]) {
    const served = offlineResponses.filter((response) => new URL(response.url).pathname === `/stockfish/${file}`);
    expect(served.length, `${file} was requested offline`).toBeGreaterThan(0);
    for (const response of served) {
      expect(response.fromServiceWorker, `${file} came from the service worker`).toBe(true);
      expect(response.status).toBe(200);
    }
  }

  await test.step("Review a PGN and keep its training exercise across an offline reload", async () => {
    await primaryNav.getByRole("button", { name: "Review", exact: true }).click();
    const importGame = page.getByRole("button", { name: "Import Game", exact: true });
    await importGame.click();
    await page.getByPlaceholder("Paste game moves").fill(
      '[White "Example White"]\n[Black "Example Black"]\n[Result "0-1"]\n\n1. f3 e5 2. g4 Qh4# 0-1',
    );
    await importGame.filter({ hasText: "Import Game" }).click();
    const gameTitle = "Example White vs. Example Black";
    await expect(page.getByRole("heading", { name: gameTitle })).toBeVisible();
    await page.getByRole("button", { name: "Analyze", exact: true }).click();
    await expect(page.getByRole("button", { name: "Re-analyze", exact: true })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByLabel("Saved Games")).toContainText(gameTitle);
    await page.getByRole("button", { name: "Add to Training", exact: true }).click();
    await expect(page.getByText(/\d+ saved · Open Training/)).toBeVisible();
    await page.reload();
    await primaryNav.getByRole("button", { name: "Review", exact: true }).click();
    await expect(page.getByLabel("Saved Games")).toContainText(gameTitle);
    await primaryNav.getByRole("button", { name: "Training", exact: true }).click();
    await expect(page.getByText(gameTitle, { exact: false }).first()).toBeVisible();
  });
});
