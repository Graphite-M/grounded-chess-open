import { defineConfig } from "@playwright/test";
import { loadEnv } from "vite";

// 4173 (Vite's default preview port) and 4710 are used by other local servers.
const PORT = 4181;
const deployedUrl = loadEnv("test", ".", "GROUNDED_E2E_").GROUNDED_E2E_URL;
const BASE_URL = deployedUrl || `http://localhost:${PORT}`;

/**
 * End-to-end tests against the production build (`pnpm test:e2e` at the
 * repository root builds first). They drive the installed Google Chrome, so
 * no Playwright browser download is needed.
 */
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: "list",
  timeout: 180_000,
  expect: { timeout: 20_000 },
  use: {
    baseURL: BASE_URL,
    channel: "chrome",
    headless: true,
    serviceWorkers: "allow",
    viewport: { width: 1440, height: 1000 },
  },
  webServer: deployedUrl ? undefined : {
    // Runs in this directory (apps/web) and serves dist/ as built.
    command: `pnpm exec vite preview --port ${PORT} --strictPort --host localhost`,
    url: BASE_URL,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
