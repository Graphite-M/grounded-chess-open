"""Reproduce paired accuracy and simultaneous intervals from anonymous pair counts."""
import argparse
import csv
import json
import random
from pathlib import Path

DRAWS = 20_000
SEED = 20160427
ARMS = ("r9", "general", "old", "oldPeer", "own", "peer")
COLUMNS = ("total", "eligible", "covered", *ARMS, "oldDisagree", "different", "ownOnly", "peerOnly")
SCALED = {"own", "peer", "different", "ownOnly", "peerOnly"}


def export(private, output, scale, seed, context):
    extra = ("changedOwn", "gained", "lost") if context else ()
    columns = (*COLUMNS, *extra)
    audit = json.loads((private / "cohort-audit.json").read_text())
    players = audit["players"]
    assert players % 2 == 0 and audit["test_games"] == players * 48
    pairs = []
    for i in range(0, players, 2):
        a, b = [json.loads((private / f"counts-{j}.json").read_text()) for j in (i, i + 1)]
        assert a["total"] == b["total"] == 48
        counts = {}
        for name in columns:
            key = name + scale if name in SCALED or name in extra else name
            counts[name] = a[key] + b[key]
        pairs.append(counts)
    random.Random(seed).shuffle(pairs)
    with output.open("w", newline="") as fp:
        writer = csv.DictWriter(fp, columns, lineterminator="\n")
        writer.writeheader()
        writer.writerows(pairs)


def percentile(sorted_values, q):
    i = (len(sorted_values) - 1) * q
    lo = int(i)
    return sorted_values[lo] + (i - lo) * (sorted_values[min(lo + 1, len(sorted_values) - 1)] - sorted_values[lo])


def report(source, seed):
    with source.open() as fp:
        rows = [{k: int(v) for k, v in r.items()} for r in csv.DictReader(fp)]
    assert rows and all(r["total"] == 96 for r in rows)
    for r in rows:
        assert 0 <= r["ownOnly"] + r["peerOnly"] <= r["different"] <= r["eligible"] <= r["total"]
        if "changedOwn" in r:
            assert r["gained"] - r["lost"] == r["own"] - r["old"]
            assert 0 <= r["gained"] + r["lost"] <= r["changedOwn"] <= r["eligible"]
        assert r["own"] - r["peer"] == r["ownOnly"] - r["peerOnly"]
        assert all(0 <= r[arm] <= r["covered"] <= r["total"] for arm in ARMS)
    sums = {k: sum(r[k] for r in rows) for k in rows[0]}
    print(json.dumps(sums))
    n = sums["total"]
    differences = [[r["own"] - r[control] for r in rows] for control in ("peer", "old")]
    rng = random.Random(seed)
    draws = [[], []]
    for _ in range(DRAWS):
        indices = rng.choices(range(len(rows)), k=len(rows))
        for sample, delta in zip(draws, differences):
            sample.append(100 * sum(delta[i] for i in indices) / n)
    for control, values in zip(("peer", "old"), draws):
        values.sort()
        print(f"own minus {control}: {100 * (sums['own'] - sums[control]) / n:+.3f} pp; "
              f"97.5% interval [{percentile(values, .0125):+.3f}, {percentile(values, .9875):+.3f}]")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv", type=Path)
    parser.add_argument("--export-from", type=Path, help="Private directory of completed fits and counts")
    parser.add_argument("--scale", default="0.5", help="Frozen scale used by the evaluator")
    parser.add_argument("--seed", type=int, default=SEED, help="Registered pair bootstrap seed")
    parser.add_argument("--context", action="store_true", help="Export the context study decision changes")
    args = parser.parse_args()
    if args.export_from:
        export(args.export_from, args.csv, args.scale, args.seed, args.context)
    report(args.csv, args.seed)
