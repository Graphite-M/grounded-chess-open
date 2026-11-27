import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";
import { appCheckBuildGuardError } from "./src/buildguard/appCheckBuildGuard";

/** Fails a production build that would publish an App Check debug token. */
function appCheckDebugTokenGuard(): Plugin {
  return {
    name: "app-check-debug-token-guard",
    apply: "build",
    configResolved(resolved) {
      const message = appCheckBuildGuardError(resolved.mode, resolved.env);
      if (message) throw new Error(message);
    },
  };
}

/** The app's canvas colour (`--bg` in src/index.css), also used in index.html. */
const APP_BACKGROUND = "#111214";

export default defineConfig({
  worker: { format: "es" },
  envDir: "../../",
  plugins: [
    react(),
    tailwindcss(),
    appCheckDebugTokenGuard(),
    VitePWA({
      strategies: "generateSW",
      registerType: "prompt",
      // Registered by src/components/AppUpdateStatus.tsx through useRegisterSW.
      injectRegister: false,
      // The icons are precached by the png glob below; adding them here too
      // would list each one twice in the precache manifest.
      includeManifestIcons: false,
      manifest: {
        name: "Grounded Chess",
        short_name: "Grounded Chess",
        description: "Play chess against a practice partner and get engine-checked coaching.",
        display: "standalone",
        start_url: "/",
        scope: "/",
        theme_color: APP_BACKGROUND,
        background_color: APP_BACKGROUND,
        icons: [
          { src: "pwa-192x192.png", sizes: "192x192", type: "image/png" },
          { src: "pwa-512x512.png", sizes: "512x512", type: "image/png" },
          {
            src: "pwa-maskable-512x512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
      workbox: {
        // Precache the whole app shell: pages, chunks, styles, fonts, icons
        // and the Stockfish worker with its WebAssembly. manifest.webmanifest
        // is not globbed because the plugin always precaches it itself.
        globIgnores: ["policy/**"],
        runtimeCaching: [{
          urlPattern: ({url, sameOrigin}) => sameOrigin && /^\/policy\/human-v1\.(bin|json)$/.test(url.pathname),
          handler: "CacheFirst",
          options: { cacheName: "grounded-chess-human-policy-v1", cacheableResponse: { statuses: [200] } },
        }],
        globPatterns: ["**/*.{html,js,css,wasm,bin,woff2,svg,png}"],
        // The Stockfish WebAssembly is about 1.8 MB; the 2 MiB default is too tight.
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        navigateFallback: "index.html",
        // Firebase Hosting's reserved /__/ namespace (Auth helper pages, SDK
        // config) must never be answered by the service worker.
        navigateFallbackDenylist: [/^\/__/],
        cleanupOutdatedCaches: true,
        // Only same-origin policy weights use the runtime cache.
      },
      devOptions: {
        enabled: false,
      },
    }),
  ],
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          firebase: [
            "firebase/app",
            "firebase/auth",
            "firebase/firestore",
            "firebase/remote-config",
            "firebase/app-check",
            "firebase/ai",
          ],
          react: ["react", "react-dom"],
          chess: ["chess.js"],
        },
      },
    },
  },
});
