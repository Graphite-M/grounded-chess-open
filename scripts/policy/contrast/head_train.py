"""Learn an episodic player embedding from the frozen network's query and key activations.

Place colab/train.py beside this file as base_policy.py and contrast/train.py as pair_train.py.
The data directory holds development pair features; raw/<month> holds the head-input export.
"""

import argparse
import gzip
import hashlib
import json
from pathlib import Path

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F
from base_policy import FrozenPolicy
from pair_train import (
    BATCH,
    GROUPS,
    MAX_OPTIONS,
    SEED,
    Examples,
    Ranker,
    masked,
    loss_of,
)

D = 192


def load(path):
    with gzip.open(path, "rt") as f:
        return json.load(f)


def rel_index(uci, black):
    def square(s):
        return (ord(s[0]) - 97 + 8 * (int(s[1]) - 1)) ^ (56 if black else 0)

    return square(uci) * 64 + square(uci[2:])


@torch.no_grad()
def representations(policy, records, indices=None):
    chosen = []
    variances = []
    for start in range(0, len(records), 64):
        batch = records[start : start + 64]
        b, h, e, c = [
            torch.tensor([r[i] for r in batch], device="cuda") for i in range(4)
        ]
        # Force public float32 semantics, including the move softmax.
        q, k = policy.move_heads(b, h, e, c, policy.w["unknown"].expand(len(batch), -1))
        width = max(len(r[4]) for r in batch)
        ids = torch.tensor(
            [r[4] + [0] * (width - len(r[4])) for r in batch], device="cuda"
        )
        mask = (
            torch.arange(width, device="cuda")[None, :]
            < torch.tensor([len(r[4]) for r in batch], device="cuda")[:, None]
        )
        seq = torch.arange(len(batch), device="cuda")[:, None]
        q = q[seq, ids // 64]
        k = k[seq, ids % 64]
        prod = q * k
        f = torch.cat([q, k, prod / 4], -1)
        probs = ((prod.sum(-1) / 8).masked_fill(~mask, -1e8)).softmax(-1)
        mean = (f * probs[:, :, None]).sum(1)
        centered = f - mean[:, None, :]
        var = (centered.square() * probs[:, :, None]).sum(1)
        if indices is None:
            ix = torch.tensor([r[4].index(r[5]) for r in batch], device="cuda")
            selected = centered[seq[:, 0], ix]
            chosen.append(selected.cpu().numpy())
            variances.append(var.cpu().numpy())
        else:
            x = (centered / (var[:, None, :] + 0.15).sqrt()).clamp(-4, 4).cpu().numpy()
            for j, r in enumerate(batch):
                lookup = {m: i for i, m in enumerate(r[4])}
                chosen.append(x[j, [lookup[i] for i in indices[start + j]]])
    if indices is not None:
        return chosen
    return np.concatenate(chosen), np.concatenate(variances)


def profile(policy, records):
    dif, var = representations(policy, records)
    sides = np.asarray([r[6] for r in records], dtype=bool)
    ans = []
    for mask in (np.ones(len(sides), dtype=bool), ~sides, sides):
        n = int(mask.sum())
        if not n:
            ans.append(np.zeros(D, dtype=np.float32))
            continue
        ans.append(dif[mask].sum(0) / ((n + 24) * np.sqrt(var[mask].mean(0) + 0.05)))
    return np.stack(ans)


def encode_features(root, policy, data):
    files = [
        (month, p)
        for month in GROUPS
        for p in sorted((root / month).glob("pair-*.json.gz"))
    ]
    n = len(files) * 96
    moves = np.zeros((n, MAX_OPTIONS, D), dtype=np.int16)
    sides = np.zeros(n, dtype=np.int64)
    profiles = []
    for pair, (month, path) in enumerate(files):
        games = load(path)
        raw = load(root / "raw" / month / path.name)
        for player in range(2):
            first = 48 * player
            recs = raw[player]
            prof = profile(policy, recs["support"])
            profiles.append(prof)
            query = recs["query"]
            aligned = []
            for j, (_, _, _, _, legal, label, black) in enumerate(query):
                target = games[first + j]
                ids = [rel_index(m, black) for m in target["moves"]]
                assert all(m in legal for m in ids)
                if target["y"] >= 0:
                    assert ids[target["y"]] == label
                aligned.append(ids)
                sides[pair * 96 + first + j] = black
            vec = representations(policy, query, aligned)
            for j, v in enumerate(vec):
                moves[pair * 96 + first + j, : len(v)] = np.rint(v * 256).astype(
                    "int16"
                )
        if (pair + 1) % 60 == 0:
            print("Embedded development pairs", pair + 1, len(files), flush=True)
    return (
        torch.from_numpy(np.stack(profiles)).cuda(),
        torch.from_numpy(sides).cuda(),
        torch.from_numpy(moves).cuda(),
    )


class Interaction(nn.Module):
    def __init__(self):
        super().__init__()
        self.player = nn.Linear(2 * D, 24, bias=False)
        self.move = nn.Linear(D, 24, bias=False)
        self.diagonal = nn.Parameter(torch.zeros(2, D))
        nn.init.zeros_(self.player.weight)

    def forward(self, z, x):
        hidden = torch.tanh(self.player(z))
        moves = torch.tanh(self.move(x))
        bilinear = torch.einsum("bph,bkh->bpk", hidden, moves) / 4
        direct = (
            torch.einsum(
                "bpjd,jd,bkd->bpk", z.reshape(len(z), 2, 2, D), self.diagonal, x
            )
            / 12
        )
        return bilinear + direct


def train(root, out):
    torch.manual_seed(SEED + 1)
    torch.backends.cuda.matmul.allow_tf32 = False
    data = Examples(root)
    policy = FrozenPolicy(root)
    profiles, sides, moves = encode_features(root, policy, data)
    valid_player = data.meta[::48, 3] != 0
    assert len(valid_player) == len(profiles)
    mean = profiles[~valid_player].mean(0)
    std = profiles[~valid_player].std(0, unbiased=False).clamp_min(0.025)
    normalized = ((profiles - mean) / std).clamp(-4, 4)
    first = json.loads((root / "run/weights.json").read_text())

    def wt(k):
        return torch.tensor(first[k], device="cuda")

    data.mean = wt("mean")
    data.std = wt("std")
    base_store = []
    for ids in torch.arange(len(data.meta), device="cuda").split(BATCH):
        base, x = data.get(ids)
        correction = x @ wt("linear") + torch.tanh(
            x @ wt("hidden").T + wt("bias")
        ) @ wt("out")
        base_store.append(base + first["scale"] * correction)
    base = torch.cat(base_store)

    def input_for(ids):
        owners = ids // 48
        who = torch.stack([owners, owners ^ 1], 1)
        z = torch.cat([normalized[who, 0], normalized[who, 1 + sides[ids, None]]], -1)
        return z, moves[ids].float() / 256

    @torch.no_grad()
    def validate(model, scale):
        result = np.zeros(7)
        for ids in data.val.split(BATCH):
            y, _, n, *_ = data.meta[ids].T
            qr = masked(base[ids], model(*input_for(ids)), n, scale)
            prior = masked(
                data.x[ids, :, :, :1].squeeze(-1).float() / 256, 0, n
            ).argmax(-1)[:, 0]
            pred = qr.argmax(-1)
            eligible = (y >= 0) & (y < n) & (n > 1)
            loss = loss_of(qr[eligible], y[eligible])
            result += [
                (pred[:, 0] == y).sum().item(),
                (pred[:, 1] == y).sum().item(),
                (prior == y).sum().item(),
                loss[:, 0].sum().item(),
                loss[:, 1].sum().item(),
                int(eligible.sum()),
                len(ids),
            ]
        own, peer, old, ce, foreign, eligible, n = result.tolist()
        return dict(
            own=int(own),
            peer=int(peer),
            released=int(old),
            n=int(n),
            informative=int(eligible),
            ownNll=ce / eligible,
            peerNll=foreign / eligible,
        )

    def merit(v):
        return (
            int(v["own"] > max(v["peer"], v["released"])),
            2 * (v["peerNll"] - v["ownNll"]) - v["ownNll"],
        )

    base_metrics = validate(Interaction().cuda(), 0)
    best = None
    selected = None
    rows = []
    for contrast in (1.0, 4.0, 10.0):
        torch.manual_seed(SEED + 1)
        model = Interaction().cuda()
        opt = torch.optim.AdamW(model.parameters(), lr=0.00065, weight_decay=0.08)
        for epoch in range(1, 13):
            for j in torch.randperm(len(data.ids), device="cuda").split(BATCH):
                ids = data.ids[j]
                z, x = input_for(ids)
                delta = model(
                    F.dropout(z, 0.22, training=True), F.dropout(x, 0.12, training=True)
                )
                scores = masked(base[ids], delta, data.limits[j])
                nll = loss_of(scores, data.meta[ids, 0])
                loss = (
                    nll[:, 0].mean()
                    + contrast * F.softplus((nll[:, 0] - nll[:, 1]) / 0.65).mean()
                    + 0.045 * delta.square().mean()
                )
                opt.zero_grad(set_to_none=True)
                loss.backward()
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1)
                opt.step()
            if epoch not in (1, 3, 6, 12):
                continue
            for scale in (0.25, 0.6, 1.0):
                v = validate(model, scale)
                record = dict(contrast=contrast, epoch=epoch, scale=scale, **v)
                rows.append(record)
                if best is None or merit(v) > best:
                    best = merit(v)
                    selected = record
                    weights = dict(
                        mean=mean.tolist(),
                        std=std.tolist(),
                        player=model.player.weight.tolist(),
                        move=model.move.weight.tolist(),
                        diagonal=model.diagonal.tolist(),
                        scale=scale,
                    )
            print("Head training", contrast, epoch, "complete", flush=True)
    deploy_head = best > merit(base_metrics)
    with (out / "head-weights.json").open("x") as f:
        f.write(json.dumps(weights, separators=(",", ":"), allow_nan=False) + "\n")
    report = dict(
        gpu=torch.cuda.get_device_name(),
        torch=str(torch.__version__),
        seed=SEED + 1,
        validationBase=base_metrics,
        selected=selected,
        useHead=bool(deploy_head),
        development=rows,
        headSHA256=hashlib.sha256((out / "head-weights.json").read_bytes()).hexdigest(),
    )
    (out / "head-training.json").write_text(json.dumps(report, indent=2) + "\n")
    print("Head selected", deploy_head, selected, flush=True)


if __name__ == "__main__":
    args = argparse.ArgumentParser()
    args.add_argument("root", type=Path)
    args.add_argument("out", type=Path)
    a = args.parse_args()
    a.out.mkdir(exist_ok=True, parents=True)
    train(a.root, a.out)
