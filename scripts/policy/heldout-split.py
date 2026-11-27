"""Prepare anonymous, local-only samples from the research converter's chronological 72-byte records.
Usage: python heldout-split.py test-gracze.bin scratch.json
Do not publish the generated file. No model scores or played labels are consulted in sampling.
"""
import hashlib
import json
import re
import struct
import sys
from collections import defaultdict
from pathlib import Path

def pick(items, limit):
    return items if len(items) <= limit else [items[int((i + .5) * len(items) / limit)] for i in range(limit)]

def decode(r):
    white = r[41] & 1
    flip = 0 if white else 56
    def square(s):
        s ^= flip
        return "abcdefgh"[s % 8] + str(1 + s // 8)
    pieces = ".PNBRQKpnbrqk" if white else ".pnbrqkPNBRQK"
    board = [pieces[(r[s//2] >> (4*(s%2))) & 15] for s in range(64)]
    placement = "/".join(re.sub(r"\.+",lambda m:str(len(m[0])), "".join(board[(s^flip)] for s in range(row*8, row*8+8))) for row in reversed(range(8)))
    rights = "".join(c for i,c in enumerate("KQkq" if white else "kqKQ") if r[32] & 1<<i)
    rights = "".join(c for c in "KQkq" if c in rights) or "-"
    ep = ("abcdefgh"[r[33]] + ("6" if white else "3")) if r[33] < 8 else "-"
    ply = int.from_bytes(r[51:53], "little")
    fen = f"{placement} {'w' if white else 'b'} {rights} {ep} 0 {(ply+1)//2}"
    prev = [square(r[i])+square(r[i+1]) for i in [39,37] if r[i]<64]
    uci = square(r[34])+square(r[35])+("  nbrq"[r[36]].strip() if r[36] else "")
    return dict(fen=fen, prev=prev, uci=uci)

data = Path(sys.argv[1]).read_bytes()
assert len(data) % 72 == 0
players = defaultdict(dict)
for offset in range(0,len(data),72):
    r=data[offset:offset+72]
    player, game = struct.unpack_from("<QQ",r,56)
    players[player].setdefault(game,[]).append(r)
splits = []
for player,games in sorted(players.items()):
    ordered = list(games)
    cut = int(.8*len(ordered))
    splits.append((games,ordered[max(0,cut-30):cut],ordered[cut:]))
all_fit_games = {game for _,earlier,_ in splits for game in earlier}
output = []
def eligible(r):
    return sum(bool(b&15)+bool(b>>4) for b in r[:32])>8
def key(r):
    # Ignore the EP file to also exclude transpositions with an uncapturable EP square.
    return r[:33]+bytes([r[41]&1])
for games,earlier,later in splits:
    earlier_rows = [r for g in earlier for r in games[g]]
    known = {key(r) for r in earlier_rows}
    rating = round(sum(int.from_bytes(games[g][0][42:44],"little") for g in earlier)/len(earlier))
    train = [decode(r) for r in pick([r for r in earlier_rows if eligible(r) and int.from_bytes(r[51:53],"little")>=9],24)]
    test = []
    for g in later:
        if g in all_fit_games: continue
        choices = [r for r in games[g] if 25 <= int.from_bytes(r[51:53],"little") <= 60 and eligible(r) and key(r) not in known]
        if choices:
            digest = hashlib.sha256(g.to_bytes(8,"little")).digest()
            test.append(decode(choices[int.from_bytes(digest[:4],"little")%len(choices)]))
    output.append(dict(rating=rating,train=train,test=pick(test,32)))
Path(sys.argv[2]).write_text(json.dumps(output))
print("Players:",len(output),"positions:",sum(len(p['test']) for p in output))
