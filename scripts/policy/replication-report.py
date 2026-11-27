"""Export anonymous matched-pair counts and reproduce the primary contrasts from CSV."""
import argparse
import csv
import json
import random
from pathlib import Path

ARMS = ("general", "partner")
MEASURES = ("total", "eligible", "covered", "changed", "r9", "general", "partner", "personal")
DISCORDANT = ("disagreements", "ownOnly", "comparatorOnly")
COLUMNS = [*MEASURES, *(f"{arm}_{field}" for arm in ARMS for field in DISCORDANT)]


def load_person(folder, i):
    counts = json.loads((folder/f"counts-{i}.json").read_text())
    comparisons = json.loads((folder/f"comparisons-{i}.json").read_text())
    assert counts["total"] == 48 and counts["covered"] <= counts["total"]
    for arm in ARMS:
        tallies = comparisons[arm]
        assert counts["personal"] - counts[arm] == tallies["ownOnly"] - tallies["comparatorOnly"]
        assert tallies["ownOnly"] + tallies["comparatorOnly"] <= tallies["disagreements"] <= counts["eligible"]
        counts.update({f"{arm}_{k}": tallies[k] for k in DISCORDANT})
    return counts


def export(folder, filename):
    cohort = json.loads((folder/"cohort-audit.json").read_text())
    n = cohort["players"]
    if n % 2 or n != 2 * len(cohort["pair_rating_gaps"]):
        raise ValueError("Incomplete pair assignments")
    pairs = []
    for i in range(0, n, 2):
        a, b = load_person(folder, i), load_person(folder, i + 1)
        pairs.append({k: a[k] + b[k] for k in COLUMNS})
    assert sum(r["total"] for r in pairs) == cohort["test_games"]
    # No player identifiers, ratings, vectors, game IDs or individual rows in this file.
    random.Random(20160128).shuffle(pairs)
    with filename.open("w", newline="") as csvout:
        writer = csv.DictWriter(csvout, fieldnames=COLUMNS, lineterminator="\n")
        writer.writeheader()
        writer.writerows(pairs)


def summarize(path):
    with path.open(newline="") as source:
        pairs = [{k: int(row[k]) for k in COLUMNS} for row in csv.DictReader(source)]
    totals = {k: sum(p[k] for p in pairs) for k in COLUMNS}
    rng = random.Random(20160127)
    distribution = {a: [] for a in ARMS}
    for _ in range(20000):
        group = rng.choices(pairs, k=len(pairs))
        n = sum(r["total"] for r in group)
        for arm in ARMS:
            gain = sum(r["personal"] - r[arm] for r in group)
            distribution[arm].append(100 * gain / n)
    contrasts = {}
    for arm in ARMS:
        draws = sorted(distribution[arm])
        contrasts[arm] = {
            "delta_pp": 100 * (totals["personal"] - totals[arm]) / totals["total"],
            "familywise_95_pp": [draws[249], draws[19749]],
            "marginal_95_pp": [draws[499], draws[19499]],
        }
    return {"pairs": len(pairs), "counts": totals, "contrasts": contrasts}


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("csv", type=Path)
    cli.add_argument("--export-from", type=Path)
    args = cli.parse_args()
    if args.export_from:
        export(args.export_from, args.csv)
    print(json.dumps(summarize(args.csv), indent=2))
