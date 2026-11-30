<h1 align="center"><img src="./docs/media/grounded-chess.svg" alt="Grounded Chess — LEM Chess Lite R9 and Opponent Twin" width="100%" /></h1>

<p align="center">Play the opening moves a player chose in real games. Leave the repertoire and the Twin can choose among R9’s strong middlegame moves using a model fitted to that player.</p>

<p align="center">
  <a href="https://grounded-chess-hybrid.web.app/"><img src="./docs/media/open-live-demo.svg" width="190" height="44" alt="Open live demo" /></a>
  <a href="./apps/web"><img src="./docs/media/view-source.svg" width="194" height="44" alt="Browse source" /></a>
</p>

<p align="center">
  <a href="#try-it-in-three-minutes"><img src="./docs/media/nav-walkthrough.svg" width="132" height="32" alt="Walkthrough" /></a>
  <a href="#lem-chess-lite-r9"><img src="./docs/media/nav-engine.svg" width="94" height="32" alt="Engine" /></a>
  <a href="#measurements"><img src="./docs/media/nav-results.svg" width="99" height="32" alt="Results" /></a>
  <a href="#run-locally"><img src="./docs/media/nav-setup.svg" width="88" height="32" alt="Setup" /></a>
</p>

<a href="https://grounded-chess-hybrid.web.app/"><img src="./docs/media/grounded-chess-r9-twin.webp" alt="The main board in the R9 endgame demo, with a move list, an independent Stockfish evaluation and a Gemini Nano coaching lesson." width="100%" /></a>

## Try it in three minutes

