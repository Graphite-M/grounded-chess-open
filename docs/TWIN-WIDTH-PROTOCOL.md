# Does R9's candidate list limit the Twin?

Freeze the method on the released Twin v2 before scoring November 2016. The primary change is the breadth of candidates. The player data, fitted profiles, 100 ms R9 root move, legal positions and policy weights are identical on both sides of the comparison.

| List | Finalists from depth 3 for the depth-5 recheck | Maximum moves including root | Allowed depth-5 gap |
| --- | ---: | ---: | ---: |
| Released | Top 5 plus root | 4 | 25 centipawns |
| Wider, same tolerance (diagnostic) | Top 10 plus root | 8 | 25 centipawns |
| Wider (primary) | Top 10 plus root | 8 | 50 centipawns |

Retain the released list in its original order, then append eligible moves in rechecked score order up to the cap. The primary list includes the diagnostic list. New options must finish both searches, have a centipawn score and be within the allowed distance of the strongest rechecked finalist. Preserve the root-only result when the root recheck fails, the root reports mate, or the game has a forced reply. Every selector sees the same R9 search on a given position. Count a human move outside its list as a miss.

**Sample.** Use the existing month-split procedure, the first 256 qualifying accounts in seeded order, up to 50 rating points per pair, 30 earlier games for fitting and one decision from each of 48 distinct later games. Positions are at plies 25–60 with more than eight pieces. Exclude the original training/pilot accounts, January, April, July and October header-eligible accounts and all four months' previously sampled target and fitting boards. November archive SHA-256 `dddba78a1299e19af905c7736e059d2e482d677e57e073d22a4279600051534e`. [Lichess database](https://database.lichess.org/)

**Outcomes.** Report containment of the actual human move, mean list size, exact move accuracy with own and matched profiles and with the generic policy, profile disagreement, and newly covered moves that the correct profile actually selects. The previously frozen Colab adapter is a secondary check on narrow and wide lists. The primary release comparisons are wide v2 own minus narrow v2 own and wide v2 own minus wide v2 peer. Require the lower endpoints of both two-sided 97.5% intervals to exceed zero. Resample intact rating pairs 20,000 times with seed 20161128. No tuning or switching models on November.

**Independent move quality.** Score every changed v2 own-profile decision with native Stockfish 19 at 30,000 nodes **per move**, one thread, fresh hash for each child, reporting the original mover's perspective. Map forced mates to ±1,000 centipawns and clip other scores to that range. Unchanged choices contribute zero paired cost. Require the upper 95% paired interval for average additional cost over all games to stay below five centipawns per position for promotion. Report moves that deteriorate by at least a pawn and newly losing mate scores separately. At test indices 0, 12, 24 and 36 per player, also compare every newly admitted move with the R9 root choice using the same independent search. Publish aggregate counts and results either way.
