"""Build the January replication or April player-style study input. All outputs of this command are private.
Requires chess 1.11.2 and zstd on PATH. See docs/TWIN-REPLICATION-PROTOCOL.md.
"""
import argparse
from collections import defaultdict
from functools import lru_cache
import hashlib
import io
import json
import logging
from pathlib import Path
import re
import subprocess

import chess
import chess.pgn

SEED = "grounded-chess-201601-v1/"
HEADER = re.compile(rb'^\[([A-Za-z]+) "(.*)"\]$')
logging.getLogger("chess.pgn").setLevel(logging.CRITICAL)


@lru_cache(maxsize=400000)
def owner(name):
    value = 0xcbf29ce484222325
    for b in name.decode().lower().encode():
        value = ((value ^ b) * 0x100000001b3) & 0xffffffffffffffff
    if value % 20 in (1, 2) and value % 2000 not in (1, 2):
        return value
    return None


def order(purpose, value):
    return hashlib.sha256(f"{SEED}{purpose}/{value}".encode()).digest()


def collect(archive, month=b'2016.01.'):
    groups = defaultdict(lambda: [[], []])
    scanned = retained = 0
    process = subprocess.Popen(["zstd", "-dc", archive], stdout=subprocess.PIPE)
    tags = {}
    with process.stdout as stream:
        for line in stream:
            if line.startswith(b"["):
                m = HEADER.match(line.rstrip())
                if m:
                    tags[m[1]] = m[2]
                continue
            if not line.strip() or not tags:
                continue
            h, tags = tags, {}
            scanned += 1
            date = h.get(b"UTCDate", b"")
            if not date.startswith(month) or h.get(b"Event") not in (b"Rated Blitz game", b"Rated Rapid game"):
                continue
            if h.get(b"Termination") not in (b"Normal", b"Time forfeit") or b"FEN" in h or b"SetUp" in h:
                continue
            if b"BOT" in (h.get(b"WhiteTitle"), h.get(b"BlackTitle")):
                continue
            white, black = h.get(b"White", b""), h.get(b"Black", b"")
            if not white or not black or white == b"?" or black == b"?":
                continue
            players = [owner(white), owner(black)]
            if sum(p is not None for p in players) != 1:
                continue
            if not all(h.get(key, b"").isdigit() for key in (b"WhiteElo", b"BlackElo")):
                continue
            stamp = date + b" " + h[b"UTCTime"]
            game = h[b"Site"].rsplit(b"/", 1)[-1].decode()
            if not re.fullmatch(r"[a-zA-Z0-9]{8}", game):
                raise ValueError("Invalid game ID")
            side = players[0] is not None
            player = players[0 if side else 1]
            elo = int(h[b"WhiteElo" if side else b"BlackElo"])
            phase = int(int(date[-2:]) > 15)
            groups[player][phase].append((stamp, game, side, elo, line.strip()))
            retained += 1
    if process.wait():
        raise RuntimeError("Decompression failed")
    print(f"Read {scanned} games, {retained} eligible game headers", flush=True)
    return groups, scanned, retained


def positions(record, fitting):
    _, _, side, _, movetext = record
    game = chess.pgn.read_game(io.StringIO(movetext.decode()))
    if game is None or game.errors:
        return None
    board = chess.Board()
    history, rows = [], []
    for ply, move in enumerate(game.mainline_moves(), 1):
        if not fitting and ply > 60:
            break
        if board.turn == side and (fitting or ply >= 25):
            fen = board.fen()
            key = " ".join(fen.split()[:3])
            row = None
            if ply >= 9 and chess.popcount(board.occupied) > 8:
                row = {"fen": fen, "prev": history[-2:], "uci": move.uci()}
                if not fitting:
                    row["history"] = list(history)
            rows.append((key, row))
        board.push(move)
        history.append(move.uci())
    return rows


