"""Reproduce exact move accuracy, paired intervals and the release decision from anonymous counts."""

import argparse
import csv
import json
import math
import random
from pathlib import Path

MONTHS = ("2016-12", "2017-02")
SEED = 20170228


def export(root, destination):
    rows = []
    for month in MONTHS:
        count = (
            json.loads((root / month / "cohort-audit.json").read_text())["players"] // 2
        )
        source = [
            json.loads((root / "audit" / month / f"pair-{i}.json").read_text())
            for i in range(count)
        ]
        random.Random(SEED).shuffle(source)
        rows.extend({"month": month, **row} for row in source)
    with destination.open("x", newline="") as file:
        writer = csv.DictWriter(file, list(rows[0]), lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)


def summarize(path):
    with path.open() as f:
        rows = [
            {k: (v if k == "month" else int(v)) for k, v in r.items()}
            for r in csv.DictReader(f)
        ]
    groups = [[r for r in rows if r["month"] == month] for month in MONTHS]
    assert sum(map(len, groups)) == len(rows) and all(groups)
    for r in rows:
        assert r["total"] == 96 and r["own"] - r["peer"] == r["ownOnly"] - r["peerOnly"]
        assert (
            max(r["own"], r["peer"], r["prior"]) <= r["coverage"] <= r["total"]
            and r["changed"] <= r["choice"]
        )

    def totals(rs):
        return {k: sum(r[k] for r in rs) for k in rows[0] if k != "month"}

    total = totals(rows)
    by_month = dict(zip(MONTHS, map(totals, groups)))
    n = total["total"]
    metrics = {
        "identity": ("own", "peer", 100, 0.0125),
        "versusRelease": ("own", "prior", 100, 0.0125),
        "qualityCost": ("cost", None, 1, 0.025),
    }
    effects = {}
    rng = random.Random(SEED)
    values = [
        [(r["own"] - r["peer"], r["own"] - r["prior"], r["cost"]) for r in g]
        for g in groups
    ]
    boots = [[], [], []]
    for _ in range(20000):
        sampled = rng.choices(values[0], k=len(values[0])) + rng.choices(
            values[1], k=len(values[1])
        )
        for i, factor in enumerate((100, 100, 1)):
            boots[i].append(factor * sum(v[i] for v in sampled) / n)

    def quantile(a, q):
        idx = q * (len(a) - 1)
        lo = math.floor(idx)
        hi = math.ceil(idx)
        return a[lo] + (idx - lo) * (a[hi] - a[lo])

    for (name, (a, b, factor, q)), dist in zip(metrics.items(), boots):
        dist.sort()
        effects[name] = dict(
            effect=factor * (total[a] - (total[b] if b else 0)) / n,
            lower=quantile(dist, q),
            upper=quantile(dist, 1 - q),
        )
    positive = all(t["own"] > max(t["peer"], t["prior"]) for t in by_month.values())
    promote = (
        positive
        and effects["identity"]["lower"] > 0
        and effects["versusRelease"]["lower"] > 0
        and effects["qualityCost"]["upper"] < 5
    )
    return {
        "pairs": dict(zip(MONTHS, map(len, groups))),
        "months": by_month,
        "total": total,
        "effects": effects,
        "sameDirection": positive,
        "promote": promote,
        "personalizationBenchmark": promote and effects["identity"]["effect"] >= 1,
    }


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("csv", type=Path)
    p.add_argument("--export-from", type=Path)
    a = p.parse_args()
    if a.export_from:
        export(a.export_from, a.csv)
    print(json.dumps(summarize(a.csv), indent=2))
