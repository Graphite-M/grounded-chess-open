# Anonymous play and cloud coaching on November 30, 2026

I opened the [public demo](https://grounded-chess-hybrid.web.app/) in a new Chrome Stable 158.0.8127.37 incognito window on macOS. The board loaded the production entry `/assets/index-BUMKP2e9.js`. Hybrid AI showed **Anonymous Session** (Firebase authentication without Google sign-in) and an empty route log. I chose **Cloud** and turned off **Live Coach** so I could request one explanation manually.

| Action | What appeared on the public board |
| --- | --- |
| Open **Change / Clone → Clone Player → Lichess**, fetch a public player’s games, choose **Create Twin → Play** | The app showed the imported player’s Twin, Lichess, 30 games. The account name is omitted here. |
| Play **1.e4** as White | The Twin played **1…c5**. The opening-book label said the player had chosen it in **3 of 12** imported games that reached this position. |
| Leave the repertoire with **2.a3** | The Twin played **2…g6**. The board reported that R9 had searched locally and selected **g6**. A separate Stockfish label evaluated the resulting position. |
| Choose **Explain my move** | Gemini selected the teaching options. The app displayed **Cloud · gemini-3.5-flash-lite** and rendered the lesson “a3 moves your pawn to a3, where it covers b4.” |
| Select **Compare R9 styles**, then **Profile B** | From the same position, preset A played **Qf6+** and preset B played **Qe4**. R9 reported mate in five from the start for both. Stockfish reported mate in four after each first move. |
| Select **Back to my game** | The board restored the imported Twin and the live game's move history. |

The comparison started from `8/8/2Q5/8/3K4/8/5k2/8 w - - 0 1`. The A/B controls use built-in endgame profiles. The Lichess game above used the newly imported Twin. A later import can return different games and replies.

## Hybrid AI route log

| Local time (Warsaw) | Request | Model and route | Duration | Lesson validation |
| --- | --- | --- | ---: | --- |
| 10:06:45 | `in_game_feedback` | `gemini-3.5-flash-lite (cloud)` | 1,255 ms | Moves checked |

At the end of this request the drawer showed **1 cloud call**, **0 on-device calls** and the option to sign in with Google.
