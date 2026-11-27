/**
 * Lets Node run the workspace TypeScript sources directly (Node strips the types itself).
 * The packages import each other with ".js" specifiers, as the bundler expects; this hook
 * resolves such a specifier to the ".ts" file next to it when that file exists.
 *
 * Usage: node --import ./scripts/ts-source-resolution.ts scripts/<script>.ts
 */
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    const isRelative = specifier.startsWith("./") || specifier.startsWith("../");
    if (isRelative && specifier.endsWith(".js") && context.parentURL?.endsWith(".ts")) {
      const candidate = new URL(`${specifier.slice(0, -3)}.ts`, context.parentURL);
      if (existsSync(fileURLToPath(candidate))) {
        return nextResolve(candidate.href, context);
      }
    }
    return nextResolve(specifier, context);
  },
});
