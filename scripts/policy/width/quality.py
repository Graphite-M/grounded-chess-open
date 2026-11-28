"""Independent Stockfish audit of choices; all per-player files belong in a private directory."""
import argparse
import json
import shutil
from collections import Counter
from pathlib import Path

import chess
import chess.engine

NODES = 30_000
LIMIT = 1_000


def value(engine, root, move):
    mover = root.turn
    root.push_uci(move)
    try:
        terminal = root.outcome()
        if terminal:
            mate = 0 if terminal.winner is None else (1 if terminal.winner == mover else -1)
            return mate * LIMIT, mate
        info = engine.analyse(root, chess.engine.Limit(nodes=NODES), game=object())
        score = info["score"].pov(mover)
        cp = score.score(mate_score=10_000)
        mate = (1 if cp > 0 else -1) if score.is_mate() else 0
        return max(-LIMIT, min(LIMIT, cp)), mate
    finally:
        root.pop()


def audit_player(engine, p, decisions):
    c = Counter(changed=0, cost=0, worsePawn=0, betterPawn=0, newMateLoss=0,
                removedMateLoss=0, sampled=0, added=0, addedCost=0,
                addedWorsePawn=0, addedNewMateLoss=0)
    for k, (r, d) in enumerate(zip(p["test"], decisions, strict=True)):
        narrow = d["picks"]["narrow"]["own"]
        wide = d["picks"]["wide"]["own"]
        sampled = k % 12 == 0
        added = [m for m in d["lists"]["wide"] if m not in d["lists"]["narrow"]]
        c["sampled"] += sampled
        needed = set([narrow, wide]) if narrow != wide else set()
        if sampled and added:
            needed.update([d["anchor"], *added])
        if not needed:
            continue
        board = chess.Board()
        for m in r["history"]:
            board.push_uci(m)
        assert board.fen() == r["fen"]
        scores = {m: value(engine, board, m) for m in sorted(needed)}
        if narrow != wide:
            old, old_mate = scores[narrow]
            new, new_mate = scores[wide]
            c["changed"] += 1
            c["cost"] += old-new
            c["worsePawn"] += old-new >= 100
            c["betterPawn"] += new-old >= 100
            c["newMateLoss"] += new_mate < 0 and old_mate >= 0
            c["removedMateLoss"] += old_mate < 0 and new_mate >= 0
        if sampled and added:
            anchor, mate = scores[d["anchor"]]
            for m in added:
                cp, candidate_mate = scores[m]
                c["added"] += 1
                c["addedCost"] += anchor-cp
                c["addedWorsePawn"] += anchor-cp >= 100
                c["addedNewMateLoss"] += candidate_mate < 0 and mate >= 0
    return dict(c)


def run(root, indices, executable):
    cohort = json.loads((root/"cohort.json").read_text())
    with chess.engine.SimpleEngine.popen_uci(executable) as engine:
        engine.configure({"Threads": 1, "Hash": 16})
        for i in indices:
            decisions = json.loads((root/f"width-{i}.json").read_text())
            counts = audit_player(engine, cohort[i], decisions)
            data = {"engine": engine.id["name"], "nodes": NODES, "counts": counts}
            tmp = root/f"quality-{i}.tmp"
            tmp.write_text(json.dumps(data))
            tmp.replace(root/f"quality-{i}.json")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("directory", type=Path)
    p.add_argument("--engine", default=shutil.which("stockfish") or "stockfish")
    p.add_argument("--indices", type=int, nargs="+")
    args = p.parse_args()
    size = len(json.loads((args.directory/"cohort.json").read_text()))
    run(args.directory, args.indices if args.indices is not None else range(size), args.engine)
