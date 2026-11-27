# How closely does the Twin play like the imported player?

For the current demo’s additional move preferences and the new matched-player comparison, see [the revised Twin study](./TWIN-STYLE-V2.md).

The [independent replication](./TWIN-INDEPENDENT-REPLICATION.md) tests the two personalization comparisons in 12,192 later games from 254 new players. The correctly fitted profile beat the general model by 1.56 points. Its 0.08-point lead over a rating-matched partner was inconclusive.

## Initial 40-player pilot

Across 1,161 off-book positions from 40 held-out players, the personalized Twin matched the recorded move **499 times (42.98%)**. R9's first choice matched **450 times (38.76%)**. The gain was **4.22 percentage points**, with a 95% player-bootstrap interval of **+2.20 to +6.20**.

| Move selector | Exact matches | Accuracy |
| --- | ---: | ---: |
| R9's best move from its 100 ms search | 450 | 38.76% |
| R9 candidates ranked by the frozen general network | 487 | 41.95% |
| Same candidates with a different, similarly rated player's profile | 494 | 42.55% |
| Same candidates with the correct player's profile | **499** | **42.98%** |

Fitting the correct player added **1.03 points** over the general network (95% interval **−0.17 to +2.16**) and **0.43 points** over the other person's profile (**−0.26 to +1.21**). Both intervals include zero. The test supports a gain over R9 alone. This pilot left the individual contribution uncertain and motivated the independent replication above. Accuracy here means predicting the actual human move. Engine strength or Elo would require a different test.

## Try it on the board

Open **Change / Clone → Clone Player → Paste PGN → Use example game**. Choose **Blair Example**, clone the player and press **Play**. As White, follow **1.e4 e5 2.Nf3 Nc6 3.Bb5 a6 4.Bxc6 bxc6**, then play **5.d3**. Blair's imported game continued with **5.Nxe5**. The label **R9 · Player style** shows when the model ranked multiple moves. Open the label for the number of candidates checked. Results can vary with the time-limited R9 search. [Public demo](https://grounded-chess-hybrid.web.app/)

In the public demo check, Blair’s game supplied 22 examples for the network vector and 21 decisions with multiple legal moves for the revised preferences. After **5.d3**, R9 supplied four candidates and the model chose **5…d6**.

<img src="./media/twin-middlegame.webp" alt="Blair played d6. The expanded Player style label shows four R9 candidates and 21 earlier decisions." width="440" />

## What runs on the device

- A matching move in the imported opening book takes priority. For a new clone the app takes up to 24 eligible positions from the player's selected games across both colors. It fits a new 64-number player vector by minimizing the error in predicting their actual moves for two passes. The shared network weights stay frozen. Current imports also fit a separate preference adjustment on up to 384 earlier choices. Reimport a v1 Twin to add this adjustment.
- From move five, with more than eight pieces on the board, R9 runs its normal 100 ms search. It then screens legal alternatives at completed depth three and rechecks the finalists at completed depth five. An alternative must score within 25 centipawns of the strongest rechecked candidate. At most three alternatives can join the initial R9 move. The model chooses its highest-scoring move from that list. These are shallow engine estimates. Additional verification and inference take time beyond the initial search.
- If there is a single candidate or a forced mate at the root, R9 keeps its own choice. Supported three-piece endings use the existing exact endgame tables. When weights are temporarily unavailable R9 can still play. Twins saved before this feature can acquire a profile by importing their games again.
- The browser downloads the shared move model on first use (7.4 MiB). It fits the profile locally. The public weights contain a generic starting vector. The original table of training players, their personal vectors and game records is excluded from the export.

The browser runs the six-block move-prediction transformer trained in Colab. R9 uses its own position evaluator to search the board. On a reference position, the maximum difference from PyTorch across 40 checked output scores was below 0.000009. After two matching optimizer steps, the maximum difference across the 64 fitted values was below 0.000023. The browser export SHA-256 is `90ae537d0472ac602908f7371958681749e0f6b0e89901a1976699d56678ea74`. [Weight exporter](../scripts/policy/export.py) · [Model implementation](../apps/web/src/policy/model.mjs)

## How the test was run

The 40 players form an existing research holdout excluded from shared-network training. For each player, the original chronological split put the first 80% of games before the test boundary. We fitted the browser profile on up to 24 examples sampled from the **last 30 games before that boundary**. Test moves came from the later 20%. This is a new evaluation of the R9 selection rule on an existing held-out cohort.

For each player we selected up to 32 later games, with one position per selected game. We excluded all fit-game IDs from testing, positions seen in that player's fit games, and positions with eight or fewer pieces. Positions came from plies 25–60. A game-ID hash selected the position without consulting the human move or the predictions. All four methods saw the same R9 candidates, board, recent moves and rating context. We used untimed context and a position snapshot because the evaluation records omit the full repetition and half-move history. The public game passes the played moves to R9.

There were multiple candidates in **632 of 1,161** positions. The personalized selector changed R9's first choice **304** times. In **612** positions the candidate list contained the human move. Every accuracy above includes positions with a single candidate. Intervals use 10,000 paired bootstrap samples of whole players, with seed 34571.

The [split](../scripts/policy/heldout-split.py), [four-way evaluator](../scripts/policy/heldout.mjs), and [interval calculation](../scripts/policy/report.py) are public. To repeat with compatible local research records, run the split, then the two evaluator stages, then aggregate. The time-limited root search can produce slightly different candidate lists on different machines.

```sh
mkdir -p /tmp/twin-eval
python3 scripts/policy/heldout-split.py /path/to/test-records.bin /tmp/twin-eval/players.json
node scripts/policy/heldout.mjs fit /tmp/twin-eval/players.json /tmp/twin-eval
node scripts/policy/heldout.mjs score /tmp/twin-eval/players.json /tmp/twin-eval
python3 scripts/policy/report.py /tmp/twin-eval 40
```
