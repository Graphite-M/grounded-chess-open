# How much does the revised Twin learn about the individual player?

A further [July experiment on position context](./TWIN-CONTEXT.md) compares the next candidate with this release on different players.

In **12,096 unseen off-book middlegames**, the revised Twin predicted the player’s actual move **45.11%** of the time. The same model with a rating-matched partner’s profile scored **45.00%**. The previous version with the correct player scored **45.08%**.

| Selector | Exact matches | Accuracy |
| --- | ---: | ---: |
| Revised Twin, correct player | 5,456 | 45.11% |
| Revised Twin, rating-matched partner | 5,443 | 45.00% |
| Previous Twin, correct player | 5,453 | 45.08% |
| Previous Twin, rating-matched partner | 5,442 | 44.99% |
| General Colab network | 5,260 | 43.49% |
| R9's first choice | 4,788 | 39.58% |

## Paired comparisons

| Revised own profile compared with | Net extra matches | Difference in percentage points | Simultaneous interval |
| --- | ---: | ---: | ---: |
| Revised partner profile | +13 | +0.11 | −0.21 to +0.42 |
| Previous own profile | +3 | +0.025 | −0.24 to +0.29 |

Intervals use 20,000 bootstrap resamples of whole rating-matched pairs. The two primary comparisons each use a 97.5% interval for a 95% family-wise target. [Public anonymous pair counts](./data/twin-style-201604.csv)

Both intervals include zero. This sample leaves the individual-player advantage and the gain over the previous own profile unresolved.

Within the 126 matched pairs, the correct revised profile scored higher in 45, tied in 42, and scored lower in 39. Each pair contributes 96 predictions across both players.

## When the two profiles chose different moves

On these same positions, swapping the two players’ profiles changed accuracy by +0.09 points with the previous Twin and +0.11 points with the revised Twin (own minus partner).

R9 admitted multiple candidates in **6,711** positions (55.48%). The human move appeared anywhere on the shortlist in **6,553** (54.17%). The shortlist sets a ceiling on the accuracy any selector can achieve in this experiment.

| Agreement between the two profiles | Previous Twin | Revised Twin |
| --- | ---: | ---: |
| All test positions | 96.29% | 93.99% |
| Positions with at least two candidates | 93.31% | 89.17% |

The revised profiles chose different moves in **727** positions. The correct profile alone matched the human move in **165**, the partner alone in **152**, and both missed in **410**.

## Why the earlier profiles agreed

In the January experiment R9 admitted only its first choice in **5,485 of 12,192 positions**. Both profiles had to play it. In the other **6,707** positions, the two profiles still chose the same move **6,257 times (93.29%)**. Together those two cases account for all **11,742 identical choices (96.31%)**. [January results and anonymous counts](./TWIN-INDEPENDENT-REPLICATION.md)

The previous Twin fitted 64 values on 24 decisions per player. Across January’s 127 pairs, the median cosine similarity between each pair’s shifts away from the generic vector was **0.852**. This measures the direction of adaptation in model space. Together with the move counts, it suggests much of the adjustment was shared between players. The network already assigned many positions a clear favorite.

The revised Twin keeps that network and learns an additional set of preferences. For example, it compares a knight move with the other legal options the player had in that position. A choice the network already expected contributes less evidence for a personal preference. The profile pools evidence about squares, pieces, direction, captures and recaptures across up to 384 earlier decisions. Regularization limits the effect of rare observations. It can adjust the order of up to four R9-approved moves. Forced replies and exact endgame choices still follow R9’s existing rules. Newly imported Twins use the revised fit. Existing Twins with a 64-value profile can be updated by reimporting their games.

### One position, two preferences

In the Italian Game after **1.e4 e5 2.Nf3 Nc6 3.Bc4 Bc5 4.c3 Nf6 5.d3**, R9 admitted **5…O-O**, **5…Bb6** and **5…h6** in the same search. Two January development profiles, 40 rating points apart, previously both castled. With the revised fit, one castled and the other played **5…h6**. Both saw exactly the same board, rating input and candidate list. This is a deliberately selected example of how a decision can change. The April measurements above use all eligible sampled positions.

## What was held out

We scanned **5,922,667** games from the April 2016 Lichess rated standard archive. After excluding all 641 January header-eligible accounts, 586 accounts met the initial game-count cut. Of the first 256 qualifying players, two rating pairs exceeded the 50-point maximum. The retained **252 players** formed **126 pairs**. Their earlier mean ratings ranged from 981 to 2,477. The within-pair gap had a median of **3 points** and a maximum of **48**.

Each player supplied 30 earlier games for fitting and 48 different later games for testing. In total this used **7,560 fitting games** and **12,096 test games**, with zero shared game IDs. All selected accounts passed the exclusions for network training, earlier development and the pilot. We independently replayed every test history and checked the recorded move was legal. Test boards were all distinct and none matched a January evaluation or selected January preference-fitting board. Across April, one test board also occurred in the selected fitting moves of an unrelated player. It was absent from both profiles used for that prediction. Each April profile considered 384 earlier positions. After omitting positions without competing legal moves, the preference fit used 371–384 decisions per player (median 381). The test included 6,097 White moves and 5,999 Black moves.

The unit of prediction is **one actual move per unseen game**, not a whole game outcome or a rating. The sample consists of active Lichess blitz and rapid accounts in one historical month. The evidence for Chess.com and PGN import concerns software behavior. Prediction accuracy on those populations would need a separate study.

## Public demo check

In a fresh Chrome session on the hosted demo, both the Lichess and Chess.com imports produced a new profile from 30 selected games and fitted 384 usable decisions. With the fictional Blair PGN, the opening book supplied the first four replies. After **5.d3**, outside the sample repertoire, the revised profile chose **5…d6** from four R9 candidates. The tooltip showed 21 earlier decisions and the saved clone survived a page reload. [Try it on the public board](https://grounded-chess-hybrid.web.app/)

## Reproduction

The published CSV contains only numerical totals for shuffled pairs. Recalculate the accuracy differences and paired intervals directly from the public checkout:

```sh
python3 scripts/policy/style-report.py docs/data/twin-style-201604.csv
```

For a full rerun, install the locked dependencies, Node 26, zstd and Python with `chess==1.11.2`. Download the January and April archives from the Lichess open database and verify their checksums in the protocol. Use a working directory outside the checkout because the intermediate fits and positions belong to individual players.

```sh
pnpm install --frozen-lockfile
python3 scripts/policy/replication-cohort.py /path/to/january.pgn.zst /tmp/twin-january --style-study development
python3 scripts/policy/replication-cohort.py /path/to/april.pgn.zst /tmp/twin-april --style-study confirmation --exclude-accounts /tmp/twin-january/private-excluded.json
node scripts/policy/style-study.mjs fit /tmp/twin-april/cohort.json /tmp/twin-april
node scripts/policy/style-study.mjs score /tmp/twin-april/cohort.json /tmp/twin-april
python3 scripts/policy/style-report.py /tmp/twin-april/pairs.csv --export-from /tmp/twin-april
```

The study used six shards, each assigned complete pairs, and one TensorFlow WASM thread per process. Candidate lists can vary on a rerun because R9’s first search is time-limited. Every method in this comparison received the same shortlist for a given position. [Frozen protocol and implementation](https://github.com/Graphite-M/grounded-chess/blob/6e37b59c40b340eb3dd24c351d83f8acab59e196/docs/TWIN-STYLE-V2-PROTOCOL.md) · [Lichess open database](https://database.lichess.org/)
