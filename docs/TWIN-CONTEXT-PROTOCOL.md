# Can similar earlier positions improve the Twin?

The April experiment found that local move preferences changed some choices, but its two confidence intervals included zero. This follow-up tests one additional source of information: whether the player previously chose a candidate in a similar position. The frozen Colab network, local preference fit, and R9 safety filter are the April release at `561f1e6`. [April study](./TWIN-STYLE-V2.md)

## Development

Each of the same 384 sampled earlier decisions supplies its move, the moving and target piece types, and a lossy 32-byte sketch of the board. Twenty-four MinHash components describe occupied piece/square combinations and eight describe pawn/square combinations. Features are relative to the moving side. The candidate earns support when the same player previously chose that move in a similar position. A logarithm limits the influence of repeated examples.

Use pairs 0, 4, 8, …, 124 in the rating-sorted January and April cohorts: 64 players and 3,072 target moves per month. Every model on a position receives one common R9 shortlist. Compare two kernels, each at multipliers 0.5, 1.5 and 3:

- **Exact move:** same move, moving piece and target piece. Start giving weight above 42% sketch agreement; square the rescaled excess.
- **Broader:** start above 25% agreement and also accept the same piece and destination from another source square, with 35% of exact-move weight.

Choose the largest combined own-profile correct count. Break ties by the largest combined own-minus-partner count, then by smaller scale, then by the exact-move kernel. Both development months have already informed the research. **July alone is the new test.**

The frozen choice is **exact move, scale 1.5**. Across 6,144 development decisions it scored 2,805 correct. At scales 0.5, 1.5 and 3 the exact kernel scored 2,804, 2,805 and 2,803 respectively, and the broader kernel scored 2,799, 2,798 and 2,777. The released April Twin scored 2,801 on the same lists. Each kernel used the same cached development searches.

## Confirmation

Use the July 2016 rated standard Lichess archive, SHA-256 `c0a59cd66b9ab36fbc27effacf57fe0a1e9f5bca3e1254f327f5b439fcab47a9`. Exclude the union of all 1,227 January and April header-eligible accounts, before selecting any target. Also apply the fixed original shared-model and pilot exclusions and check the original private rosters. Keep the April selection rules with the July UTC month and fixed July ordering salt. Select at most 256 players, pair adjacent earlier ratings within 50 points, and use 30 early games and 48 independent later games per player. Each test game contributes one off-book middlegame decision. [Archive checksums](https://database.lichess.org/standard/sha256sums.txt)

The two primary differences are **context model with the correct player minus context model with the rating-matched partner**, and **context model with the correct player minus the released April Twin with the correct player**. Each compares exact picks on the same R9 candidates. Include each target in the denominator, even if R9 admits only one move. Keep R9, the generic network and the April partner profile as descriptive controls.

Use 20,000 bootstrap draws of whole matched pairs with seed 20160727 and two-sided 97.5% intervals for each primary difference (Bonferroni 95% family-wise target for this trial). Report both trials. Promote the contextual model to the public board only if both July lower bounds are positive. Otherwise retain the released April model and publish the research result. No additional test month is selected in this follow-up.
