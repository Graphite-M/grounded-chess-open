# Grounded Chess for Android

Native Kotlin and Jetpack Compose companion app for Grounded Chess Hybrid AI. It uses the Firebase AI Logic Android hybrid inference SDK (`firebase-ai` and `firebase-ai-ondevice` for Gemini Nano through AICore, with cloud fallback).

## Key capabilities

- Offline-first drills: an 8×8 board with FEN parsing, legal move validation, 6 built-in starter drills, 3-stage hints, spaced repetition (`1, 3, 7, 14, 30` days), and real-time Firestore sync (`users/{uid}/exercises`, with a persistent offline cache).
- Hybrid AI drill coach: calls `Firebase.ai(backend = GenerativeBackend.googleAI()).generativeModel(...)` with `OnDeviceConfig(mode = InferenceMode.PREFER_ON_DEVICE)`. The Remote Config value `cloud_fallback_model` (default `gemini-3.5-flash-lite`) is the cloud fallback. As in the web app, each answer shows where it came from (**On device · Gemini Nano**, **Cloud · `<model id>`** or **Offline coach (no AI)**). **Moves checked** appears only for a model answer that passed the move check. The card also shows the latency and the AICore `OnDeviceModelStatus`.
- Synced game reviews and a cloud study plan: a real-time Firestore listener on `users/{uid}/games`, with one-tap `PREFER_IN_CLOUD` study plans (Remote Config `cloud_deep_review_model`, default and current value `gemini-3.5-flash-lite`).
- Fallback chain and deadlines (`HybridCoachRepository`, `CloudModelPolicy`): model ids pass the web app's allowed list, and cloud calls get thinking headroom (`gemini-4-hydrogen` thinks at `LOW`). An empty or `MAX_TOKENS` answer is never shown under a model name. The next model or the offline coach answers instead, with the reason on the card. Each call has a deadline (20 s for the drill coach, 45 s for the study plan).
- Move check (`MoveCheck.kt`, a port of the web app's check): a drill-coach answer may name only the drill's solution and moves in its checked facts, and before the drill is solved it may not name the solution. A study plan may name only moves of the game. A rejected Gemini Nano answer is followed by the cloud (except in On-device only mode). A rejected cloud answer is replaced by the offline coach, and the card says why. Android has no engine, so the key-reason and figure checks of the web app do not run here.
- Sample games: until the web app syncs reviewed games, the Games tab shows three sample games marked **SAMPLE**. They show no accuracy or mistake count, because those come only from the web app's engine review.
- Hybrid AI controls and telemetry: live `onDeviceExtension.checkStatus()`, `download()` and `warmUp()` controls for Gemini Nano, a runtime `InferenceMode` selector, a Remote Config inspector, App Check status (`DebugAppCheckProviderFactory` in debug, `PlayIntegrityAppCheckProviderFactory` in release) and Anonymous Auth status.

## Offline mode

Without Firebase configuration, the app starts in demo mode and provides the built-in drills and offline coach. Cloud sync and cloud answers require a Firebase project configured by the developer. On-device inference requires a supported Android device with AICore and Gemini Nano available.

## Build requirements

- JDK 21 (bytecode target Java 17)
- Android SDK Platform 36 (`compileSdk = 36`, `targetSdk = 36`, `minSdk = 26`)
- Gradle 9.6.1, pinned by the checked-in Gradle Wrapper (AGP `9.5.2`, Compose Compiler plugin `2.3.21`)

## Build from a fresh checkout

Install JDK 21 and Android SDK Platform 36. Set `JAVA_HOME` to the JDK and `ANDROID_HOME` to the Android SDK, then run the wrapper from any fresh checkout:

```bash
cd apps/android
./gradlew --version
./gradlew :app:assembleDebug
```

On Windows, run `gradlew.bat :app:assembleDebug`. The wrapper downloads the pinned Gradle 9.6.1 distribution and verifies its published SHA-256 before use. The build compiles in demo mode without Firebase files or credentials. Firebase sync and model requests remain unavailable until you configure your own Firebase project. The app provides its built-in drills and offline coach in demo mode.

Output APK:
`apps/android/app/build/outputs/apk/debug/app-debug.apk`

With an Android emulator or device connected over ADB, install and launch the demo build:

```bash
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb shell am start -n dev.groundedchess.app/.MainActivity
```

On November 30, 2026, the public source built with JDK 21 and started on an Android 16 emulator (API 36) without Firebase configuration. Its opening screen showed the **Back-Rank Mate** drill and the **Demo Mode** badge. [Screenshot from the emulator](../../docs/media/android-16-starter-drill.png)

## Enabling Firebase and sync

Choose either option:

1. **Standard `google-services.json`**:
   - Download `google-services.json` for package `dev.groundedchess.app` from the Firebase console.
   - Place it at `apps/android/app/google-services.json` (gitignored). The Gradle build automatically applies `com.google.gms.google-services` when present.
2. **Gradle / `local.properties` config**:
   - Copy `apps/android/local.properties.example` to `apps/android/local.properties`.
   - Fill in `FIREBASE_API_KEY`, `FIREBASE_APP_ID`, and `FIREBASE_PROJECT_ID`.
   - `GroundedChessApplication` initializes `FirebaseApp` automatically via `FirebaseOptions.Builder()`.

## App Check debug token

Debug builds use `DebugAppCheckProviderFactory`. The SDK prints the token once per launch to logcat under the tag `com.google.firebase.appcheck.debug.internal.DebugAppCheckProvider` ("Firebase App Check debug token: …"):

```bash
adb logcat -s com.google.firebase.appcheck.debug.internal.DebugAppCheckProvider
```

Register it in the Firebase console (App Check → Apps → the Android app → Manage debug tokens). The token is stored with the installed app: update with `adb install -r`, because uninstalling creates a new token. Never commit it.

To use a token you already registered (for example one per tester), put `APP_CHECK_DEBUG_TOKEN=<token>` in the untracked `apps/android/local.properties` (or pass `-PAPP_CHECK_DEBUG_TOKEN=…`, or set the environment variable). Debug builds then put it in the string resource `firebase_app_check_debug_token`, which `firebase-appcheck-debug` 20.1 reads instead of making its own token; release builds never contain it, and the library ignores it in a non-debuggable build.
