# Does the revised Twin predict its own player better?

The primary outcome is an exact match to the player's recorded move in a previously unseen, off-book middlegame position. Count every test position, including positions with only one engine-approved choice. A disagreement between profiles is informative only when we also measure which profile predicted the human move.

## Frozen comparison

The shared Colab checkpoint, earlier 64-value fitting procedure, R9 binary and candidate filter are the same in all arms. The revised Twin additionally fits regularized move preferences on up to 384 eligible choices from the player's imported games. Its features distinguish moves by origin and destination, piece, direction, board region, captures and recaptures. On each fitting position it compares the actual move with the available legal alternatives, accounting for the frozen network's existing prediction. At play time it can only reorder the candidates admitted by R9.

The January 2016 replication supplied development data. In its rating-sorted list of 127 matched pairs, the development screen took pair indices 0, 4, 8, …, 124 (64 players, 3,072 test decisions). Compare preference scales 0.5, 1.0 and 1.5. Select the largest number of correct own-profile predictions, break ties by own-minus-partner correct predictions and then by smaller scale. On the development screen, the correct profile matched 1,420 moves at 0.5, 1,411 at 1.0 and 1,403 at 1.5. The previous correct profile matched 1,413. Freeze **0.5** for confirmation and the public demo.

## New players and games

- Use the April 2016 standard Lichess archive, SHA-256 `1ededca795d0ec69bdfa670941f83ca46e2e6d6f165999581e5adc59cda2e79e`. The separate January archive has SHA-256 `faad7775d5da5c579eb7e5243bedd9a2c8c377362a7465988cd036238a3258d1`. [Lichess archives](https://database.lichess.org/)
- Follow the previous study's account-hash exclusions for the Colab training, pilot and older development samples. Also exclude **all 641 January header-eligible accounts**, including accounts outside the development screen. Check against the original local training and pilot rosters. Use the fixed April ordering salt in the cohort script.
- Select at most 256 qualifying players. Pair adjacent earlier mean ratings, with at most 50 points between partners. Each profile uses the player's last 30 eligible blitz or rapid games from April 1–15 UTC. Select 48 distinct later games per player. Take one position at plies 25–60 with more than eight pieces, outside that player's known positions. No test game may fit any player. Swap the two partners in each direction.
- Use one actual 100 ms R9 search per test position and reuse its candidate list across **all six arms**. The compared profiles see the same board, move history and target rating. Test R9 alone, the generic network, the previous own and partner profiles, and the revised own and partner profiles. Preserve forced moves. Timing can change some R9 searches across independent reruns.

## Decision and publication

The two primary differences are **revised own minus revised partner** and **revised own minus previous own**. For each difference, resample intact rating-matched pairs with replacement 20,000 times, seed 20160427. Use a two-sided 97.5% percentile interval for each comparison (Bonferroni family-wise target 95%). Report an improvement on both comparisons only if both lower bounds exceed zero.

Also report accuracy against the generic network, shortlist coverage, and old and new profile agreement overall and conditional on having a choice. These are descriptive. Score the complete cohort once at the frozen scale. Publish pair-level anonymous counts so the intervals and headline results can be recalculated without distributing game records or player profiles.
