# Chrome extension and Android

## Chrome extension for Chess.com

The Manifest V3 extension reads the board from the Chess.com page DOM. It hosts Stockfish WebAssembly and Firebase AI Logic in an offscreen document, then shows the engine's move and coaching in a panel beside the board.

### Fair play

The extension does not analyze an in-progress game against another person. This follows the [Chess.com Fair Play Policy](https://www.chess.com/legal/fair-play). The policy decision is implemented in `resolveLiveAssistPolicy` in `packages/chess-core/src/reader.ts` and covered by unit tests.

| Page state | Extension behavior |
| :--- | :--- |
| Analysis board or game against the computer | Shows analysis and coaching |
| In-progress game against a person | Shows the fair-play message and performs no engine or AI analysis |
| Finished game against a person | Offers a review after positive game-over evidence is present |

The content script and offscreen document both enforce the policy. Game-over evidence comes from the board's own move list or its game-over dialog; unrelated page text is ignored.

The extension cannot load reCAPTCHA under Manifest V3 restrictions. For a developer's Firebase project, register a debug token and enter it on the extension options page. Extension builds do not include a token from environment files.

## Android companion app

The native app uses Kotlin and Jetpack Compose. It provides offline-first drills, synchronized game reviews, a study-plan flow, and a Hybrid AI screen. The drill coach prefers Gemini Nano through AICore when the device supports it; cloud inference and the offline coach are fallbacks.

The Android app checks that model answers refer to moves in the drill or reviewed game. It has no chess engine, so the engine-based key-reason and figure checks available to the web app are not present on Android.

Debug builds use the Firebase App Check debug provider. Release builds use Play Integrity. Configure the app with the Firebase project and package ID you own; see [Development](./DEVELOPMENT.md) and [the Android README](../apps/android/README.md).

## Browser and offline behavior

The web app is an installable PWA. After its first online visit, the service worker can serve the app shell and Stockfish files offline. Firebase, authentication, sync, Remote Config, and cloud model requests are not cached. Simulate offline disables cloud AI requests; it does not disable Firebase sync by itself.
