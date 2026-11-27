# Does remembering similar middlegames help the Twin?

The July follow-up covered **12,000 unseen games from 250 new players**. The contextual selector matched **45.425%** of actual moves with the correct profile and **45.55%** with its rating-matched partner. The contextual selector missed the prespecified release criterion. The public board keeps Twin v2, the preference model tested on April games. The candidate and its results are available for inspection.

| Selector | Exact matches | Accuracy |
| --- | ---: | ---: |
| Correct player, contextual selector | 5,451 | 45.425% |
| Rating-matched partner, contextual selector | 5,466 | 45.55% |
| Correct player, released Twin v2 | 5,461 | 45.51% |
| Rating-matched partner, released Twin v2 | 5,466 | 45.55% |
| Generic Colab network | 5,232 | 43.60% |
| R9 first choice | 4,848 | 40.40% |

The **deployed Twin v2** also received a fresh comparison here. Its own profile matched **5 fewer moves** than its rating-matched partner (−0.042 points, descriptive 95% paired interval -0.33 to +0.25). The correct v2 profile beat the generic network by **229 matches** (+1.91 points). This is consistent with **better prediction of human moves in general** and leaves the advantage from matching the individual player unresolved.

## Paired differences

| Contextual selector with correct player compared with | Net matches | Percentage points | Simultaneous interval |
| --- | ---: | ---: | ---: |
| Contextual selector with matched partner | −15 | −0.125 | −0.475 to +0.225 |
| Released Twin v2 with correct player | −10 | −0.083 | −0.158 to −0.017 |

The intervals come from 20,000 bootstrap resamples of intact rating-matched pairs. The individual 97.5% intervals target 95% family-wise coverage for the two July comparisons. July is a separate follow-up to the inconclusive April study. [April study](./TWIN-STYLE-V2.md) · [Anonymous July pair counts](./data/twin-context-201607.csv)

The additional position context changed the correct player’s choice **39 times** relative to the released Twin v2. It gained **4** exact matches, lost **14** and changed between two misses **21** times. When the two contextual profiles disagreed, the correct profile alone was right 158 times and the partner alone 173 times.

| Same move with own and partner profile | Released Twin v2 | Contextual selector |
| --- | ---: | ---: |
| All 12,000 positions | 93.94% | 93.78% |
| Only the 6,649 positions with two or more candidates | 89.07% | 88.78% |

The human move was on R9’s shortlist in 6,535 of 12,000 positions (54.46%). All arms ranked the same candidates and retained R9’s single choice where applicable.

## Sample and release decision

We scanned 6,275,933 July 2016 standard rated games. After excluding all 1,227 previously header-eligible accounts, 540 accounts met the game-count cut. 250 players passed the pairing rules. Each supplied 30 earlier fitting games and 48 distinct later games, with no fit–test game overlap. Their earlier mean ratings ranged from 1,174 to 2,586. The within-pair rating gap had median 3 and maximum 50. Selected players passed the original model-training and pilot exclusions.

Independent history replay verified all 12,000 board states and confirmed that every target move was legal. Of those positions, 6,038 had White to move and 5,962 had Black to move. All test boards were distinct. None appeared in that player’s earlier positions or in the matched partner’s sampled fitting positions. None appeared among any July player's sampled fitting positions. One board matched a sampled fitting or test position from the two earlier months. Removing it could change either net-match contrast by at most one match. Board comparison used piece placement, side to move and castling rights.

The frozen candidate used the exact-move kernel with multiplier 1.5. It constructs a small lossy board sketch from earlier games and rewards a candidate when that player previously chose it in a similar position. January and April were used for development. No July predictions informed the choice. A player’s opening book and R9’s endgame tables are separate. The endpoints measure move imitation in active historical Lichess blitz and rapid accounts. They do not measure match strength or imitation for every user or platform. [Protocol frozen before July scoring](https://github.com/Graphite-M/grounded-chess/blob/75fd786742953f7767399bd0a3645a85e17facb7/docs/TWIN-CONTEXT-PROTOCOL.md)

## Reproduce

To check the tables and intervals without accessing individual records, run:

```sh
python3 scripts/policy/style-report.py docs/data/twin-context-201607.csv --seed 20160727
```

For a full rerun, install the versions in the April report. Verify the checksums of the three archives, then use private directories outside the checkout. The release evaluation fitted using eight shards and scored using six. Candidate lists can vary slightly with the time-limited R9 root search. [Lichess archives](https://database.lichess.org/)

```sh
python3 scripts/policy/replication-cohort.py /path/to/january.pgn.zst /tmp/twin-january --style-study development
python3 scripts/policy/replication-cohort.py /path/to/april.pgn.zst /tmp/twin-previous --style-study confirmation --exclude-accounts /tmp/twin-january/private-excluded.json --roster-only
python3 scripts/policy/replication-cohort.py /path/to/july.pgn.zst /tmp/twin-july --style-study context-confirmation --exclude-accounts /tmp/twin-previous/private-excluded.json
node scripts/policy/style-study.mjs fit /tmp/twin-july/cohort.json /tmp/twin-july
node scripts/policy/style-study.mjs context /tmp/twin-july/cohort.json /tmp/twin-july
python3 scripts/policy/style-report.py /tmp/twin-july/pairs.csv --export-from /tmp/twin-july --scale 1.5 --seed 20160727 --context
```
