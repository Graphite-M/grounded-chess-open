<h1 align="center">Grounded Chess</h1>

<p align="center">An Opponent Twin built from Chess.com, Lichess, or PGN games, with LEM Chess Lite R9 choosing moves beyond the recorded openings. Stockfish checks the board and Gemini offers a lesson based on that analysis.</p>

<p align="center">
  <a href="https://grounded-chess-hybrid.web.app/"><img src="./docs/media/open-live-demo.svg" alt="Open the live Grounded Chess demo" width="190" height="44" /></a>
  &nbsp;
  <a href="https://github.com/Graphite-M/grounded-chess"><img src="./docs/media/view-source.svg" alt="Browse the public source repository" width="194" height="44" /></a>
</p>

<p align="center"><a href="#try-it-in-three-minutes">Demo</a> · <a href="#how-it-works">How it works</a> · <a href="#capabilities">Capabilities</a> · <a href="#measurements">Measurements</a> · <a href="#run-locally">Run locally</a> · <a href="#privacy-and-security">Privacy and security</a> · <a href="#licenses">Licenses</a></p>

<a href="https://grounded-chess-hybrid.web.app/"><img src="./docs/media/grounded-chess-r9-twin.webp" alt="Grounded Chess running a profile-specific R9 endgame, showing the move list, Stockfish’s independent evaluation, and a Gemini Nano coaching lesson." width="100%" /></a>

---

## How it works

| Step | What you see |
| --- | --- |
| **Choose an opponent** | Select public games from Chess.com or Lichess, import a PGN, or load the included fictional game. Choose which imported games and which player's side to use. |
| **Play their Twin** | The Twin recalls the opponent's recorded choice in a matching opening position. The board identifies a remembered reply. |
| **See R9 take over** | Outside the book, the LEM Chess Lite R9 searches and chooses locally in the browser. The board labels R9's move and keeps it separate from the Twin's recalled moves. |
| **Check and understand** | Stockfish independently evaluates the position. Ask the coach for a lesson, then read whether the answer came from Gemini on device, Gemini in the cloud, or the deterministic offline coach. |

## Try it in three minutes

