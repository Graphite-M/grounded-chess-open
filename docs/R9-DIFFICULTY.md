# R9 difficulty settings

All four settings use the same R9 engine and 100 ms request budget. In a normal position, the app gathers distinct first moves from R9’s completed search lines and orders them by the latest completed depth where each move appeared. Beginner, Casual, and Club select the 0, 1/3, and 2/3 quantiles; Strong keeps R9’s final move. Exact endgame proofs bypass this selector.

We measured the browser worker used by the app, with R9 in General mode and no learned player-specific weights. The worker deducts position and profile setup time from the request. Stockfish depth 12 scored R9’s selected moves and its own best move; it never selected R9’s move. Regret is the centipawn difference from the Stockfish comparator, so lower is closer.

## Measurement sets

The primary set has 36 synthetic positions from 12 held-out opening families, three per family, all Black to move. The balanced secondary set has 16 positions from eight additional families, two per family, with eight positions per side to move. No personal game data was used.

| Setting | Primary mean regret | Balanced secondary mean regret |
| --- | ---: | ---: |
| Beginner | 43.9 cp | 47.2 cp |
| Casual | 25.0 cp | 32.1 cp |
| Club | 15.6 cp | 12.9 cp |
| Strong | 8.8 cp | 8.1 cp |

Paired differences are weaker minus stronger setting; positive means higher regret. Intervals are 95% bootstrap intervals over whole opening families (50,000 resamples).

| Pair | Primary | Balanced secondary |
| --- | ---: | ---: |
| Beginner − Casual | 18.9 cp [−4.6, 56.1] | 15.1 cp [1.3, 32.8] |
| Casual − Club | 9.4 cp [−0.1, 21.4] | 19.2 cp [4.2, 41.8] |
| Club − Strong | 6.8 cp [0.8, 13.7] | 4.8 cp [0.7, 9.6] |

Mean regret decreased at each setting in both sets, but some paired intervals include zero. Sparse candidate sets can make settings coincide; one primary position had only one legal move. These small synthetic sets do not establish four distinct player strengths, Elo ratings, human game results, or the same ordering with learned player weights.

## Timing

The worker time starts after engine load; full API wall time includes startup. Observed wall time can exceed the 100 ms budget slightly, so this is not a hard real-time guarantee.

| Set | Full API median / p95 / max; >100 ms | Worker median / p95 / max; >100 ms |
| --- | --- | --- |
| Primary (36) | 99.6 / 100.8 / 112.7 ms; 7 | 99.4 / 100.5 / 101.5 ms; 5 |
| Balanced secondary (16) | 100.3 / 101.6 / 102.8 ms; 11 | 100.1 / 101.3 / 102.6 ms; 11 |

The primary maximum includes the first call’s engine startup.

## Full-game strength reference

An earlier R9 research build played full-strength native Stockfish 19 from 160 opening positions with colors reversed, 320 games in total. Both engines received 100 ms per move, one thread and 16 MiB of hash on an Apple M4. R9 scored **11 wins, 107 draws and 202 losses**, or **64.5/320 points (20.16%)**. The estimated match-specific gap was **239 Elo** behind Stockfish (95% interval **213–267**).

That test used R9 WASM `cb4fa24ca05ae4949dbc5df5fab88f56f965057e5cc6f1bdd5db3e84397f4989`. It used the same position-evaluation weights as the public demo, SHA-256 `c3449dd4ecd4f546fa0c5557835169fccd6d31b8b14509366ba08c19f8523e08`. The shipped WASM also integrates exact endings and has a different build hash. The match supplies historical strength context for the underlying engine. The deployed Twin's absolute rating and the effect of personalizing moves on full-game results remain unmeasured. [Released build and checksums](../engines/r9/README.md)
