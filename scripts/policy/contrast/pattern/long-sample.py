"""Recover the November development cohort and export the last 100 eligible games privately."""

import argparse
import gzip
import importlib.util
import json
import re
import subprocess
from collections import Counter, defaultdict
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("cohort", type=Path, help="Original private November cohort JSON")
parser.add_argument(
    "destination", type=Path, help="Fresh private long-development directory"
)
for month in ["november", "october", "july", "april", "january"]:
    parser.add_argument(
        "--" + month, type=Path, required=True, help="2016 Lichess archive"
    )
args = parser.parse_args()
d = args.destination
d.mkdir(parents=True, exist_ok=True)
spec = importlib.util.spec_from_file_location(
    "cohort_sampler", Path(__file__).resolve().parents[2] / "replication-cohort.py"
)
lib = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lib)
cohort = json.loads(args.cohort.read_bytes())


def token(r):
    return (r["fen"], r["uci"])


lookup = defaultdict(set)
for i, p in enumerate(cohort):
    for r in p["styleRows"]:
        if int(r["fen"].split()[-1]) >= 14:
            lookup[token(r)].add(i)


def load_archives():
    nov, _, _ = lib.collect(args.november, b"2016.11.")
    owners = {}
    history = {}
    for h, (earlier, later) in nov.items():
        if len(earlier) < 30 or len(later) < 48:
            continue
        earlier = sorted(earlier, key=lambda g: (g[0], g[1]))
        matches = Counter()
        for g in earlier[-6:]:
            for _, r in lib.positions(g, True) or []:
                if r is None or int(r["fen"].split()[-1]) < 14:
                    continue
                for i in lookup.get(token(r), ()):
                    matches[i] += 1
            if matches and matches.most_common(1)[0][1] >= 5:
                break
        if not matches:
            continue
        i, n = matches.most_common(1)[0]
        if n < 5:
            continue
        assert i not in owners
        assert int(sum(x[3] for x in earlier[-30:]) / 30 + 0.5) == cohort[i]["rating"]
        owners[i] = h
        history[h] = earlier
    assert len(owners) == len(cohort), len(owners)
    print("Recovered anonymous November development players", len(owners), flush=True)
    del nov
    for name, arc in [
        ("October", args.october),
        ("July", args.july),
        ("April", args.april),
        ("January", args.january),
    ]:
        need = {h for h, v in history.items() if len(v) < 100}
        if not need:
            break
        proc = subprocess.Popen(["zstd", "-dc", str(arc)], stdout=subprocess.PIPE)
        tags = {}
        seen = 0
        for line in proc.stdout:
            if line.startswith(b"["):
                m = lib.HEADER.match(line.rstrip())
                if m:
                    tags[m[1]] = m[2]
                continue
            if not line.strip() or not tags:
                continue
            h, tags = tags, {}
            if (
                h.get(b"Event") not in (b"Rated Blitz game", b"Rated Rapid game")
                or h.get(b"Termination") not in (b"Normal", b"Time forfeit")
                or b"FEN" in h
                or b"SetUp" in h
            ):
                continue
            if b"BOT" in (h.get(b"WhiteTitle"), h.get(b"BlackTitle")):
                continue
            whites = h.get(b"White", b"")
            blacks = h.get(b"Black", b"")
            if not whites or not blacks:
                continue
            white, black = lib.owner(whites), lib.owner(blacks)
            if (white is None) == (black is None):
                continue
            id = white if white is not None else black
            if id not in need:
                continue
            if not all(h.get(k, b"").isdigit() for k in (b"WhiteElo", b"BlackElo")):
                continue
            g = h[b"Site"].rsplit(b"/", 1)[-1].decode()
            stamp = h[b"UTCDate"] + b" " + h[b"UTCTime"]
            if not re.fullmatch("[a-zA-Z0-9]{8}", g):
                continue
            history[id].append(
                (
                    stamp,
                    g,
                    white is not None,
                    int(h[b"WhiteElo" if white is not None else b"BlackElo"]),
                    line.strip(),
                )
            )
            seen += 1
        assert proc.wait() == 0
        print(
            name,
            "earlier records",
            seen,
            "players with 100 available now",
            sum(len(v) >= 100 for v in history.values()),
            flush=True,
        )
    return owners, history


owners, history = load_archives()
numbers = []
for pair in range(len(cohort) // 2):
    sel = [history[owners[i]] for i in [pair * 2, pair * 2 + 1]]
    if min(map(len, sel)) < 100:
        continue
    players = []
    for earlier in sel:
        recs = sorted(earlier, key=lambda g: (g[0], g[1]))[-100:]
        assert len({g[1] for g in recs}) == 100
        rows = []
        known = set()
        for game in recs:
            positions = lib.positions(game, True)
            if positions is None:
                break
            for sq, r in positions:
                known.add(sq)
                if r is not None:
                    rows.append(r)
        else:
            ids = sorted(
                {
                    (" ".join(r["fen"].split()[:3]))
                    for who in cohort[pair * 2 : pair * 2 + 2]
                    for r in who["test"]
                }
                & known
            )
            players.append({"fit": rows, "knownTestKeys": ids})
    if len(players) == 2:
        with gzip.open(d / f"pair-{pair}.json.gz", "xt", compresslevel=2) as f:
            json.dump(players, f, separators=(",", ":"))
        numbers.append(pair)
(d / "pairs.json").write_text(json.dumps(numbers))
print("Long-history development pairs", len(numbers), flush=True)
