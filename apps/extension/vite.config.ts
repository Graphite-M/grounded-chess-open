import { resolve } from "node:path";
import { build as viteBuild, defineConfig, type Plugin } from "vite";

/**
 * The extension's App Check debug token is entered by the tester in the
 * options page and kept in chrome.storage.local. A token in .env (used by the
 * web dev build) must never be baked into the extension bundle, so it is
 * replaced with an empty string in every extension build.
 */
const NO_BUILT_IN_DEBUG_TOKEN = {
  "import.meta.env.VITE_FIREBASE_APPCHECK_DEBUG_TOKEN": JSON.stringify(""),
};

/**
 * Chrome MV3 content scripts cannot execute top-level ES `import` statements.
 * After the main ESM build finishes (background, offscreen, popup + public assets),
 * this plugin bundles `src/content.ts` as a single self-contained IIFE (`dist/content.js`)
 * with zero external chunk imports.
 */
function buildContentScriptIifePlugin(): Plugin {
  return {
    name: "build-mv3-content-script-iife",
    apply: "build",
    async closeBundle() {
      await viteBuild({
        configFile: false,
        root: __dirname,
        envDir: "../../",
        base: "./",
        define: NO_BUILT_IN_DEBUG_TOKEN,
        publicDir: false,
        logLevel: "warn",
        build: {
          outDir: "dist",
          emptyOutDir: false,
          copyPublicDir: false,
          sourcemap: false,
          lib: {
            entry: resolve(__dirname, "src/content.ts"),
            name: "GroundedChessContent",
            formats: ["iife"],
            fileName: () => "content.js",
          },
          rollupOptions: {
            output: {
              inlineDynamicImports: true,
              extend: true,
            },
          },
        },
      });
    },
  };
}

export default defineConfig({
  envDir: "../../",
  base: "./",
  define: NO_BUILT_IN_DEBUG_TOKEN,
  plugins: [buildContentScriptIifePlugin()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        background: resolve(__dirname, "src/background.ts"),
        offscreen: resolve(__dirname, "offscreen.html"),
        popup: resolve(__dirname, "popup.html"),
        options: resolve(__dirname, "options.html"),
      },
      output: {
        entryFileNames: "[name].js",
        chunkFileNames: "chunks/[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash][extname]",
      },
    },
  },
});
