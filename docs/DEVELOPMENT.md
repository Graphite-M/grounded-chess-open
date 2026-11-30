# Development

## Requirements

- Node.js 24 or 26
- pnpm 10.22.0 (`corepack enable`)
- Desktop Chrome for the web app and extension
- The [Android companion](../apps/android/README.md) builds with JDK 21, Android SDK Platform 36 and the included Gradle wrapper.

## Run locally

```bash
pnpm install
cp .env.example .env.development.local   # optional: configure your own Firebase web app
pnpm dev               # http://localhost:5173
```

Without Firebase settings, the web app runs locally with the engine, offline coach, review, training, and local storage. An account is not required. If the browser supports Gemini Nano, the web app can also use it directly.

To run the Chrome extension, build it and load `apps/extension/dist` as an unpacked extension from `chrome://extensions`. Register a debug token with your own Firebase App Check project and enter it in the extension's options page. The extension never includes a token from an environment file.

To build Android, configure a JDK and Android SDK, then run `gradle :app:assembleDebug` from `apps/android`. Firebase is optional for the offline demo; see [the Android README](../apps/android/README.md) to configure your own project.

## Firebase configuration

The tracked `.env.example` and `.env.production.example` files contain empty fields only. Use `.env.development.local` for local browser development and `.env.production.local` for production builds; both are git-ignored. Supply configuration for a Firebase project you own. This checkout has no `.firebaserc` project alias; every Firebase deploy command must specify your project with `--project YOUR_FIREBASE_PROJECT_ID`, or you can create a local alias with the Firebase CLI.

Enable AI Logic, Authentication (including the Anonymous sign-in provider), Firestore, Remote Config, and App Check in your Firebase project. For local browser development, use a separate Firebase web app and reCAPTCHA key restricted to `localhost`; configure an Enterprise or v3 site key to use the real provider. When Firebase is configured without a site key, the SDK's debug provider is used; setting `VITE_FIREBASE_APPCHECK_DEBUG_TOKEN` explicitly opts into that provider, or supplies a registered debug token. A production web build rejects any non-empty `VITE_FIREBASE_APPCHECK_DEBUG_TOKEN`; configure a reCAPTCHA site key for the production domain instead. Android release builds use Play Integrity. The extension accepts a registered debug token only through its options page.

`remoteconfig.template.json` is a template for Grounded Chess parameters. When configuring a Firebase project that already serves other applications, merge these parameters with its existing Remote Config template before deployment; do not replace other applications' settings with this file.

Firebase client configuration is public browser configuration, not a secret. On Firebase Hosting web.app and firebaseapp.com origins, the app obtains the API key and remaining client configuration at runtime from the same-origin `/__/firebase/init.json` endpoint. The web app ID and project ID are supplied as build-time identifiers because Firebase Hosting's response may omit the app ID. The app checks the hostname, requires HTTPS, rejects redirects, caps the response size, and verifies that the runtime project matches the expected project. Local previews use `.env.development.local`; browser extensions use their own environment and never use the Hosting endpoint. The SDK's Firebase API key is still visible to anyone using the hosted app, as required by the Firebase web SDK. Restrict it to Firebase services in Google Cloud. Never include a Gemini Developer API key, service-account credential, App Check debug token, or other secret in the web build.

For the hosted coach, register the web app and Firebase Hosting site in the same project, enable AI Logic, Authentication, Firestore, Remote Config, and App Check, and allow the deployed Hosting origin in Authentication and App Check. Configure a reCAPTCHA site key for that origin through the build environment. A reCAPTCHA site key is public and can be bundled, while its matching secret stays in Google Cloud. Choose the Firebase project explicitly:

```bash
pnpm typecheck && pnpm test
VITE_FIREBASE_PROJECT_ID=YOUR_FIREBASE_PROJECT_ID \
VITE_FIREBASE_APP_ID=YOUR_FIREBASE_WEB_APP_ID \
VITE_RECAPTCHA_ENTERPRISE_SITE_KEY=YOUR_PUBLIC_RECAPTCHA_SITE_KEY \
pnpm build:web
npx firebase-tools deploy --only hosting --project YOUR_FIREBASE_PROJECT_ID
```

Firebase deployment is not part of install, test, typecheck, or build commands.

To check cloud coaching after deployment, use a fresh Chrome profile without Google sign-in. The hosted app starts an anonymous Firebase session. Choose **Hybrid AI → Cloud**, play a move, then select **Explain my move**. A fresh cloud answer shows its model in the Coach card and under **Hybrid AI → Route log**. The drawer’s **Passed check** measures whether the answer passed the chess checks. When Firebase declines browser verification, the route log gives the reason available to the app. **Ask again** makes a new attempt through the Firebase SDK, which manages its own retry interval. [Firebase App Check for AI Logic](https://firebase.google.com/docs/ai-logic/app-check)

## Shared demo answers

The optional `publicAiCache` collection contains shared scouting answers. Anyone can read it. The tracked Firestore rules use a placeholder seeder UID, so writes are denied until the project owner configures a specific anonymous account. The rules never grant general write access.

To seed a cache in a Firebase project you own:

1. Configure a repository-root `.env` file with your own Firebase web app and a registered App Check debug token. The seeding script reads `.env` or shell environment variables; browser development uses `.env.development.local` instead.
2. Run `pnpm seed:ai-cache` without flags. This is a dry run: it signs in anonymously and prints the account UID and the plan, but asks no model and writes nothing.
3. Put that UID into the `isSeeder()` check in `firestore.rules` locally. Keep the UID out of committed source.
4. Deploy only the rules to your explicitly selected project: `npx firebase-tools deploy --only firestore:rules --project YOUR_FIREBASE_PROJECT_ID`.
5. Run `pnpm seed:ai-cache --write`. The script stores only fresh cloud answers that pass the app's checks.
6. Restore the placeholder in your local `firestore.rules` file. The deployed rules remain restricted to the seeder UID you configured for your project.

The script stores its anonymous account refresh token under `.seed-ai-cache/`; never add that directory or its contents to version control. `--only <id,id>` limits a run to named presets or historical packs; `--force` asks again when an answer already exists.

## Test and build

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e
pnpm test:e2e:extension
```

`pnpm test:e2e` builds the web app and runs the offline reload check in Chrome. `pnpm test:e2e:extension` builds the extension and checks its Chess.com integration and fair-play behavior in Chrome. Neither command writes screenshots or evidence files into the repository.
