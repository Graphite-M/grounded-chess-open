# Does a wider R9 move list make the Twin more personal?

Expanding R9’s shortlist from at most four moves to eight raised coverage of the human move from **53.08% to 62.05%** on 12,000 unseen middlegames. With the wider list, Twin v2 predicted **45.75%** with the correct profile and **45.76%** with the rating-matched partner. The released list with the correct profile scored **44.38%**. Both player profiles benefited from the wider list. Matching the profile to the player yielded one fewer correct prediction in 12,000 games, so the demo keeps the released four-move limit.

| R9 list | Mean options | Boards with a choice | Human move on list | Own profile | Matched peer | Generic network |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Released · 4 moves, 25 cp | 1.89 | 55.00% | 53.08% | 44.38% | 44.43% | 42.96% |
| 8 moves, 25 cp | 2.16 | 56.31% | 54.58% | 44.55% | 44.66% | 43.02% |
| 8 moves, 50 cp | 3.11 | 66.96% | 62.05% | 45.75% | 45.76% | 43.32% |

Out of 1,076 positions where expansion first admitted the actual move, the correct profile selected it in **452 (42.01%)**. It also switched away from 287 previously correct predictions. The net change was **+165**. These figures distinguish finding a human move from choosing it. The table's percentages use every sampled game, including misses outside the list.

## Does matching the player help?

| Exact-move comparison | Net matches | Percentage-point difference | 97.5% paired interval |
| --- | ---: | ---: | ---: |
| Wide own vs released own | +165 | +1.375 | +0.867 to +1.883 |
| Wide own vs wide matched peer | -1 | -0.008 | -0.408 to +0.383 |

The own and matched profiles chose different moves on 760 boards (6.33%) with the released list and 1,092 (9.10%) with the wide list. Under the wide list, only the correct profile matched on 236 boards, only the peer matched on 237, and both missed on 619 of the disagreements. The change in the own-minus-peer gap was +0.050 points (descriptive 95% paired interval -0.208 to +0.317). R9's first choice alone matched 4,678 moves (38.98%).

The separate, frozen Colab adapter scored **44.54% own / 44.58% peer** on the released candidates and **46.32% own / 46.27% peer** on the wide candidates. Its wider own-minus-peer difference was +0.042 points (descriptive 95% interval -0.267 to +0.350). This secondary comparison was specified before testing. [Earlier Colab study](./TWIN-COLAB.md)

The change at 25 cp isolates the larger search and higher move limit together. The further change from 25 to 50 cp isolates the effect of allowing a larger difference in the R9 score, with the same eight-move limit.

## Independent move quality

Stockfish 19 evaluated both proposed moves on all **1,679 changed correct-profile decisions**. On average the wider choice cost **+4.35 cp per sampled game** (95% paired interval +3.80 to +4.89). Unchanged decisions count as zero cost. Within changed decisions the average cost was +31.07 cp. 242 changed choices lost at least 100 cp versus the released choice and 67 gained at least 100 cp. Stockfish newly detected forced mate against the mover in 2 changed decisions and ceased to detect a forced mate against the mover in 1.

On the prespecified sample of 1,000 boards, Stockfish compared every newly admitted move with R9’s original root choice. Of **1,217** added moves, **274 (22.51%)** scored at least 100 cp below that reference. Mean cost was +61.49 cp per added move. In three cases Stockfish detected a forced mate against the mover after the added move that it had not detected after R9’s original choice. Stockfish used 30,000 nodes per child, one thread, 16 MiB of hash and a fresh search for each move. Scores use the mover's perspective, with centipawn values clipped and forced mates mapped to ±1,000. These scores measure move quality at the stated search budget.

## Sample and decision rule

The sample covers rated Lichess blitz and rapid. Each profile used games from November 1–15, and its test moves came from November 16–30. The November 2016 archive contributed 8,021,509 game headers. After excluding 2,383 previously eligible accounts, the study retained **250 new players** in 125 pairs. The median rating gap was 3 points and the maximum was 44. Each profile used 30 earlier games. Each player supplied 48 distinct later games, one off-book position per game. Targets were excluded from that player's fitting games and the sampled boards from four previous study months. Independent replay verified 12,000 positions and their legal target moves. The replay found 0 duplicate test boards and 0 matches against the sampled fitting boards of any November player. All reported shortlisted moves were also checked for legality.

The wider list preserved the released list, tested more finalists and kept at most eight moves within the registered R9 score tolerance for additions. R9's root and all three lists were shared across selectors on each position. The two primary accuracy intervals use 20,000 whole-pair bootstrap draws. Promotion required positive lower bounds for both accuracy contrasts and an upper bound below five centipawns per game for additional Stockfish cost.

| Release criterion | Result |
| --- | --- |
| Higher correct-profile accuracy than the released list | Passed |
| Higher accuracy than the rating-matched peer on the same wide list | Missed |
| The Stockfish quality cost below the registered limit | Passed |

The demo keeps the released four-move limit. [Frozen protocol](https://github.com/Graphite-M/grounded-chess/blob/e2f58c2d560b36205021f03f07b60d79c4d5d532/docs/TWIN-WIDTH-PROTOCOL.md) · [Anonymous paired counts](./data/twin-width-201611.csv)

## Reproduction

Use Python 3 to reproduce the published table totals, intervals and release decision directly from the public numerical CSV.

```sh
python3 scripts/policy/width/report.py docs/data/twin-width-201611.csv
```

For a full rerun, install the locked Node dependencies, Node 26, Python with `chess==1.11.2`, zstd and Stockfish 19. Follow the [October cohort recipe](./TWIN-COLAB.md#reproduce-the-comparisons) for the four previous months, and prepare a July-inclusive account exclusion roster. Use a private directory for intermediate records. The public sampler enforces the account partitions. The original run also supplied the private training and pilot rosters via `--training-roster` and `--old-rosters` for an additional overlap check.

```sh
python3 scripts/policy/replication-cohort.py /data/october.pgn.zst /private/prior \
  --style-study colab-confirmation --exclude-accounts /private/july-roster/private-excluded.json --roster-only
python3 scripts/policy/replication-cohort.py /data/november.pgn.zst /private/november \
  --style-study width-confirmation --exclude-accounts /private/prior/private-excluded.json \
  --exclude-boards-from /private/january/cohort.json /private/april/cohort.json \
  /private/july/cohort.json /private/october/cohort.json
node scripts/policy/style-study.mjs fit /private/november/cohort.json /private/november
node scripts/policy/width/evaluate.mjs /private/november
python3 scripts/policy/width/quality.py /private/november --engine /path/to/stockfish
python3 scripts/policy/width/report.py /private/pairs.csv --export-from /private/november
```

The initial R9 root search runs for 100 ms. Its chosen root can vary between machines and runs. Recalculation from the published counts is deterministic. [Lichess game archives](https://database.lichess.org/)
