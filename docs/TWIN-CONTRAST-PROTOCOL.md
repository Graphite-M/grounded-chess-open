# Learning differences between rating-matched players

**Question.** When we keep the board, rating and released R9 shortlist fixed, does matching a player to their own history improve the prediction of their next move? A second comparison measures the gain over the released Twin v2 with the correct profile.

## Development

Use the existing January, April, July, October and November 2016 research cohorts for development only. A profile uses the earlier games of one player. Later choices supervise a shared move scorer. For each board, score its actual move twice, with the owner and with the rating-matched partner. Training combines move prediction and a contrastive loss on the two within-board move probabilities. Neither identity nor account name is an input. At play time only the imported profile is available.

The candidate can use the released human-policy scores, the fitted v2 preferences, recent move history, similarities to earlier choices and how the player deviates from the generic network on earlier opportunities. The generative policy and the shipping R9 shortlist remain fixed. January and November have cached production shortlists. Reserve whole matched pairs from those months to choose a checkpoint on development data. Publish the chosen weights and selection record before scoring the two test months.

### Development model selection

Compare two training approaches on the same reserved development pairs. The first learns from board and move characteristics. The second also learns a low-rank interaction between the frozen policy’s move representations and the player’s signed deviations from that policy on up to 384 earlier decisions. For the second, the first scorer supplies the baseline. Learn all shared parameters on training pairs only. Prefer checkpoints with positive validation gains over both controls, then choose the smallest value of the correct-profile move loss minus twice the partner-minus-owner move loss. The two confirmation months have no role in choosing the architecture, the scale or the checkpoint. Publish the selected architecture and weights before applying them to those months.

## Two fresh tests

Use December 2016 and February 2017 from the Lichess standard rated archive. Use the existing blitz/rapid sampler. Exclude original network-training and pilot accounts and previously eligible research players. Exclude December's entire eligible account roster from February. Exclude all earlier cohorts' sampled fitting and test boards. Keep the first 256 eligible players by seeded ordering before matching. Pair adjacent ratings within 50 points. Each player contributes 30 earlier fitting games and 48 distinct later games. Sample one off-book position per later game at plies 25–60 with more than eight pieces. Check for duplicate game records and replay the positions. A fresh 100 ms R9 root search and its released four-move, 25 cp shortlist are shared across methods on each board. A missed shortlist is a missed prediction.

| Month | Official archive SHA-256 |
| --- | --- |
| December 2016 | `285d09bcb7f47af2d58594ecee7da8c18f9e800fd7df2e0158b4fb5429f9a904` |
| February 2017 | `0d85d1c1ca6782fa3fae4aa2016835c0b60d51162aa84e6bfff8e4cb4af6285b` |

## Decision and reporting

Count exact first-choice hits on every board. Compare the candidate with the correct profile against (1) the same candidate with the matched partner and (2) the released Twin with the correct profile. Compute two-sided 97.5% paired bootstrap intervals for both pooled differences. Draw 20,000 samples of intact rating pairs with replacement within each month, preserving sample sizes, with seed 20170228. Require both pooled lower bounds above zero and positive point estimates for both contrasts in each month. Report results for all positions and descriptively for plies 41–60, including boards where the profiles agree and disagree.

For the release quality check, evaluate every changed own-profile move against the released choice with native Stockfish 19 at 30,000 nodes per child and one thread. Use the previous width study's score clipping and mate convention. Require the upper 95% bound for average additional cost across all boards below five centipawns per decision. Publish failures and successes. Evaluate the two test months once for the frozen model. Changes informed by either month require fresh confirmation data.

For the requested 8/10 assessment of *middlegame personalization*, use a practical minimum of one additional exact prediction per 100 decisions over the matched profile in the pooled test, alongside the above independent replication and quality checks. Report any smaller demonstrated benefit at its measured size. This is the project's assessment rubric. No independent jury rating is available from this experiment. [Archives](https://database.lichess.org/) · [Released shortlist study](./TWIN-WIDTH.md)

## Secondary diagnostic: recognizing a player over several games

Before training and before either model scored the confirmation months, we added a separate descriptive check. For each matched pair, sum the log probabilities of the recorded moves under the correct assignment of the two histories and under the swapped assignment. Use the candidate softmax on the fixed R9 options. A missing human move or a forced reply supplies no comparison information and contributes zero to both assignments. Count how many whole pairs favor the correct assignment and report ties. This asks whether many small preferences reveal the player even when the top move rarely changes. It cannot change the release decision or the 8/10 move-prediction criterion.

## Separate development feasibility test

A further candidate will test whether an action fits a player's local chess patterns. It records moves chosen and opportunities available in earlier positions, including destination square, pawn cover, captures, piece direction, castling side and consecutive moves with the same piece. Fit the new scorer only on April, July and October development pairs, with one fifth of pairs reserved to choose its checkpoint. Evaluate feasibility once on the January development positions with the narrow R9 shortlist and the November development positions with the previously studied wider shortlist. For each development month separately, require at least a one percentage point advantage over the swapped profile and any positive advantage over released v2. Only a candidate clearing both months qualifies for a new independent test and a possible deployment. January and November contributed to previous research, so these feasibility numbers cannot count as independent confirmation. December and February remain sealed to this candidate.

### How much does a longer import help?

As a separate development check, keep the local-pattern model and the November wide lists fixed. For the existing November rating pairs where both players have at least 100 earlier games, compare the 30-game model with a profile fitted to up to 1,536 decisions from 100 games. Use the latest available eligible games before the split, drawing from the same public November, October, July, April and January development archives. Exclude a test board if either expanded history contains it. Use the same query boards, both players' original ratings and the original base-policy scores for both history lengths. Keep all learned ranking weights fixed. This isolates the added history for the local-pattern component. For a new blind test of this separate 100-game mode, require at least 50 complete rating pairs, a one-point own-over-peer advantage and a positive gain over released v2. A development signal alone cannot trigger a demo update.