def sample(values, limit):
    if len(values) < limit:
        return []
    return [values[((2*i+1)*len(values))//(2*limit)] for i in range(limit)]


def profile(earlier, later, rich=False, excluded_boards=frozenset()):
    if len(earlier) < 30 or len(later) < 48:
        return None
    fit_games = sorted(earlier, key=lambda g: (g[0], g[1]))[-30:]
    known, train = set(), []
    for game in fit_games:
        rows = positions(game, True)
        if rows is None:
            return None
        for key, row in rows:
            known.add(key)
            if row is not None:
                train.append(row)
    style_rows = (sample(train, 384) if len(train) > 384 else train) if rich else []
    train = sample(train, 24)
    if len(train) < 24:
        return None
    test, used_test, test_ids = [], set(), []
    for game in sorted(later, key=lambda g: order("game", g[1])):
        possible = [(key, row) for key, row in positions(game, False) or []
                    if row is not None and key not in known and key not in used_test and key not in excluded_boards]
        if not possible:
            continue
        n = int.from_bytes(order("position", game[1])[:8], "big")
        key, row = possible[n % len(possible)]
        used_test.add(key)
        test.append(row)
        test_ids.append(game[1])
        if len(test) == 48:
            break
    if len(test) != 48:
        return None
    rating = int(sum(g[3] for g in fit_games)/30 + 0.5)
    return {"rating": rating, "train": train, "test": test, **({"styleRows": style_rows} if rich else {})}, [g[1] for g in fit_games], test_ids


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("scratch", type=Path)
    parser.add_argument("--training-roster", type=Path, help="Optional private overlap audit")
    parser.add_argument("--old-rosters", nargs="+", type=Path, default=[])
    parser.add_argument("--style-study", choices=("development", "confirmation", "context-confirmation", "colab-confirmation", "width-confirmation"))
    parser.add_argument("--exclude-accounts", type=Path, help="Private header-eligible January roster")
    parser.add_argument("--roster-only", action="store_true", help="Write only cumulative private account exclusions for the next study")
    parser.add_argument("--exclude-boards-from", nargs="+", type=Path, default=[],
                        help="Private prior cohort files whose sampled boards are excluded from testing")
    parser.add_argument("--contrast-month", choices=("2016-12", "2017-02"),
                        help="Independent matched-player test month for the Colab contrastive scorer")
    args = parser.parse_args()
    excluded_boards = set()
    for cohort_file in args.exclude_boards_from:
        for player in json.loads(cohort_file.read_text()):
            for subset in ("train", "styleRows", "test"):
                excluded_boards.update(" ".join(r["fen"].split()[:3]) for r in player.get(subset, []))
    global SEED
    if args.style_study in ("confirmation", "context-confirmation", "colab-confirmation", "width-confirmation"):
        if not args.exclude_accounts:
            parser.error("Confirmation requires the development account exclusions")
        SEED = {"confirmation": "grounded-chess-201604-style-v2/", "context-confirmation": "grounded-chess-201607-context/", "colab-confirmation": "grounded-chess-201610-colab/", "width-confirmation": "grounded-chess-201611-width/"}[args.style_study]
    args.scratch.mkdir(exist_ok=True, parents=True)
    excluded = set()
    if args.training_roster:
        excluded.update(map(int, json.loads(args.training_roster.read_text())))
    for roster in args.old_rosters:
        excluded.update(int(x["playerHash"]) for x in json.loads(roster.read_text())["players"])
    month = {"confirmation": b"2016.04.", "context-confirmation": b"2016.07.", "colab-confirmation": b"2016.10.", "width-confirmation": b"2016.11."}.get(args.style_study, b"2016.01.")
    if args.contrast_month:
        if args.style_study != "width-confirmation" or not args.exclude_accounts:
            parser.error("Contrast samples require the rich profile and cumulative exclusions")
        SEED = "grounded-chess-contrast/" + args.contrast_month + "/"
        month = (args.contrast_month.replace("-", ".") + ".").encode()
    groups, scanned, retained = collect(args.archive, month)
    eligible = [p for p, (a,b) in groups.items() if len(a) >= 30 and len(b) >= 48]
    if args.style_study == "development":
        (args.scratch/"private-excluded.json").write_text(json.dumps(eligible))
    if args.exclude_accounts:
        prior_accounts = set(json.loads(args.exclude_accounts.read_text()))
        if args.contrast_month:
            (args.scratch/"private-excluded.json").write_text(json.dumps(sorted(set(eligible) | prior_accounts)))
        if args.roster_only:
            (args.scratch/"private-excluded.json").write_text(json.dumps(sorted(set(eligible) | prior_accounts)))
            return
        eligible = [p for p in eligible if p not in prior_accounts]
    chosen = []
    for p in sorted(eligible, key=lambda p: order("player", p)):
        result = profile(*groups[p], rich=bool(args.style_study), excluded_boards=excluded_boards)
        if result is not None:
            assert p not in excluded and p % 20 in (1,2) and p % 2000 not in (1,2)
            chosen.append(result)
            if len(chosen) % 32 == 0:
                print(f"Prepared {len(chosen)} profiles", flush=True)
        if len(chosen) == 256:
            break
    chosen.sort(key=lambda v: v[0]["rating"])
    accepted, gaps = [], []
    for a,b in zip(chosen[::2], chosen[1::2]):
        gap = b[0]["rating"]-a[0]["rating"]
        if gap <= 50:
            accepted.extend((a,b))
            gaps.append(gap)
    fits = [g for _, fit, _ in accepted for g in fit]
    tests = [g for _, _, test in accepted for g in test]
    assert len(set(fits)) == len(fits) and len(set(tests)) == len(tests) and set(fits).isdisjoint(tests)
    assert len(accepted) > 40
    (args.scratch/"cohort.json").write_text(json.dumps([row for row,_,_ in accepted], separators=(",", ":")))
    audit = {"archive_games": scanned, "retained_headers": retained, "eligible_header_counts": len(eligible),
             "screened_in":len(chosen), "players":len(accepted),"fit_games":len(fits),"test_games":len(tests),
             "prior_roster_overlap":0 if excluded else None,"game_overlap":0,"pair_rating_gaps":gaps}
    (args.scratch/"cohort-audit.json").write_text(json.dumps(audit))
    print({k:v for k,v in audit.items() if k != "pair_rating_gaps"}, flush=True)


if __name__ == "__main__":
    main()