**Compare two R9 endgame styles in two clicks.** Open the [live demo](https://grounded-chess-hybrid.web.app/). Both presets are ready to play without importing games. On a first visit, Firebase starts an anonymous session automatically.

1. In **Play → Match**, select **Compare R9 styles**. **Profile A** moves the white queen from c6 to f6 with check (**Qf6+**).
2. Select **Profile B**. The board replays White’s first move from the same position. This time the queen goes from c6 to e4 (**Qe4**).

For both moves, R9 shows **Mate in 5 from the start**. After White’s first move, the separate Stockfish label reads **White mates in 4**. You can now defend as Black or select **Back to my game**.

Open the demo and choose **Change / Clone → Clone Player**. All three imports work without a Google account.

| Import | At the board |
| --- | --- |
| **Chess.com** | Enter a public username, request recent games, select the games to include, then choose **Create Twin → Play**. |
| **Lichess** | Choose **Lichess** and follow the same steps using a public Lichess username. |
| **Paste PGN** | Paste the [fictional sample game](./examples/opponent-twin-endgame.pgn), select **Blair Example**, then **Clone Player → Play**. **Upload .pgn** and **Use example game** are also available. |

**Try the handoff yourself.** With Blair playing Black, play **1.e4**. The Twin repeats **1…e5**, and the board shows how many imported games contained that reply. The sample continues **2.Nf3**. Play **2.a3** instead. R9 searches the new position and the board shows its name beside the reply.

| After 1.e4 · the Twin remembers | After 2.a3 · R9 searches | After 5.d3 · player style |
| --- | --- | --- |
| ![Match panel showing e5 from the opening book in one of one game](./docs/media/twin-book.webp) | ![Match panel showing Nf6 chosen by R9 after a3, with the Stockfish check shown separately](./docs/media/twin-r9.webp) | ![Live demo. The Twin chose d6 from four R9 candidates using preferences fitted on 21 earlier decisions](./docs/media/twin-middlegame.webp) |

**Try the player’s middlegame style.** With a freshly imported Blair, follow **1.e4 e5 2.Nf3 Nc6 3.Bb5 a6 4.Bxc6 bxc6**, then play **5.d3**. Look for **R9 · Player style** beside the reply. Open the label to see how many moves R9 checked and how many earlier decisions shaped the player’s preferences. [How the revised Twin chooses](./docs/TWIN-STYLE-V2.md)

**Try the Gemini coach without a Google account.** Open **Hybrid AI**, choose **Cloud**, then return to the board and play a move. Once Stockfish has checked it, choose **Explain my move**. In the position after `1.e4 g6 2.a3 c5`, for example, `3.Nf3` brings the knight off g1 and puts the central squares d4 and e5 within its reach. For weaker moves, the coach can show what the opponent can take or what a better move would accomplish. **Cloud** names the Gemini model that selected the teaching focus and approach. The app writes the sentences using the checked position. **Offline coach (no AI)** identifies the rules-based explanation. Open **Hybrid AI → Route log** to check which route served your move. [Four lessons tested on the public demo](./docs/FEATURES.md#live-coach-verification)

**Try the coach offline.** With Gemini Nano available in Chrome, turn on **On-device only** and **Simulate offline** in **Hybrid AI**. Request a lesson and look for **Gemini Nano (on device)** in the route log. In Chrome Stable and Dev, Nano selected a focus and approach for both `3.Nf3` and `2.g4`. The app displayed the lessons with zero cloud AI calls. [Replay the two positions and see the logs](./docs/FEATURES.md#gemini-nano-offline)

## How it works

| On the board | Who makes the decision |
| --- | --- |
| A familiar opening position | The Twin chooses a move recorded for that player and color. The opening-book label shows the supporting game count. |
| An unfamiliar middlegame | R9 finds strong candidates. The Colab-trained network scores them. A local model adjusts those scores using the player’s earlier choices among legal alternatives. |
| A forced line or supported three-piece ending | R9 handles the forced line. Its exact endgame tables and endgame style profile handle supported endings. |
| A move you want to understand | Stockfish checks the position independently. Select **Explain my move** for a lesson. Its label identifies on-device Gemini, cloud Gemini, or the rules-based offline coach. |

## Capabilities

### Opponent Twin

Select individual games when importing from Chess.com or Lichess. For a pasted or uploaded PGN, choose the player whose decisions to learn. The full fictional sample contains 13 eligible endgame decisions for Blair as Black and 14 for Ava as White. The style model learns from selected choices in eligible positions. In the middlegame, up to 24 sampled decisions fit a 64-value network profile, and up to 384 sampled decisions fit additional preferences for pieces, squares and captures. Both steps run on device. Previously saved profiles still play. Reimport their games to fit the new preferences.

### LEM Chess Lite R9

R9 is a first-party Rust engine compiled to WebAssembly. Its search is based on the MIT-licensed Hobbes 3.0 engine. A trained LEM evaluation network scores positions. In supported queen-versus-king and rook-versus-king endings, a generated proof table selects an exact result and mate distance. A Twin's style profile can distinguish among moves with the same optimal result and distance. The downloadable source includes the network weights, table generator, build instructions, and notices. See the [R9 source and rebuild guide](./engines/r9/README.md).

### Stockfish and the coach

A separate Stockfish 19 Lite worker evaluates positions and grades the human player's moves. Its results do not select R9's move or train the Twin. For **Explain my move**, Firebase AI Logic asks Gemini for two choices, `{focus, approach}`, from options allowed for the position. The app validates both choices and assembles the sentences from checked board and engine facts. The badge identifies the model that chose the lesson, including Gemini Nano on supported devices. When a model is unavailable, the rules-based offline coach supplies a clearly labeled explanation.

### Play, review, train

Play an imported Twin, ask **Scout Opponent** for a checked summary of the player's openings and style, review key positions from a finished game, and turn mistakes into spaced-repetition drills. The **Compare R9 styles** action starts the A/B profile comparison directly on the main board. See the [feature guide](./docs/FEATURES.md) and [hybrid AI architecture](./docs/ARCHITECTURE.md).

## Measurements

**Does Twin recognize a player of the same rating?** On **24,288 new games from 506 players**, the Colab-trained candidate predicted **45.13%** of the moves with the correct history and **44.99%** with the matched player's history. The difference was **+0.140 percentage points** (97.5% interval -0.082 to +0.362). The public demo keeps Twin v2. [Two-month test, chart and reproducible data](./docs/TWIN-CONTRAST.md)

Across **24,096 unseen middlegames from 502 different players**, the deployed Twin v2 predicted more human moves than the generic network in both months. Against a rating-matched partner’s profile, the correct profile gained 13 matches in April and lost 5 in July. A further Colab training run gained 16 hits over a matched partner in **12,096 fresh October games**, with an interval spanning zero. In **12,000 fresh November games**, a wider R9 list predicted 165 more moves with the correct profile, but the matched partner still predicted one more move than the correct profile. The demo keeps Twin v2 with the four-move limit. [November results](./docs/TWIN-WIDTH.md) · [October results](./docs/TWIN-COLAB.md) · [April results](./docs/TWIN-STYLE-V2.md) · [July results](./docs/TWIN-CONTEXT.md)

| Experiment | Result | Scope |
| --- | --- | --- |
| **Wider R9 candidate list** | Across **12,000** fresh November games, human-move coverage rose **53.08% → 62.05%**. Wide-list accuracy was **45.75% own / 45.76% matched peer**. | The demo keeps the released four-move limit. [Accuracy and independent Stockfish checks](./docs/TWIN-WIDTH.md) |
| **Colab player-style fine-tuning** | On **12,096** new October games, the trained adapter predicted **46.35%** with the correct profile and **46.21%** with a similarly rated partner. Twin v2 with the correct profile scored **46.25%**. | Own minus partner **+0.132 points** (97.5% interval -0.198 to +0.463). The demo retains Twin v2. [Results, method and pair counts](./docs/TWIN-COLAB.md) |
| **Off-book middlegame imitation** | Across **12,096 later games from 252 new players**, the revised Twin matched **45.11%** with the correct profile, **45.00%** with a rating-matched partner and **43.49%** with the general network. | Own versus partner **+0.11 points** (−0.21 to +0.42). Own versus the previous own profile **+0.025 points** (−0.24 to +0.29). [New matched-player study](./docs/TWIN-STYLE-V2.md) · [Previous release](./docs/TWIN-INDEPENDENT-REPLICATION.md) |
| **Position-context follow-up** | In **12,000** new July games, the contextual profile matched **45.425%**, the rating-matched partner **45.55%**, and the released Twin v2 with the correct profile **45.51%**. | The candidate missed the promotion criterion. The demo uses Twin v2. [Independent July study](./docs/TWIN-CONTEXT.md) |
| **R9 move quality** | In a fresh sample of 16 positions from eight openings, mean loss against Stockfish depth 12 was **47, 32, 13, and 8 centipawns** for Beginner, Casual, Club, and Strong. All settings requested the same 100 ms search. | A small, synthetic position sample, not an Elo rating. The full method, timings, and uncertainty are in [R9 difficulty results](./docs/R9-DIFFICULTY.md). |
| **Earlier R9 match against full Stockfish 19** | 11 wins, 107 draws, 202 losses at 100 ms per move (**64.5/320 points**). | The earlier R9 binary shared the demo’s evaluation weights. Its match-specific deficit was **239 Elo** (95% interval 213–267). The deployed Twin has no measured tournament rating. [Match conditions and build identity](./docs/R9-DIFFICULTY.md#full-game-strength-reference) |
| **R9 search time** | For those 16 positions, median was **100.3 ms**, p95 **101.6 ms**, and maximum **102.8 ms**. | Eleven of sixteen calls exceeded 100 ms wall time. |
| **Opening rehearsal** | For 48 Lichess players, each personal book was fitted on 32 earlier blitz games and scored on that player's next 16 games (768 later games total). On positions where both books made a prediction, the personal book matched **798 of 919** choices; the pooled book matched **400 of 919**. Mean paired gain by player was **42.4 percentage points** (95% player-bootstrap interval **34.8–50.1**). | The selected positions covered 10.33% of later opening moves. The evaluation used the CC0 Lichess open game database; individual game records are not included here. |
| **On-device coaching** | An earlier web build received **24 of 24** passing model responses, with **2.44 s** median latency after an **11.28 s** warm-up. | Chrome 158 on one Mac, 26 November 2026. This tested the Firebase AI Logic on-device route on that machine. It did not test cloud latency or learning outcomes. |

The three [example PGN files](./examples/) use fictional player names for import and coaching exercises. Review includes the historical 1858 Opera Game, and the [historical Twin packs](./packages/chess-core/src/opponent-twin.ts) include games played by Paul Morphy and José Raúl Capablanca. The opening-rehearsal and middlegame studies used separate Lichess data. Their public reports contain aggregate results.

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

You can also open the standalone R9 demo directly. Download the repository ZIP, extract it, then open [apps/r9/index.html](./apps/r9/index.html). Its board, engine and endgame tables work without installation. Use the main web demo for the Colab-based middlegame Twin.

For the native Android companion, follow the [Android build and emulator instructions](./apps/android/README.md).

### Firebase and Gemini

The public hosted app reads its Firebase client configuration from the same-origin Firebase Hosting endpoint. Firebase browser configuration identifies a project. It is delivered to the browser at runtime and does not contain an administrative credential. App Check is enabled for the hosted app. Cloud coaching and sync require the deployed Firebase project to allow the relevant services. A test may instead choose on-device Gemini Nano or the deterministic offline coach.

For your own deployment, configure Firebase and App Check using the [development guide](./docs/DEVELOPMENT.md). Never add a service-account key, Gemini Developer API key, Firebase App Check debug token, or private credential to the repository or the built app. [Firebase web API key guidance](https://firebase.google.com/docs/projects/api-keys) · [Firebase App Check](https://firebase.google.com/docs/app-check)

## Privacy and security

On the hosted demo, Firebase restores an existing session or automatically signs a new visitor in anonymously. Google sign-in is optional. When Firebase authentication is unavailable, the app uses local storage.

- **What syncs.** Firestore stores saved game records (including the PGN), opponent profiles with a shortened opening book, training exercises, AI call counts and cached answers under `users/{uid}`. The full opening book stays in this browser. The published rules restrict these records to the matching user ID. [Firestore rules](./firestore.rules)
- **On-device only** controls AI inference. Firestore sync operates independently.
- The hosted app requests public Chess.com games from Chess.com. For Lichess, the selected username and public game records pass through the [Grounded Chess import service](./services/lichess-import/README.md) on Vercel. The function adds the application’s name to the request and returns the records to the browser. Pasted PGNs are parsed in the browser.
- Cloud scouting sends the selected display name, game count, rating or strength level, style figures, and up to four opening summaries. The request uses those structured facts, not the imported PGNs.
- Shared preset answers use a separate, publicly readable collection. The published rules reserve writes for a configured seeding account.
- The release contains no real `.env` file, Firebase project alias, App Check debug token, bulk Lichess study archive, or service credential. `.env.example` documents local configuration.
- The public Firebase web API key and reCAPTCHA site key are browser identifiers, not administrator credentials. Firebase documents that web API keys can be included in client apps. Apply API restrictions and App Check to the Firebase project. Never publish a Gemini Developer API key or service account credential.

## Licenses

Grounded Chess, the original R9 code, the LEM network weights, and the R9 proof-table generator are licensed under Apache-2.0. The opening-rehearsal study used the CC0 Lichess Open Database. Third-party components retain their own licenses. The R9 search includes MIT-licensed Hobbes 3.0 code. The bundled Stockfish 19 Lite WebAssembly is licensed under GPLv3. Its corresponding source information and license are in [STOCKFISH_LICENSE.txt](./STOCKFISH_LICENSE.txt). Component notices are collected in [NOTICE](./NOTICE), and the full Apache license is in [LICENSE](./LICENSE).

<p align="center"><a href="https://grounded-chess-hybrid.web.app/">Play Grounded Chess</a> · <a href="./docs/ARCHITECTURE.md">Architecture</a> · <a href="#privacy-and-security">Privacy and security</a> · <a href="#licenses">Licenses</a></p>