1. Open [Grounded Chess](https://grounded-chess-hybrid.web.app/).
2. Go to **Play → Play Agent → Change / Clone → Clone Player**.
3. Choose **Chess.com**, **Lichess**, or **Paste PGN**. For an instant offline demo, select **Use example game**. To use the included PGNs, paste the [short opening sample](./examples/opponent-twin.pgn) or the [Twin and endgame sample](./examples/opponent-twin-endgame.pgn). Select a player and the games you want their Twin to learn from.
4. Start the game. Against the included fictional Twin, play **1.e4** to recall **1…e5**. Play **2.a3** to step outside its recorded opening and see R9 calculate a fresh reply.
5. Open **Compare R9 styles** to switch between profiles A and B. One starts with **Qf6+**, the other with **Qe4**. Both force mate in five. Defend as Black, then return to your own game with its moves intact.
6. Make a move and choose **Explain my move**. When a model answers, Grounded Chess labels its source on the coach card. Stockfish's evaluation remains separately visible.

The full example game supplies 13 eligible endgame decisions for Blair as Black and 14 for Ava as White.

## Capabilities

### Opponent Twin

Import games from Chess.com or Lichess, upload or paste PGN, choose individual games, and choose which player's decisions to fit. The style model learns from selected choices in eligible positions. A Twin brings a book of observed opening moves into the same game where the browser engine answers unfamiliar positions.

### LEM Chess Lite R9

R9 is a first-party Rust engine compiled to WebAssembly. Its search is based on the MIT-licensed Hobbes 3.0 engine. A trained LEM evaluation network scores positions. In supported queen-versus-king and rook-versus-king endings, a generated proof table selects an exact result and mate distance. A Twin's style profile can distinguish among moves with the same optimal result and distance. The downloadable source includes the network weights, table generator, build instructions, and notices. See the [R9 source and rebuild guide](./engines/r9/README.md).

### Stockfish and the coach

A separate Stockfish 19 Lite worker evaluates positions and grades the human player's moves. Its results do not select R9's move or train the Twin. The coach uses checked facts from the board to choose a teaching focus. With Firebase configured, the coach can ask Gemini through Firebase AI Logic. On a compatible Chrome installation it can use Gemini Nano on device. Grounded Chess labels the source. When a model is unavailable, the rules-based offline coach supplies a clearly labeled explanation.

### Play, review, train

Play an imported Twin, ask **Scout Opponent** for a checked summary of the player's openings and style, review key positions from a finished game, and turn mistakes into spaced-repetition drills. The **Compare R9 styles** action starts the A/B profile comparison directly on the main board. See the [feature guide](./docs/FEATURES.md) and [hybrid AI architecture](./docs/ARCHITECTURE.md).

## Measurements

| Experiment | Result | Scope |
| --- | --- | --- |
| **R9 move quality** | In a fresh sample of 16 positions from eight openings, mean loss against Stockfish depth 12 was **47, 32, 13, and 8 centipawns** for Beginner, Casual, Club, and Strong. All settings requested the same 100 ms search. | A small, synthetic position sample, not an Elo rating. The full method, timings, and uncertainty are in [R9 difficulty results](./docs/R9-DIFFICULTY.md). |
| **R9 search time** | For those 16 positions, median was **100.3 ms**, p95 **101.6 ms**, and maximum **102.8 ms**. | Eleven of sixteen calls exceeded 100 ms wall time. |
| **Opening rehearsal** | For 48 Lichess players, each personal book was fitted on 32 earlier blitz games and scored on that player's next 16 games (768 later games total). On positions where both books made a prediction, the personal book matched **798 of 919** choices; the pooled book matched **400 of 919**. Mean paired gain by player was **42.4 percentage points** (95% player-bootstrap interval **34.8–50.1**). | The selected positions covered 10.33% of later opening moves. The evaluation used the CC0 Lichess open game database; individual game records are not included here. |
| **On-device coaching** | An earlier web build received **24 of 24** passing model responses, with **2.44 s** median latency after an **11.28 s** warm-up. | Chrome 158 on one Mac, 26 November 2026. This tested the Firebase AI Logic on-device route on that machine. It did not test cloud latency or learning outcomes. |

The included PGNs and interactive sample games are fictional. The opening-rehearsal result comes from a separate evaluation on CC0 Lichess open database games. Individual game records are not included in this repository.

## Run locally

Use Node.js 24 or 26 and pnpm 10.22.0.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Play, Review, Training, PGN import, R9, and local storage work in demo mode. Run the production build and preview to check the installable web app and offline cache.

```sh
pnpm build:web
pnpm --filter @grounded-chess/web preview
```

For a complete source checkout, verify the types and tests before building.

```sh
pnpm typecheck
pnpm test
pnpm build:web
pnpm build:ext
```

You can also open the standalone R9 demo directly. Download the repository ZIP, extract it, then open [apps/r9/index.html](./apps/r9/index.html). Its board, engine and endgame tables work without installation.

### Firebase and Gemini

The public hosted app reads its Firebase client configuration from the same-origin Firebase Hosting endpoint. Firebase browser configuration identifies a project. It is delivered to the browser at runtime and does not contain an administrative credential. App Check is enabled for the hosted app. Cloud coaching and sync require the deployed Firebase project to allow the relevant services. A test may instead choose on-device Gemini Nano or the deterministic offline coach.

For your own deployment, configure Firebase and App Check using the [development guide](./docs/DEVELOPMENT.md). Never add a service-account key, Gemini Developer API key, Firebase App Check debug token, or private credential to the repository or the built app. [Firebase web API key guidance](https://firebase.google.com/docs/projects/api-keys) · [Firebase App Check](https://firebase.google.com/docs/app-check)

## Privacy and security

- The release contains no real `.env` file, Firebase project alias, App Check debug token, player dataset, or service credential. `.env.example` documents local configuration.
- The two included PGNs use fictional names and games.
- Cloud scouting sends the selected display name, game count, rating or strength level, style figures, and up to four opening summaries. The request uses those structured facts, not the imported PGNs.
- Firebase sync stores a signed-in player's data under their own user record. Firestore rules restrict each record to that account. Shared demo answers are publicly readable and writes remain closed without a separately configured seeding account.
- The public Firebase web API key and reCAPTCHA site key are browser identifiers, not administrator credentials. Firebase documents that web API keys can be included in client apps. Apply API restrictions and App Check to the Firebase project. Never publish a Gemini Developer API key or service account credential.
- The hosted app requests public Chess.com games from Chess.com. For Lichess, the selected username and public game records pass through the [Grounded Chess import service](./services/lichess-import/README.md) on Vercel. The function adds the application’s name to the request and returns the records to the browser. Pasted PGNs are parsed in the browser.

## Licenses

Grounded Chess, the original R9 code, the LEM network weights, and the R9 proof-table generator are licensed under Apache-2.0. The opening-rehearsal study used the CC0 Lichess Open Database. Third-party components retain their own licenses. The R9 search includes MIT-licensed Hobbes 3.0 code. The bundled Stockfish 19 Lite WebAssembly is licensed under GPLv3. Its corresponding source information and license are in [STOCKFISH_LICENSE.txt](./STOCKFISH_LICENSE.txt). Component notices are collected in [NOTICE](./NOTICE), and the full Apache license is in [LICENSE](./LICENSE).

<p align="center"><a href="https://grounded-chess-hybrid.web.app/"><img src="./docs/media/open-live-demo.svg" alt="Open the live Grounded Chess demo" width="190" height="44" /></a> &nbsp; <a href="https://github.com/Graphite-M/grounded-chess"><img src="./docs/media/view-source.svg" alt="Browse the public source repository" width="194" height="44" /></a></p>
