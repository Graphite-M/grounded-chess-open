"""Train the matched-player move reranker on Google Colab. Input directories contain development pairs only."""

import argparse
import gzip
import hashlib
import json
from pathlib import Path

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

SEED = 20161228
BATCH = 256
EPOCHS = 20
MAX_OPTIONS = 12
GROUPS = ("january", "april", "july", "october", "november")


class Examples:
    def __init__(self, root):
        files = [
            (month, p)
            for month in GROUPS
            for p in sorted((root / month).glob("pair-*.json.gz"))
        ]
        if {m for m, _ in files} != set(GROUPS):
            raise ValueError("Incomplete development data")
        with gzip.open(files[0][1], "rt") as h:
            first = json.load(h)
        dim = len(first[0]["p"][0][0])
        x = np.zeros((96 * len(files), 2, MAX_OPTIONS, dim), dtype=np.int16)
        meta = np.zeros((len(x), 6), dtype=np.int32)
        counts = {"trainPairs": 0, "validationPairs": 0}
        cursor = 0
        for month, file in files:
            with gzip.open(file, "rt") as h:
                rows = json.load(h)
            assert len(rows) == 96
            key = f"{SEED}/{month}/{file.stem}".encode()
            held = (
                month in ("january", "november")
                and any(r["count"] for r in rows)
                and int.from_bytes(hashlib.sha256(key).digest()[:4], "big") % 3 == 0
            )
            counts["validationPairs" if held else "trainPairs"] += 1
            for row in rows:
                k = len(row["moves"])
                values = np.asarray(row["p"], dtype=np.int16)
                assert values.shape == (2, k, dim) and k <= MAX_OPTIONS
                x[cursor, :, :k] = values
                meta[cursor] = [
                    row["y"],
                    k,
                    row["count"],
                    held,
                    GROUPS.index(month),
                    cursor // 96,
                ]
                cursor += 1
        self.x = torch.from_numpy(x).cuda()
        self.meta = torch.from_numpy(meta).long().cuda()
        y, k, short, held, *_ = self.meta.T
        full = torch.where((held == 0) & (y >= 0) & (k > 1))[0]
        subset = torch.where((held == 0) & (y >= 0) & (y < short) & (short > 1))[0]
        self.ids = torch.cat([full, subset, subset, subset])
        self.limits = torch.cat([k[full], short[subset], short[subset], short[subset]])
        self.val = torch.where((held == 1) & (short > 0))[0]
        assert len(self.val) >= 1000 and len(subset) >= 1500
        self.counts = {
            **counts,
            "trainingDecisions": int((held == 0).sum()),
            "validationDecisions": len(self.val),
            "fullLossExamples": len(full),
            "shortlistLossExamples": len(subset),
        }
        self.dim = dim
        # Only earlier development players contribute normalization statistics.
        ss = torch.zeros(dim - 1, device="cuda")
        sq = torch.zeros_like(ss)
        n = 0
        for chunk in full.split(BATCH):
            data = self.x[chunk].float() / 256
            mask = torch.arange(MAX_OPTIONS, device="cuda")[None, :] < k[chunk, None]
            flat = data[:, :, :, 1:][mask[:, None, :].expand(-1, 2, -1)]
            ss += flat.sum(0)
            sq += flat.square().sum(0)
            n += len(flat)
        self.mean = ss / n
        self.std = (sq / n - self.mean.square()).clamp_min(0.0064).sqrt()
        print(self.counts, flush=True)

    def get(self, ids):
        x = self.x[ids].float() / 256
        return x[:, :, :, 0], ((x[:, :, :, 1:] - self.mean) / self.std).clamp(-5, 5)


class Ranker(nn.Module):
    def __init__(self, dim):
        super().__init__()
        self.linear = nn.Linear(dim, 1, bias=False)
        self.hidden = nn.Linear(dim, 32)
        self.out = nn.Linear(32, 1, bias=False)
        nn.init.zeros_(self.linear.weight)
        nn.init.zeros_(self.out.weight)

    def forward(self, x):
        return (self.linear(x) + self.out(torch.tanh(self.hidden(x)))).squeeze(-1)


def masked(base, delta, length, scale=1.0):
    mask = torch.arange(MAX_OPTIONS, device="cuda")[None, :] < length[:, None]
    return (base + scale * delta).masked_fill(~mask[:, None, :], -1e5)


def loss_of(scores, y):
    return (
        -scores.log_softmax(-1)
        .gather(-1, y[:, None, None].expand(-1, 2, 1))
        .squeeze(-1)
    )


