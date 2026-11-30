# Features

## Play

**Play Agent** lets you choose a practice agent, a built-in historical opponent, or a twin built from imported games. The Twin uses the chosen player’s opening book. R9 searches outside the book. In eligible middlegames a model fitted locally to the imported player can rank R9’s closely scored candidates. It learns how the player chooses between legal alternatives in up to 384 earlier decisions. [Matched-player test](./TWIN-STYLE-V2.md) In supported endgames a fitted profile can change the move while preserving its exact result and mate distance. The level controls choose a practice difficulty. A player’s imported rating describes their games.

**Scout Opponent** summarizes openings and playing tendencies from the selected opponent's imported games or preset profile. Its answer shows whether it came from an on-device model, a cloud model, a saved answer, or the offline coach.

**Live Coach** explains a move using the pieces and squares on the board. Stockfish assesses the move and checks the line. Gemini returns a teaching focus and approach. The app checks both selections and builds the text from the position facts. You can take back a weak move and try the alternative.

**Free Board** provides an analysis board with candidate moves, an expected sequence, and a comparison between moves.

## Review and training

Import or paste a game to review engine grades, key moments, and a study plan. Add selected mistakes to Training for repeated practice. Starter positions and personal drills include hints and spaced repetition.

Accuracy and other measured values appear only when the app has data for them. Missing measurements are left blank instead of being presented as zero.

## Hybrid AI

The drawer provides inference mode controls, on-device model status, answer source, telemetry, route details, Remote Config values, App Check status, and account sync controls. Simulate offline prevents cloud AI requests; the offline coach can still explain checked chess facts.

## Installable web app

The web app precaches its shell, R9 assets and Stockfish assets as an installable PWA. Once loaded, it can open and analyze positions without a network connection. Firebase services and cloud inference still require network access.

## Help tips

Move grades, engine scores, opening-book counts, strength labels, and answer-source badges have accessible explanations on hover, tap, or keyboard focus.

## Live Coach verification

The [November 30 incognito test](./data/jury-smoke-2026-11-30.md) follows a player in an anonymous Firebase session from a Lichess import through an opening-book reply, a local R9 move and a cloud Gemini lesson. It also records the two preset endgame moves and the return to the imported game.

On November 28, 2026, we opened the [public demo](https://grounded-chess-hybrid.web.app/) in a fresh Chrome Stable 158 incognito window, without Google sign-in. We cloned Black from two short test games using PGN import, chose **Cloud**, and requested each explanation with **Explain my move**. The route log recorded four fresh calls to `gemini-3.5-flash-lite`. All four passed the app's fact-selection check.

| Position and move | Stockfish grade | What the lesson showed |
| --- | --- | --- |
| `1.e4 g6 2.a3` | Minor slip | Stockfish preferred `2.d4`. The pawn would occupy d4 and control e5. |
| `1.e4 g6 2.a3 c5 3.Nf3` | Best | The knight develops from g1 to f3. It contests d4 with the black pawn on c5 and controls e5. |
| Same game after `3...Bg7 4.Bc4 d6 5.O-O` | Good | The king leaves the center for g1 and the rook moves from h1 to f1. |
| `1.f3 e5 2.g4` | Big mistake | Black has `2...Qh4#`. The queen checks along the diagonal to e1. White cannot block it, capture the queen or escape with the king. |

![The public demo in Chrome incognito showing the 3.Nf3 lesson beside the board](./media/live-coach-nf3.webp)

The [position tests](../packages/hybrid-ai/tests/beginner-lessons.test.ts) also cover tactical losses, a pinned knight and castling with a blocked route. The [move-consequence tests](../packages/chess-core/tests/facts.test.ts) cover legal recaptures and pinned defenders.

## Gemini Nano offline

On November 28, 2026, the public demo displayed four fresh lessons using Gemini Nano’s focus and approach selections. We used two Chrome profiles without Google sign-in on the same Mac with the model already installed. Both route logs started empty. We enabled **On-device only** and **Simulate offline**, then disconnected the test page from the network before each explanation. All four lessons passed the app’s check on the selected teaching options.

| Browser | After `3.Nf3` | After `2.g4` | On-device / cloud calls | Route log |
| --- | ---: | ---: | ---: | --- |
| Chrome Stable 158.0.8127.37 | 2,257 ms | 1,949 ms | 2 / 0 | [Stable log](./data/nano-coach-stable.txt) |
| Chrome Dev 160.0.8171.0 | 2,335 ms | 2,001 ms | 2 / 0 | [Dev log](./data/nano-coach-dev.txt) |

After `3.Nf3`, both lessons showed how the knight leaves g1, contests d4 with Black’s c5-pawn and controls e5. Stockfish graded the move **Good** in Stable and **Best** in Dev. After `2.g4`, both lessons showed why `2...Qh4#` ends the game. The queen checks along the diagonal to e1, and White cannot block, capture the queen or escape.

![The coach in Chrome Stable explaining 3.Nf3, with the on-device Gemini Nano label beside the board](./media/nano-coach-nf3.webp)

### Replay the two lessons

1. Open the [public demo](https://grounded-chess-hybrid.web.app/). Under **Change / Clone → Clone Player → Paste PGN**, paste the [two example games](../examples/live-coach-positions.pgn). Select **Coach Black**, then **Clone Player → Play**.
2. In **Hybrid AI**, check that Gemini Nano is available. If Chrome offers a model download, choose **Warm Up Gemini Nano** while online and wait for **available**. Turn on **On-device only** and **Simulate offline**. Switch off **Live Coach** to request each lesson manually.
3. Play White’s moves in `1.e4 g6 2.a3 c5 3.Nf3 Bg7`. Choose **Explain my move**. Then choose **New Game**, play `1.f3 e5 2.g4 Qh4#`, and request the second lesson.
4. Open **Hybrid AI → Route log**. Each new `in_game_feedback` entry should say **Gemini Nano (on device)**. The on-device count should rise by two and the cloud count should stay where it started.
