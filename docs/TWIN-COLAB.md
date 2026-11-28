# Can a Colab-trained Twin distinguish two similarly rated players?

In **12,096 unseen October 2016 Lichess games from 252 new players**, the Colab-trained Twin matched **46.35%** of actual middlegame moves with the correct profile and **46.21%** with a rating-matched partner's profile. The released Twin v2 with the correct profile scored **46.25%**. The candidate missed the prespecified release criterion. The public demo keeps Twin v2.

| Selector on the same R9 candidates | Exact matches | Accuracy |
| --- | ---: | ---: |
| Colab-trained Twin, correct profile | 5,606 | 46.35% |
| Colab-trained Twin, matched partner | 5,590 | 46.21% |
| Twin v2, correct profile | 5,595 | 46.25% |
| Twin v2, matched partner | 5,574 | 46.08% |
| Generic Colab policy | 5,381 | 44.49% |
| R9’s first choice | 4,996 | 41.30% |

## Paired comparisons

| Colab-trained Twin with correct profile compared with | Net exact matches | Difference in percentage points | 97.5% paired interval |
| --- | ---: | ---: | ---: |
| Same adapter, matched partner | +16 | +0.132 | -0.198 to +0.463 |
| Twin v2, correct profile | +11 | +0.091 | -0.198 to +0.372 |

On the same boards, the correct profile's margin over the matched partner was 21 hits with Twin v2 and 16 after fine-tuning. The trained profiles also disagreed on fewer moves (639 versus 711). Both primary intervals include zero, so this experiment does not establish better individual imitation or higher accuracy than the released version.

The two intervals resample 126 intact pairs 20,000 times, targeting simultaneous 95% coverage. The correct trained profile scored higher in 47 pairs, tied in 36 and scored lower in 43. The October sample was scored after the [weights and promotion rule were frozen](https://github.com/Graphite-M/grounded-chess/blob/d57369e035ee6be1976722b6eb5f6114d54d7c68/docs/TWIN-COLAB-PROTOCOL.md). [Anonymous counts by pair](./data/twin-colab-201610.csv)

R9 admitted at least two moves in 6,640 positions. The human move was available in 6,640 (54.89% of all positions). Swapping profiles changed the Colab-trained Twin's choice 639 times. In those positions, only the correct profile matched 142 times, only the partner matched 126 times, and both missed 371 times. Relative to Twin v2 with the correct profile, the new adapter gained 136 exact matches and lost 125.

## Training and independent test

The shared adapter was trained on a Google Colab Tesla T4 using 19,296 later decisions by 402 players from April and July. Another 100 players and 4,800 decisions were reserved for checkpoint selection. The adapter learns a bounded correction to Twin v2's 64-value player vector through the frozen six-block human move network. It takes that vector plus fitted preferences from up to 384 historical decisions, including piece destinations, directions and exchanges. Its loss rewards predicting the actual move and assigning it more probability with its owner's profile than with the matched partner's profile. R9 supplies the candidate moves.

Colab completed six epochs. The third epoch at full adjustment minimized the held-out validation objective. Fixed-input checks against the production JavaScript implementation gave a maximum absolute difference of 0.000027 across 4,096 full-precision policy logits and below 0.000001 across the 64 adapted vector elements. The held-out October evaluation used the JavaScript implementation. [Training log](../scripts/policy/colab/training.json) · [Learned weights](../scripts/policy/colab/weights.json)

The October selection scanned 7,599,868 games and excluded 1,767 previously eligible accounts. The selected ratings ranged from 1,069 to 2,292. The median pair gap was 3 points and the largest was 35. For each player, 30 earlier games built the profile and 48 later games each supplied one target move. All 12,096 test boards were distinct. They appeared in neither the sampled earlier cohorts nor any October profile's sampled fitting positions. An independent replay verified all board histories and legal target moves. The endpoint covers exact move imitation in historical Lichess blitz and rapid middlegames. Playing strength, other time controls and other platforms require their own measurements.

## Reproduce the comparisons

Recalculate the two prespecified intervals from the anonymous public CSV with standard Python.

```sh
python3 scripts/policy/style-report.py docs/data/twin-colab-201610.csv --seed 20161028
```

For a full run, use Node 26, locked pnpm dependencies, Python with `chess==1.11.2`, zstd and the monthly Lichess standard archives. Keep all intermediate cohorts and fitted player profiles in private working directories. Build the April and July cohorts and their v2 profiles with the [previous study instructions](./TWIN-CONTEXT.md#reproduce) and its linked April protocol. April and July are development data for this study.

1. Run `node scripts/policy/colab/pack.mjs /private/train.json.gz /private/april /private/july`. Upload the compressed export, `scripts/policy/colab/train.py` and the two files in `apps/web/public/policy/` to a Colab runtime. Run `python train.py --data train.json.gz --policy . --out run`. The [recorded training run](../scripts/policy/colab/training.json) lists the device, seeds, checkpoint selection and checksums. GPU kernels can vary numerically between environments. The published weights reproduce the chosen candidate directly.
2. Extend the cumulative roster of January and April exclusions by running `replication-cohort.py` on the July archive with `--style-study context-confirmation --exclude-accounts /private/prior/private-excluded.json --roster-only`. Use the resulting July-inclusive roster for October. The optional original-model and pilot roster arguments enable the additional private overlap audit. The public procedure enforces the original account hash partitions.
3. Build the October cohort, fit the same earlier profiles used by the public Twin, and evaluate the frozen adapter and all controls together. The final command recreates anonymous paired counts and both intervals.

```sh
python3 scripts/policy/replication-cohort.py /data/october.pgn.zst /private/october \
  --style-study colab-confirmation --exclude-accounts /private/july-roster/private-excluded.json \
  --exclude-boards-from /private/january/cohort.json /private/april/cohort.json /private/july/cohort.json
node scripts/policy/style-study.mjs fit /private/october/cohort.json /private/october
node scripts/policy/style-study.mjs colab /private/october/cohort.json /private/october 0 1 scripts/policy/colab/weights.json
python3 scripts/policy/style-report.py /private/october-pairs.csv --export-from /private/october --context --scale adapter --seed 20161028
```

The root search has a 100 ms time budget. A fresh run may generate slightly different shortlists. Within each run every model sees the same candidates. [Lichess open database](https://database.lichess.org/)
