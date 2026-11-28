"""Cross-check the player–move interaction on unlabelled boards with python-chess and PyTorch.

pack COHORT OUT exports a pair of numeric histories and unlabelled queries per file.
score INPUT OUT runs the frozen PyTorch interaction on all legal query moves, on a CUDA GPU.
compare INPUT EVALUATION MONTH combines these scores with the separately reproduced base ranker.
Use private directories for board data. Only totals belong in the public report.
"""

import argparse
import gzip
import hashlib
import importlib.util
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent


def read_json(path):
    with gzip.open(path, "rt") if path.suffix == ".gz" else path.open() as stream:
        return json.load(stream)


def write_gzip(path, value):
    with gzip.open(path, "xt", compresslevel=2) as stream:
        json.dump(value, stream, separators=(",", ":"))


def move_id(uci, black):
    def square(s):
        return (ord(s[0]) - ord("a") + 8 * (int(s[1]) - 1)) ^ (56 if black else 0)

    return 64 * square(uci[:2]) + square(uci[2:4])


def encode(record, rating, historical):
    import chess

    board = chess.Board(record["fen"])
    black = board.turn == chess.BLACK
    pieces = [0] * 64
    for square, piece in board.piece_map().items():
        pieces[square ^ (56 if black else 0)] = piece.piece_type + 6 * int(
            piece.color != board.turn
        )
    history, ep = [0] * 64, [0] * 64
    for i, move in enumerate(reversed(record["prev"][-2:])):
        index = move_id(move, black)
        history[index // 64] |= 1 << (2 * i)
        history[index % 64] |= 2 << (2 * i)
    if board.ep_square is not None:
        ep[40 + board.ep_square % 8] = 1
    elif record["prev"]:
        last = move_id(record["prev"][-1], black)
        if abs(last // 64 - last % 64) == 16 and pieces[last % 64] == 7:
            ep[40 + last % 8] = 1
    castle = record["fen"].split()[2]
    context = [
        rating / 3000,
        rating / 3000,
        0,
        0,
        0,
        0,
        0,
        (board.ply() + 1) / 100,
        *[int(ch in castle) for ch in ("kqKQ" if black else "KQkq")],
    ]
    legal = list(dict.fromkeys(move_id(m.uci(), black) for m in board.legal_moves))
    target = move_id(record["uci"], black) if historical else -1
    assert not historical or target in legal
    return [pieces, history, ep, context, legal, target, int(black)]


def pack(cohort, output):
    players = read_json(cohort)
    assert len(players) % 2 == 0
    output.mkdir(parents=True, exist_ok=True)
    for i in range(0, len(players), 2):
        pair = []
        for player in players[i : i + 2]:
            rating = player["rating"]
            pair.append(
                {
                    "support": [encode(r, rating, True) for r in player["styleRows"]],
                    "query": [encode(r, rating, False) for r in player["test"]],
                }
            )
        write_gzip(output / f"pair-{i // 2}.json.gz", pair)


def load_training_module(name, source):
    spec = importlib.util.spec_from_file_location(name, source)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)


def score(folder, output):
    import numpy as np
    import torch

    load_training_module("base_policy", HERE.parent / "colab/train.py")
    load_training_module("pair_train", HERE / "train.py")
    from head_train import FrozenPolicy, profile, representations

    torch.backends.cuda.matmul.allow_tf32 = False
    policy = FrozenPolicy(HERE.parents[2] / "apps/web/public/policy")
    weights_file = HERE / "head-weights.json"
    assert (
        hashlib.sha256(weights_file.read_bytes()).hexdigest()
        == read_json(HERE / "selection.json")["headSHA256"]
    )
    w = {k: torch.tensor(v, device="cuda") for k, v in read_json(weights_file).items()}
    output.mkdir(parents=True, exist_ok=True)
    for file in sorted(folder.glob("pair-*.json.gz")):
        pair = read_json(file)
        histories = [
            torch.from_numpy(profile(policy, p["support"])).cuda() for p in pair
        ]
        result = []
        for side, player in enumerate(pair):
            queries = player["query"]
            assert all(r[5] == -1 for r in queries)
            candidates = representations(policy, queries, [r[4] for r in queries])
            for board, moves in zip(queries, candidates, strict=True):
                scores = []
                x = torch.from_numpy(np.rint(moves * 256) / 256).cuda()
                for who in (side, side ^ 1):
                    z = ((histories[who] - w["mean"]) / w["std"]).clamp(-4, 4)
                    z = torch.cat([z[0], z[1 + board[6]]])
                    learned = (
                        torch.tanh(x @ w["move"].T) @ torch.tanh(w["player"] @ z)
                    ) / 4
                    direct = x @ (w["diagonal"] * z.reshape(2, -1)).sum(0) / 12
                    scores.append((w["scale"] * (learned + direct)).tolist())
                result.append([board[4], *scores])
        write_gzip(output / file.name, result)


def compare(folder, evaluation, month):
    import numpy as np
    from verify import logits, weights

    first = weights(HERE / "weights.json")
    players = read_json(evaluation / month / "cohort.json")
    counts = [0, 0]
    correct = [0, 0]
    margins = []
    seen = 0
    for pair in range(len(players) // 2):
        name = f"pair-{pair}.json.gz"
        raw = read_json(folder / name)
        recorded = read_json(evaluation / "scores" / month / f"pair-{pair}.json")
        features = read_json(evaluation / "sealed-features" / month / name)
        for j, (gpu, saved, fields) in enumerate(
            zip(raw, recorded, features, strict=True)
        ):
            board = players[2 * pair + j // 48]["test"][j % 48]
            black = board["fen"].split()[1] == "b"
            moves = saved["moves"]
            slots = [gpu[0].index(move_id(m, black)) for m in moves]
            for side, who in enumerate(("own", "peer")):
                prediction = (
                    logits(first, fields["p"][side], None, None, side)
                    + np.asarray(gpu[1 + side])[slots]
                )
                picked = int(np.argmax(prediction))
                counts[side] += picked == saved[who]
                correct[side] += moves[picked] == board["uci"]
                if picked != saved[who]:
                    margins.append(float(prediction[picked] - prediction[saved[who]]))
            seen += 1
    return {
        "boards": seen,
        "matchingOwnChoices": counts[0],
        "matchingPeerChoices": counts[1],
        "gpuOwnHits": correct[0],
        "gpuPeerHits": correct[1],
        "largestScoreMarginOnDifferentChoice": max(margins, default=0),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    subs = parser.add_subparsers(dest="action", required=True)
    for cmd in ("pack", "score", "compare"):
        p = subs.add_parser(cmd)
        p.add_argument("source", type=Path)
        p.add_argument("destination", type=Path)
        if cmd == "compare":
            p.add_argument("month", choices=("2016-12", "2017-02"))
    args = parser.parse_args()
    if args.action == "pack":
        pack(args.source, args.destination)
    elif args.action == "score":
        score(args.source, args.destination)
    else:
        print(json.dumps(compare(args.source, args.destination, args.month), indent=2))
