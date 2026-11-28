# Does Twin recognize a player of the same rating?

On **24,288 previously unseen games**, the trained Twin predicted **45.13%** of human moves with the correct player's history and **44.99%** with a similarly rated partner's history. That amounts to **34 extra hits**, five in December and 29 in February. The 97.5% interval ranges from **−0.08 to +0.36** extra correct moves per 100 decisions. Released Twin v2 scored **45.09%** with the correct history. The public demo keeps v2. Our advance target for an 8/10 personalization score was at least one extra correct move per 100 over the partner and a confirmed improvement over v2.

| Test month | Games | Correct profile | Matched profile | Released v2, correct | Generic network | R9 first choice |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 2016-12 | 12,192 | 44.58% | 44.54% | 44.51% | 43.51% | 39.72% |
| 2017-02 | 12,096 | 45.69% | 45.45% | 45.68% | 44.18% | 40.96% |
| **Pooled** | 24,288 | 45.13% | 44.99% | 45.09% | 43.84% | 40.34% |

![Difference in correct predictions per 100 positions between the player’s own and matched profiles, with paired uncertainty intervals and the one-point practical target.](./media/twin-contrast-confirmation.png)

### Where the predictions differed

The correct and matched profiles chose different moves on **1,401 of 24,288 boards (5.77%)**. Only the correct profile predicted the recorded move on **305** decisions and only the matched profile on **271**. Their net difference was **+34** hits. The human move appeared in the R9 shortlist on 53.51% of boards. More than one move was available on 53.83% of boards. Each missing human move counted as a miss for all arms. R9 offered only one candidate on 11,214 boards (46.17%). On the 13,074 boards with at least two candidates, changing the player changed the first choice on 10.72%. The generic network, the board and R9's shortlist are common to both profiles.

| Registered comparison | Difference (interval) | Unit |
| --- | ---: | --- |
| Correct minus matched profile | +0.140 (-0.082 to +0.362) | Percentage points, two-sided 97.5% |
| Correct minus released v2 | +0.041 (-0.169 to +0.255) | Percentage points, two-sided 97.5% |
| Average additional Stockfish loss vs v2 | -0.186 (-0.474 to +0.098) | Centipawns per board, two-sided 95% |

On the later part of the sample, plies 41–60, the correct profile predicted 4,676/10,397 (44.97%), the matched profile 44.79% and released v2 44.87%. This is a descriptive subgroup. All positions at plies 25–60 count in the primary comparison.

### When does R9 leave room for style?

Both profiles saw exactly the same R9 moves on a given board. With only one candidate they had to choose it. When several were available, they could still agree because the shared model ranked one move clearly above the others. The third column measures how often the list included the move the human actually played. The last two columns measure how often swapping player histories changed the chosen move.

| R9 candidates | Positions | Human move available | Released v2 changed its choice | Trained candidate changed its choice |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 11,214 | 56.75% | 0.00% | 0.00% |
| 2 | 7,407 | 50.11% | 8.68% | 8.40% |
| 3 | 3,201 | 52.20% | 12.56% | 12.50% |
| 4 | 2,466 | 50.69% | 15.33% | 15.37% |

This descriptive breakdown uses the registered four-move search. The separate [wider-list study](./TWIN-WIDTH.md) compares search widths on identical positions. [Anonymous counts by list size](./data/twin-contrast-shortlist.json) · [Calculation](../scripts/policy/contrast/shortlist.py)

### Can several games reveal the player?

In December the accumulated move probabilities favored the correct assignment of the two player histories in **64/127 pairs**. In February this was **70/126**. There were 0 tied pairs. Across both months this was 134/253 (53.0%, descriptive 95% Wilson interval 46.8% to 59.0%). A random assignment has a 50% chance. One pair contributes 96 boards. Positions with a single candidate or a missing human move contribute zero to either assignment. This secondary measure tests whether preferences accumulate across games, even if the best-ranked move on one board is the same. Differences in opening habits, time control and the types of middlegame reached can all contribute to this signal. [Independent verification totals](./data/twin-contrast-verification.json)

### Training and independence

Google Colab ran both training jobs on **Tesla T4**, using PyTorch 2.14.1+cu130. On each training board the model saw the same legal choices with two different player histories. Its loss rewarded accurate moves and a higher probability of the true move with the correct player. Both approaches used the pretrained human-move network. One fitted patterns such as captures, checks and past choices in similar positions. The other also learned how to compare internal move representations with the player's earlier deviations from the generic network.

