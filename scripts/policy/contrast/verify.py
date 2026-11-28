"""Independently reproduce the selected model's choices with NumPy on private test tensors.

Usage: python verify.py PRIVATE_EVALUATION_ROOT --prior-cohorts PATH [PATH ...]
The only output is a set of aggregate diagnostics. Account names and games stay local.
"""

import argparse
import gzip
import json
from pathlib import Path

import numpy as np

MONTHS = ("2016-12", "2017-02")


def read(path):
    with gzip.open(path, "rt") if path.suffix == ".gz" else path.open() as stream:
        return json.load(stream)


def board_key(row):
    return " ".join(row["fen"].split()[:3])


def logits(first, packed, head, interaction, side):
    raw = np.asarray(packed, dtype=np.float64) / 256
    x = np.clip((raw[:, 1:] - first["mean"]) / first["std"], -5, 5)
    h = np.tanh(x @ first["hidden"].T + first["bias"])
    scores = raw[:, 0] + first["scale"] * (x @ first["linear"] + h @ first["out"])
    if head and interaction:
        moves = np.asarray(interaction["x"])
        profile = np.asarray(interaction["z"][side])
        low_rank = (
            np.tanh(moves @ head["move"].T) @ np.tanh(head["player"] @ profile) / 4
        )
        direct = moves @ (head["diagonal"] * profile.reshape(2, -1)).sum(0) / 12
        scores += head["scale"] * (low_rank + direct)
    return scores


def weights(path):
    return {k: np.asarray(v, dtype=np.float64) for k, v in read(path).items()}


def verify(root, prior_cohorts):
    earlier = set()
    for path in prior_cohorts:
        for player in read(path):
            for subset in ("train", "styleRows", "test"):
                earlier.update(map(board_key, player.get(subset, [])))
    model_path = Path(__file__).parent
    first = weights(model_path / "weights.json")
    selection = read(model_path / "selection.json")
    head = weights(model_path / "head-weights.json") if selection["useHead"] else {}
    result = {}
    for month in MONTHS:
        players = read(root / month / "cohort.json")
        assert len(players) % 2 == 0
        profiles = {board_key(r) for p in players for r in p["styleRows"] + p["train"]}
        seen = set()
        hits = [0, 0]
        duplicates = overlap = total = 0
        identified = tied = informative = 0
        pair_gaps = []
        for i in range(len(players) // 2):
            pairs = read(root / "sealed-features" / month / f"pair-{i}.json.gz")
            scores = read(root / "scores" / month / f"pair-{i}.json")
            interactions = (
                read(root / "scores" / month / f"head-{i}.json.gz")
                if head
                else [None] * len(pairs)
            )
            games = players[i * 2]["test"] + players[i * 2 + 1]["test"]
            assert len(games) == 96
            pair_gap = 0.0
            for pack, choices, hx, game in zip(
                pairs, scores, interactions, games, strict=True
            ):
                key = board_key(game)
                assert key not in earlier
                duplicates += key in seen
                overlap += key in profiles
                seen.add(key)
                assert pack["moves"] == choices["moves"]
                likelihood = []
                for side, arm in enumerate(("own", "peer")):
                    scores_for_profile = logits(first, pack["p"][side], head, hx, side)
                    picked = int(np.argmax(scores_for_profile))
                    assert choices[arm] == picked
                    hits[side] += pack["moves"][picked] == game["uci"]
                    if pack["y"] >= 0 and len(pack["moves"]) > 1:
                        likelihood.append(
                            float(
                                scores_for_profile[pack["y"]]
                                - np.logaddexp.reduce(scores_for_profile)
                            )
                        )
                if likelihood:
                    informative += 1
                    pair_gap += likelihood[0] - likelihood[1]
                total += 1
            identified += int(pair_gap > 0)
            tied += int(pair_gap == 0)
            pair_gaps.append(pair_gap)
        result[month] = {
            "positions": total,
            "duplicateBoards": duplicates,
            "overlapAnySampledProfile": overlap,
            "earlierBoardsChecked": len(earlier),
            "own": hits[0],
            "peer": hits[1],
            "identityPairs": len(pair_gaps),
            "correctAssignments": identified,
            "tiedAssignments": tied,
            "informativeChoices": informative,
            "ownerLogLikelihoodGain": float(sum(pair_gaps)),
        }
        earlier.update(profiles)
        earlier.update(seen)
    return result


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("root", type=Path)
    p.add_argument("--prior-cohorts", type=Path, nargs="+", required=True)
    args = p.parse_args()
    print(json.dumps(verify(args.root, args.prior_cohorts), indent=2))
