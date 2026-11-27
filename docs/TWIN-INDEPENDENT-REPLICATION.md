# Does the right player's profile predict more moves?

This report covers the first version of the Twin. The [revised Twin study](./TWIN-STYLE-V2.md) uses a different month and new players.

The correctly fitted profile outperformed the general network. Its advantage over the rating-matched partner was inconclusive, so the prespecified criterion for superiority over both controls was not met. The test covered **12,192 unseen games from 254 new players**.

| How the reply was chosen | Matches out of 12,192 | Accuracy |
| --- | ---: | ---: |
| R9's first choice | 4,912 | 40.29% |
| General network | 5,323 | 43.66% |
| Another similarly rated player's profile | 5,503 | 45.14% |
| Correct player's profile | 5,513 | 45.22% |

## Primary comparisons

Each difference compares predictions on exactly the same positions and R9 candidate lists. The decision uses two simultaneous intervals, one for each predeclared comparison. They are 97.5% two-sided intervals individually, with 95% family-wise coverage targeted via Bonferroni. Both estimates count single-candidate positions. [Protocol frozen before scoring](https://github.com/Graphite-M/grounded-chess/blob/0c0eb0fde37b5241340e8622e5f88a637f7c4fd3/docs/TWIN-REPLICATION-PROTOCOL.md)

| Correct profile compared with | Net extra matches | Difference (percentage points) | Individual 95% interval | Simultaneous interval |
| --- | ---: | ---: | ---: | ---: |
| General model | +190 | +1.56 | +1.16 to +1.95 | +1.10 to +2.01 |
| Rating-matched partner | +10 | +0.08 | −0.13 to +0.30 | −0.16 to +0.32 |

Against the general model, the correct profile alone was right **396** times and the general model alone was right **206** times. The correct and partner profiles selected the same move in **11,742 of 12,192 positions (96.31%)**. Across the other 450 positions, the correct profile alone was right **103** times and the partner alone **93** times. In the remaining 254 disagreements both missed. Intervals use 20,000 paired bootstrap resamples of whole matched pairs. [Anonymous counts by pair](./data/twin-replication-201601.csv)

R9 supplied two or more candidates in **6,707** positions (55.01%). The human move appeared on the shortlist in **6,631** (54.39%). The personalized selector changed R9's first choice **3,323** times. All four methods used the same frozen release, and the two controls differed from the correct profile only in the 64 values supplied to the move model.

The outcome measures how often the Twin chose the player's recorded move among engine-approved alternatives. The sample represents active rated accounts playing in one historical Lichess archive. Playing strength, infrequent players, other platforms and later months would require their own tests.

## Sample and independence

We read all **4,770,357** rated standard games in the January 2016 Lichess archive and used the account exclusions from the original human-move training pipeline. The shared-network trainer discarded games if either account's lowercase FNV-1a hash had remainder 1 or 2 modulo 20. Within those buckets we excluded the narrower original pilot and development buckets (remainders 1 or 2 modulo 2000). We also checked the selected accounts against the original training, development and test rosters. Observed account overlap was zero. [Lichess open database](https://database.lichess.org/) · [January archive](https://database.lichess.org/standard/lichess_db_standard_rated_2016-01.pgn.zst)

641 accounts met the initial game-count requirement. We took the first 256 qualifying accounts in the prespecified sampling order. One adjacent pair exceeded the maximum rating difference of 50. The 127 retained pairs ranged from 1,080 to 2,288 in earlier mean rating. The median absolute gap within pairs was **2** and the maximum **43**.

- **Fit:** 30 earlier games per player, dated January 1–15 UTC, for **7,620 distinct games**. The browser procedure fitted the 64-number profile on 24 evenly spaced decisions per player with the shared weights frozen.
- **Test:** 48 later games per player, from January 16 onward, for **12,192 distinct games**. Each contributed one eligible off-book position at plies 25–60. There were 6,072 White moves and 6,120 Black moves. No test game was used to fit any profile.
- **Independent input check:** replaying every move history reproduced all 12,192 position records and confirmed that each recorded target move was legal. All test board keys were distinct, and none matched a fitting or test example in the earlier 40-player pilot. This check used piece placement, side to move and castling rights, so discarding an en-passant or move-clock difference could only increase the chance of finding a match.

## How to reproduce the comparison

Use Node.js 26, the repository's locked dependencies, Python with `chess==1.11.2`, and the `zstd` command. The January archive has SHA-256 `faad7775d5da5c579eb7e5243bedd9a2c8c377362a7465988cd036238a3258d1`. The public hash-based account rules reproduce the cohort without needing private rosters. A local run can also check for overlaps using the optional roster arguments in the selection script. The original evaluation used six processing shards. A new run of the 100 ms R9 root search can produce slightly different candidates on other hardware or under different CPU loads. All methods in a given run use the same root search and the same shortlist.

```sh
pnpm install --frozen-lockfile
python3 scripts/policy/replication-report.py docs/data/twin-replication-201601.csv
```

To rerun from the original games, create a local working directory outside the repository. Fit all profiles before scoring so every paired control is available.

```sh
mkdir -p /tmp/twin-201601
python3 scripts/policy/replication-cohort.py /path/to/january.pgn.zst /tmp/twin-201601
node scripts/policy/heldout.mjs fit /tmp/twin-201601/cohort.json /tmp/twin-201601
node scripts/policy/heldout.mjs score /tmp/twin-201601/cohort.json /tmp/twin-201601
python3 scripts/policy/replication-report.py /tmp/twin-201601/pairs.csv --export-from /tmp/twin-201601
```

The **public CSV** contains only totals for anonymous pairs in shuffled order. It includes the number of positions where the selectors disagreed and the number where each selector alone got the human move right. No account identifiers, games, board positions or fitted vectors are included.
