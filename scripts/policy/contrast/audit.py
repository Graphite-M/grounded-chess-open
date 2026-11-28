"""Replay the held-out decisions and independently score every changed move using Stockfish."""

import argparse
from collections import Counter
import json
from pathlib import Path
import shutil
import sys

import chess
import chess.engine

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "width"))
from quality import NODES, value


def audit(cohort, records, pair, engine):
    counters = Counter(
        total=0,
        own=0,
        peer=0,
        prior=0,
        matchedPrior=0,
        generic=0,
        anchor=0,
        coverage=0,
        choice=0,
        disagree=0,
        ownOnly=0,
        peerOnly=0,
        late=0,
        lateOwn=0,
        latePeer=0,
        latePrior=0,
        changed=0,
        cost=0,
        worsePawn=0,
        betterPawn=0,
        newMateLoss=0,
        removedMateLoss=0,
    )
    assert len(records) == 96
    for j, d in enumerate(records):
        r = cohort[pair * 2 + j // 48]["test"][j % 48]
        b = chess.Board()
        for m in r["history"]:
            b.push_uci(m)
        assert b.fen() == r["fen"] and b.parse_uci(r["uci"]) in b.legal_moves
        legal = {m.uci() for m in b.legal_moves}
        moves = d["moves"]
        y = d["y"]
        assert (
            len(moves) == len(set(moves))
            and 1 <= len(moves) <= 4
            and set(moves) <= legal
        )
        assert y == (moves.index(r["uci"]) if r["uci"] in moves else -1)
        counters["total"] += 1
        for arm in ("own", "peer", "prior", "matchedPrior", "generic"):
            assert 0 <= d[arm] < len(moves)
            counters[arm] += d[arm] == y
        counters["anchor"] += y == 0
        counters["coverage"] += y >= 0
        counters["choice"] += len(moves) > 1
        counters["disagree"] += d["own"] != d["peer"]
        counters["ownOnly"] += d["own"] == y and d["peer"] != y
        counters["peerOnly"] += d["peer"] == y and d["own"] != y
        assert d["ply"] == len(r["history"]) + 1 and 25 <= d["ply"] <= 60
        if d["ply"] >= 41:
            counters["late"] += 1
            for arm in ("own", "peer", "prior"):
                counters["late" + arm.capitalize()] += d[arm] == y
        if d["own"] != d["prior"]:
            old, old_mate = value(engine, b, moves[d["prior"]])
            new, new_mate = value(engine, b, moves[d["own"]])
            counters["changed"] += 1
            counters["cost"] += old - new
            counters["worsePawn"] += old - new >= 100
            counters["betterPawn"] += new - old >= 100
            counters["newMateLoss"] += old_mate >= 0 and new_mate < 0
            counters["removedMateLoss"] += old_mate < 0 and new_mate >= 0
    assert (
        counters["own"] - counters["peer"] == counters["ownOnly"] - counters["peerOnly"]
    )
    return counters


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("cohort", type=Path)
    p.add_argument("scores", type=Path)
    p.add_argument("output", type=Path)
    p.add_argument("--shard", type=int, default=0)
    p.add_argument("--shards", type=int, default=1)
    p.add_argument("--stockfish", default=shutil.which("stockfish") or "stockfish")
    args = p.parse_args()
    data = json.loads(args.cohort.read_text())
    args.output.mkdir(exist_ok=True, parents=True)
    with chess.engine.SimpleEngine.popen_uci(args.stockfish) as engine:
        assert engine.id["name"] == "Stockfish 19" and NODES == 30000
        engine.configure({"Threads": 1, "Hash": 16})
        for i in range(args.shard, len(data) // 2, args.shards):
            f = args.output / f"pair-{i}.json"
            if f.exists():
                continue
            results = audit(
                data,
                json.loads((args.scores / f"pair-{i}.json").read_text()),
                i,
                engine,
            )
            partial = f.with_suffix(".partial")
            partial.write_text(json.dumps(results))
            partial.rename(f)
