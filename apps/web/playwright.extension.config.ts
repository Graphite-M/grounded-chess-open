import { defineConfig } from "@playwright/test";

/**
 * The Chrome extension at runtime (`pnpm test:e2e:extension` at the repository
 * root builds it first). The test loads `apps/extension/dist` unpacked into the
 * installed Google Chrome and opens the real Chess.com analysis board, so it
 * needs the network. No web server is started.
 */
export default defineConfig({
  testDir: "./e2e-extension",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: "list",
  timeout: 240_000,
  expect: { timeout: 30_000 },
});
