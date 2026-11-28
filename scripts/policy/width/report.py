"""Export anonymous pair totals or reproduce the registered comparisons from them."""
import argparse
import csv
import json
import random
from collections import Counter
from pathlib import Path

SEED = 20161128
LISTS = ["narrow", "sameTolerance", "wide"]


def export(root, out):
    cohort = json.loads((root/"cohort.json").read_text())
    pairs = []
    for i, p in enumerate(cohort):
        if i % 2 == 0:
            pair = Counter()
        rows = json.loads((root/f"width-{i}.json").read_text())
        assert len(rows) == len(p["test"]) == 48
        for row, target in zip(rows, p["test"]):
            lists, picks, actual = row["lists"], row["picks"], target["uci"]
            pair["total"] += 1
            pair["r9"] += row["anchor"] == actual
            for k, cap in zip(LISTS, [4,8,8]):
                xs = lists[k]
                assert 0 < len(set(xs)) == len(xs) <= cap and xs[0] == row["anchor"]
                pair[k+"Size"] += len(xs)
                pair[k+"Choice"] += len(xs)>1
                pair[k+"Covered"] += actual in xs
                for model, m in picks[k].items():
                    assert m in xs
                    pair[k+"_"+model] += m == actual
                pair[k+"Disagree"] += picks[k]["own"] != picks[k]["peer"]
            assert lists["wide"][:len(lists["sameTolerance"])] == lists["sameTolerance"]
            assert lists["sameTolerance"][:len(lists["narrow"])] == lists["narrow"]
            old, new = picks["narrow"]["own"], picks["wide"]["own"]
            if old != new:
                assert new not in lists["narrow"]
            pair["expanded"] += len(lists["wide"]) > len(lists["narrow"])
            pair["changed"] += old != new
            pair["gained"] += new == actual and old != actual
            pair["lost"] += old == actual and new != actual
            pair["wideOwnOnly"] += new == actual and picks["wide"]["peer"] != actual
            pair["widePeerOnly"] += new != actual and picks["wide"]["peer"] == actual
        quality = json.loads((root/f"quality-{i}.json").read_text())
        assert quality["engine"] == "Stockfish 19" and quality["nodes"] == 30_000
        pair.update({"sf_"+k:v for k,v in quality["counts"].items()})
        if i % 2:
            pairs.append(dict(pair))
    random.Random(SEED).shuffle(pairs)
    with out.open("w", newline="") as stream:
        writer = csv.DictWriter(stream, list(pairs[0]), lineterminator="\n")
        writer.writeheader()
        writer.writerows(pairs)


def quantile(sorted_values, q):
    n = q*(len(sorted_values)-1)
    i = int(n)
    return sorted_values[i] + (n-i)*(sorted_values[min(i+1,len(sorted_values)-1)]-sorted_values[i])


def summarize(source):
    with source.open() as stream:
        rows = [{k:int(v) for k,v in r.items()} for r in csv.DictReader(stream)]
    for r in rows:
        assert r["total"] == 96 and r["sf_sampled"] == 8 and r["sf_changed"] == r["changed"]
        assert r["wide_own"]-r["narrow_own"] == r["gained"]-r["lost"]
        assert r["wide_own"]-r["wide_peer"] == r["wideOwnOnly"]-r["widePeerOnly"]
        assert 0 <= r["gained"] <= r["wideCovered"]-r["narrowCovered"] <= r["expanded"]
        for k in LISTS:
            assert r[k+"_own"] <= r[k+"Covered"] <= r["total"]
    totals = {k:sum(row[k] for row in rows) for k in rows[0]}
    metrics = {
        "wideVsReleased": ([100*(r["wide_own"]-r["narrow_own"]) for r in rows], .0125),
        "wideIdentity": ([100*(r["wide_own"]-r["wide_peer"]) for r in rows], .0125),
        "qualityCost": ([r["sf_cost"] for r in rows], .025),
        "coverageGain": ([100*(r["wideCovered"]-r["narrowCovered"]) for r in rows], .025),
        "colabWideIdentity": ([100*(r["wide_colabOwn"]-r["wide_colabPeer"]) for r in rows], .025),
        "identityInteraction": ([100*((r["wide_own"]-r["wide_peer"])-(r["narrow_own"]-r["narrow_peer"])) for r in rows], .025)
    }
    rng = random.Random(SEED)
    n = totals["total"]
    draws = {k:[] for k in metrics}
    for _ in range(20000):
        ids = rng.choices(range(len(rows)), k=len(rows))
        for k,(values,_) in metrics.items():
            draws[k].append(sum(values[i] for i in ids)/n)
    effects = {}
    for k,(values,alpha) in metrics.items():
        ordered = sorted(draws[k])
        effects[k] = dict(effect=sum(values)/n, lower=quantile(ordered,alpha), upper=quantile(ordered,1-alpha))
    promote = (effects["wideVsReleased"]["lower"]>0 and effects["wideIdentity"]["lower"]>0
               and effects["qualityCost"]["upper"]<5)
    return {"pairs":len(rows),"totals":totals,"comparisons":effects,"promote":promote}


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv",type=Path)
    parser.add_argument("--export-from",type=Path)
    args=parser.parse_args()
    if args.export_from: export(args.export_from,args.csv)
    print(json.dumps(summarize(args.csv),indent=2))
