"""Reproduce the 100-game development comparison from anonymous November pair counts."""

import argparse
import csv
import json
import math
import random
from pathlib import Path

FIELDS = (
    "positions",
    "excluded",
    "own30",
    "peer30",
    "own100",
    "peer100",
    "released",
    "wideV2",
    "disagree30",
    "disagree100",
)


def export(source, target):
    rows = []
    for file in sorted(source.glob("pair-*.json")):
        pair = json.loads(file.read_text())
        rows.append({k: pair[k] for k in FIELDS})
    random.Random(20161128).shuffle(rows)
    with target.open("x", newline="") as f:
        writer = csv.DictWriter(f, FIELDS, lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)


def analyze(path):
    with path.open() as f:
        rows = [{k: int(r[k]) for k in FIELDS} for r in csv.DictReader(f)]
    if not rows:
        raise ValueError("No development pairs")
    for row in rows:
        assert row["positions"] + row["excluded"] == 96
        assert all(0 <= row[k] <= row["positions"] for k in FIELDS[2:])
    counts = {k: sum(r[k] for r in rows) for k in FIELDS}
    n = counts["positions"]
    diffs = [
        (r["positions"], r["own100"] - r["peer100"], r["own30"] - r["peer30"])
        for r in rows
    ]
    rng = random.Random(20161128)
    widths = {k: [] for k in ("30-game", "100-game", "gain from longer history")}
    for _ in range(20000):
        parts = rng.choices(diffs, k=len(rows))
        positions, long_hits, short_hits = map(sum, zip(*parts, strict=True))
        for group, delta in zip(
            widths, (short_hits, long_hits, long_hits - short_hits), strict=True
        ):
            widths[group].append(100 * delta / positions)

    def percentile(a, q):
        at = (len(a) - 1) * q
        lo, hi = math.floor(at), math.ceil(at)
        return a[lo] + (a[hi] - a[lo]) * (at - lo)

    intervals = {}
    for k, v in widths.items():
        v.sort()
        intervals[k] = [percentile(v, 0.025), percentile(v, 0.975)]
    return {
        "pairs": len(rows),
        "counts": counts,
        "descriptive95": intervals,
        "advance": len(rows) >= 50
        and 100 * (counts["own100"] - counts["peer100"]) >= n
        and counts["own100"] > counts["released"],
    }


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("csv", type=Path)
    p.add_argument("--export-from", type=Path)
    args = p.parse_args()
    if args.export_from:
        export(args.export_from, args.csv)
    print(json.dumps(analyze(args.csv), indent=2))
