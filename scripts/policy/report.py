"""Summarize per-player counts from heldout.mjs with paired player-cluster intervals."""
import json
import random
import sys
from pathlib import Path

root = Path(sys.argv[1])
rows = [json.loads(p.read_text()) for p in sorted(root.glob("counts-*.json"))]
expected = int(sys.argv[2])
if len(rows) != expected:
    raise SystemExit(f"Expected {expected} players, found {len(rows)}")
arms = ("r9", "general", "partner")
totals = {key: sum(r[key] for r in rows) for key in rows[0]}
rng = random.Random(34571)
samples = {arm: [] for arm in arms}
for _ in range(10000):
    group = rng.choices(rows, k=len(rows))
    total = sum(row["total"] for row in group)
    for arm in arms:
        gain = sum(row["personal"] - row[arm] for row in group)
        samples[arm].append(100 * gain / total)
intervals = {}
for arm in arms:
    values = sorted(samples[arm])
    intervals[arm] = {
        "delta_pp": round(100 * (totals["personal"] - totals[arm]) / totals["total"], 3),
        "ci95_pp": [round(values[249], 3), round(values[9749], 3)],
    }
print(json.dumps({"players": len(rows), "counts": totals, "personal_minus": intervals}, indent=2))
