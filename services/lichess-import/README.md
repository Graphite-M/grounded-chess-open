# Lichess import relay

This small Vercel Node function adds the identifying `User-Agent` required for the Lichess public API. When the relay is enabled, users' public game data transits through Vercel on its way from Lichess to the browser. It accepts only a validated username and either a profile request or a bounded standard-games export. The upstream origin and paths are fixed in code.

The public Grounded Chess build uses `https://grounded-chess-import.vercel.app/api/lichess`. To try a real import, [open the demo](https://grounded-chess-hybrid.web.app/) and choose **Change / Clone → Clone Player → Lichess**.

## Deploy

Create a Vercel project with this folder as its project root and deploy it. No environment variables, API keys, tokens, databases, or external packages are required. Add the deployed function URL to the web app build as `VITE_LICHESS_IMPORT_URL`, including `/api/lichess`, to opt into the relay. When the variable is unset, the app keeps its existing direct browser import path.

The function allows the production Firebase Hosting origin and local development origins, rejects other browser origins, does not accept credentials, and does not store or application-log imported games. It caps game exports at 1,000 and 20 MiB, applies upstream deadlines, projects out unused Lichess fields, and streams NDJSON so Vercel's buffered response size limit does not block large imports. It forwards `429` with `Retry-After` without retrying; the web app handles the user-facing rate limit wait.

## Local checks

Run `npm test` from this folder. The tests use Node's built-in test runner and mock Lichess responses.
