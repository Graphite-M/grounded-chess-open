"""Show how often changing players can change a choice at each R9 shortlist size.

Run after scoring both registered test months. Only aggregate counts are printed.
"""

import argparse
import json
from collections import Counter
from pathlib import Path


def summarize(scores):
    counts = [
        Counter(
            positions=0,
            human_move_available=0,
            correct_profile_hits=0,
            matched_profile_hits=0,
            different_choices=0,
            v2_different_choices=0,
        )
        for _ in range(4)
    ]
    for month, expected_pairs in (("2016-12", 127), ("2017-02", 126)):
        for pair in range(expected_pairs):
            path = scores / month / f"pair-{pair}.json"
            rows = json.loads(path.read_bytes())
            if len(rows) != 96:
                raise ValueError(f"Expected 96 positions from pair {pair} in {month}")
            for row in rows:
                size = len(row["moves"])
                if not 1 <= size <= 4:
                    raise ValueError("Invalid R9 shortlist length")
                group = counts[size - 1]
                group["positions"] += 1
                group["human_move_available"] += row["y"] >= 0
                group["correct_profile_hits"] += row["own"] == row["y"]
                group["matched_profile_hits"] += row["peer"] == row["y"]
                group["different_choices"] += row["own"] != row["peer"]
                group["v2_different_choices"] += row["prior"] != row["matchedPrior"]
    return {size: dict(group) for size, group in enumerate(counts, start=1)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("scores", type=Path, help="Private results from score.mjs")
    print(json.dumps(summarize(parser.parse_args().scores), indent=2))