@torch.no_grad()
def validation(net, d, scale):
    totals = np.zeros(7)
    for ids in d.val.split(BATCH):
        y, _, length, _, _, _ = d.meta[ids].T
        base, x = d.get(ids)
        values = masked(base, net(x), length, scale)
        pred = values.argmax(-1)
        old = masked(base, 0, length).argmax(-1)[:, 0]
        good = (y >= 0) & (y < length) & (length > 1)
        nll = loss_of(values[good], y[good])
        totals += [
            (pred[:, 0] == y).sum().item(),
            (pred[:, 1] == y).sum().item(),
            (old == y).sum().item(),
            nll[:, 0].sum().item(),
            nll[:, 1].sum().item(),
            int(good.sum()),
            len(ids),
        ]
    own, peer, old, ce, foreign, eligible, n = totals.tolist()
    return {
        "own": int(own),
        "peer": int(peer),
        "released": int(old),
        "n": int(n),
        "informative": int(eligible),
        "ownNll": ce / eligible,
        "peerNll": foreign / eligible,
    }


def train(data, output):
    torch.manual_seed(SEED)
    torch.cuda.manual_seed_all(SEED)
    d = Examples(data)
    rows = []
    best = None
    base_stats = validation(Ranker(d.dim - 1).cuda(), d, 0)
    for strength in (0.8, 3.0, 8.0):
        torch.manual_seed(SEED)
        net = Ranker(d.dim - 1).cuda()
        opt = torch.optim.AdamW(net.parameters(), lr=0.0012, weight_decay=0.035)
        for epoch in range(1, EPOCHS + 1):
            perm = torch.randperm(len(d.ids), device="cuda")
            for j in perm.split(BATCH):
                ids = d.ids[j]
                base, x = d.get(ids)
                delta = net(x)
                scores = masked(base, delta, d.limits[j])
                nll = loss_of(scores, d.meta[ids, 0])
                gap = nll[:, 1] - nll[:, 0]
                loss = (
                    nll[:, 0].mean()
                    + strength * F.softplus(-gap / 0.65).mean()
                    + 0.012 * delta.square().mean()
                )
                opt.zero_grad(set_to_none=True)
                loss.backward()
                torch.nn.utils.clip_grad_norm_(net.parameters(), 2)
                opt.step()
            if epoch not in (2, 5, 10, 20):
                continue
            for scale in (0.5, 1.0, 1.5):
                v = validation(net, d, scale)
                # Prefer positive validation contrasts; among eligible checkpoints select
                # a proper-move likelihood plus paired owner-discrimination objective.
                priority = int(v["own"] > v["peer"] and v["own"] > v["released"])
                merit = -(v["ownNll"] - 2 * (v["peerNll"] - v["ownNll"]))
                record = {
                    "contrastWeight": strength,
                    "epoch": epoch,
                    "scale": scale,
                    **v,
                }
                rows.append(record)
                if best is not None and (priority, merit) <= best[:2]:
                    continue
                best = priority, merit, record
                weight = {
                    "mean": d.mean.tolist(),
                    "std": d.std.tolist(),
                    "linear": net.linear.weight[0].tolist(),
                    "hidden": net.hidden.weight.tolist(),
                    "bias": net.hidden.bias.tolist(),
                    "out": net.out.weight[0].tolist(),
                    "scale": scale,
                }
                selected_weights = weight
            print(
                "contrast weight",
                strength,
                "epoch",
                epoch,
                "validation",
                v["own"],
                v["peer"],
                flush=True,
            )
    with (output / "weights.json").open("x") as h:
        h.write(
            json.dumps(selected_weights, separators=(",", ":"), allow_nan=False) + "\n"
        )
    report = {
        "seed": SEED,
        "gpu": torch.cuda.get_device_name(),
        "torch": str(torch.__version__),
        "data": d.counts,
        "baseline": base_stats,
        "selected": best[2],
        "development": rows,
        "sha256": hashlib.sha256((output / "weights.json").read_bytes()).hexdigest(),
    }
    (output / "training.json").write_text(json.dumps(report, indent=2) + "\n")
    print("Selected", best[2], report["sha256"], flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("data", type=Path)
    p.add_argument("out", type=Path)
    a = p.parse_args()
    a.out.mkdir(exist_ok=True, parents=True)
    if not torch.cuda.is_available():
        raise RuntimeError("A Colab GPU runtime is required")
    train(a.data, a.out)