Five development months supplied 46,464 training decisions from 484 pairs plus 4,800 validation decisions from 50 separate pairs. The validation rule selected the **board-and-move scorer plus the learned player–move interaction**. The candidate and both training logs were [published before confirmation scoring](https://github.com/Graphite-M/grounded-chess/tree/77ccb87919160ee182155988d1bfc5a592d9c604/scripts/policy/contrast). [Evaluation protocol](./TWIN-CONTRAST-PROTOCOL.md) · [Model selection](../scripts/policy/contrast/selection.json) · [Training runs](../scripts/policy/contrast/training.json) · [Interaction training](../scripts/policy/contrast/head-training.json)

December 2016 contributed 254 players and February 2017 another 252. Each player supplied their last 30 eligible games from the first half of the month for their profile, followed by one off-book decision from each of 48 different games in the second half. The analysis used 15,180 earlier games and 24,288 separate test games. Pairs were matched by earlier rating. The median rating gap was 3 points in December and 3 in February, with maxima of 37 and 20 points. Each test board had more than eight pieces. Training accounts and earlier evaluation rosters were excluded. February also excluded December's eligible players. The overlap audit covers sampled boards from earlier experiments and the original training-player roster. It does not rule out a transposition played by a different account somewhere in the original network-training archive.

The exported model was also checked directly against PyTorch on the Colab GPU. All 64 profile predictions on 32 development boards agreed with the browser's ranking code. The largest score difference was 0.000085. A separate NumPy implementation reproduced every correct-profile and matched-profile choice. All 24,288 recorded positions and targets replayed legally in python-chess. No test board repeated within its month, matched either month's permitted earlier research boards, or matched a sampled profile position in the same month. The reports use only anonymous aggregate counts. Source games are available in the [Lichess rated archive](https://database.lichess.org/).

### Chess quality and interpretation

Native Stockfish 19 evaluated both moves on every one of the **1,339** boards where the new correct-profile choice differed from v2, at 30,000 nodes per child. It rated the new choice worse by at least one pawn on 103 boards and better by at least one pawn on 135. New forced-mate losses appeared on 2 boards and disappeared on 3. The quality figure above assigns zero difference on unchanged boards and averages across all test games.

These figures measure agreement with one recorded human move. Several strong moves can fit the same player's style. The experiment covers active Lichess blitz and rapid players with a 30-game profile, on R9's four-move shortlist and 100 ms search budget. It does not measure the strength of a full-game opponent or whether people recognize a Twin in a blind test. The 8/10 benchmark was specified by this project before scoring. No external jury provided a numerical rating.

### Local move patterns and a wider list

A separate Colab run fitted a candidate that compares a player's earlier choices with opportunities in similar pawn, piece and king configurations. It trained on April, July and October development pairs. Two other development samples checked whether this idea warranted a new blind study. January used the narrow R9 list and November used the wider list from the [earlier width study](./TWIN-WIDTH.md). These months were part of earlier research. They contribute no games to the two confirmation results above.

| Development sample | Games | Correct profile | Matched profile | Released narrow v2 | Correct minus matched (percentage points) |
| --- | ---: | ---: | ---: | ---: | ---: |
| January, narrow R9 | 3,072 | 46.52% | 46.16% | 46.35% | +0.358 |
| November, wider R9 | 12,000 | 45.87% | 45.76% | 44.38% | +0.108 |

This variant missed the development threshold for another independent test. It was kept out of both confirmation months and the public demo. [Development metrics](../scripts/policy/contrast/pattern/development.json) · [Feature extractor and Colab training](../scripts/policy/contrast/pattern/)

### Does importing 100 games help?

For 68 November development pairs, both players had 100 earlier games in the five available development archives. The comparison kept the trained local-pattern scorer, its base network scores and the wide R9 move lists fixed. Both history lengths were tested on the same 6,527 later games. We excluded one position that appeared in an extended history. The median 100-game profile supplied 1,536 sampled decisions.

| Earlier games | Correct profile | Matched profile | Difference per 100 decisions |
| ---: | ---: | ---: | ---: |
| 30 | 45.76% | 45.60% | +0.169 |
| 100 | 45.60% | 45.72% | -0.123 |

The released four-move Twin with the correct profile scored 44.28% on these same boards. The longer import missed the registered threshold for a new blind test. The descriptive 95% paired interval for the correct-minus-matched difference with 100 games was -0.598 to +0.322 points. [Anonymous development pair counts](./data/twin-contrast-history-201611.csv) · [Recalculate the longer-history comparison](../scripts/policy/contrast/pattern/long-report.py)

The development sample favors frequent players and covers the available archive months. [Development counts](./data/twin-contrast-long-history.json) · [Earlier-game sampler](../scripts/policy/contrast/pattern/long-sample.py) · [Paired evaluation](../scripts/policy/contrast/pattern/long-history.mjs)

### Checks across implementations

A second implementation on the Colab GPU received the test boards and all legal moves. It received historical moves for fitting and no test move labels. The GPU calculated a style correction for every legal move. Combining those values with the base scorer reproduced **24,288/24,288** correct-profile first choices and **24,288/24,288** matched-profile first choices from the JavaScript implementation. This gave **10,962** and **10,928** exact human-move matches respectively. Google Chrome 158 also ran the complete two-stage scoring calculation on 32 development boards, including historical profile fitting. Its WebAssembly backend matched Colab on **64/64** rankings. The largest Chrome-to-Colab difference in a move score was 0.000085. [Cross-check results](./data/twin-contrast-cross-check.json) · [Unlabelled GPU export, scoring and comparison](../scripts/policy/contrast/gpu_check.py)

### What the jury can try

On the public demo, both Lichess and Chess.com imports produced a playable 30-game profile with 384 fitted move-preference examples. A separate pasted fictional PGN produced four recorded opening replies. After **5.d3**, the model preferred **5…d6** from four R9 choices. The saved clone survived reloading the page. A fresh Chrome session also completed the R9 profile comparison and manual defense, returned to the original game and matched its previous move list at widths of 1440, 390 and 320 pixels. Mobile Coach navigation and a keyboard move were checked on the narrow layouts. These are browser checks of the live application. [Open the public demo](https://grounded-chess-hybrid.web.app/)

After the public app cached its files, Chrome disconnected from the network and reloaded it. Stockfish analyzed positions, the coach explained a move without a cloud-model request, and Review analyzed a pasted four-ply game. The saved game and a practice position from its mistakes both survived another offline reload. The browser test runs against the public URL in a fresh browser session. [Offline test](../apps/web/e2e/offline.spec.ts)

```sh
GROUNDED_E2E_URL=https://grounded-chess-hybrid.web.app pnpm --filter @grounded-chess/web exec playwright test offline.spec.ts
```

### Reproduce the comparison

1. Download the [anonymous counts for all 253 pairs](./data/twin-contrast-2017.csv). Run the command below from the repository root to obtain the exact totals, confidence intervals and deployment decision. The script samples complete rating pairs within each month 20,000 times with a fixed seed.
2. For a source-data rerun, use the two archive hashes and sampling rules in the [registered protocol](./TWIN-CONTRAST-PROTOCOL.md). The [cohort sampler](../scripts/policy/replication-cohort.py) accepts prior eligible-player rosters and earlier sampled boards for exclusion. Individual histories, roster files and cached positions were kept private. Fresh time-limited R9 searches may differ across hardware.
3. [Feature export](../scripts/policy/contrast/pack.mjs), [Colab training](../scripts/policy/contrast/train.py), [learned player–move interaction](../scripts/policy/contrast/head_train.py), [JavaScript inference](../scripts/policy/contrast/score.mjs), [independent NumPy check](../scripts/policy/contrast/verify.py) and [Stockfish audit](../scripts/policy/contrast/audit.py) document the separate stages.

```sh
python3 scripts/policy/contrast/report.py docs/data/twin-contrast-2017.csv
```

### Rerun training on Colab

Use a GPU runtime with PyTorch and the private development pairs produced by the two exporters. For each of `january`, `april`, `july`, `october` and `november`, place `pack.mjs` outputs under `/content/pairs/<month>/` and `head-input.mjs` outputs under `/content/pairs/raw/<month>/`. The first exporter uses the matching named mode for January and November and `legal` for the other three months. Run these commands from the repository root in a fresh runtime. Each training run records the GPU model, validation results and the checksum of its selected weights.

```sh
cp scripts/policy/contrast/train.py /content/pairs/pair_train.py
cp scripts/policy/colab/train.py /content/pairs/base_policy.py
cp scripts/policy/contrast/head_train.py /content/pairs/head_train.py
cp apps/web/public/policy/human-v1.{json,bin} /content/pairs/
python /content/pairs/pair_train.py /content/pairs /content/pairs/run
python /content/pairs/head_train.py /content/pairs /content/pairs/head-result
```
