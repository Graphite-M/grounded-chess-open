"""Fit a development-only challenge using local chess opportunities. No confirmation months accepted."""

import gzip
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

SEED = 120128
torch.manual_seed(SEED)
WIDTH = 12


def rows(root):
    counts = {}
    output = []
    for g in ["april", "july", "october", "january", "november"]:
        count = 0
        for path in sorted((root / g).glob("pair-*.json.gz")):
            pair = int(path.name.split("-")[1].split(".")[0])
            part = (
                2
                if g == "january"
                else 3
                if g == "november"
                else int(
                    int.from_bytes(
                        hashlib.sha256(f"{SEED}/{g}/{pair}".encode()).digest()[:4],
                        "big",
                    )
                    % 5
                    == 0
                )
            )
            with gzip.open(path, "rt") as src:
                read = json.load(src)
            for row in read:
                if row is not None:
                    output.append((part, row))
                    count += 1
        counts[g] = count
    assert all(counts.values())
    n = len(output)
    d = len(output[0][1]["p"][0][0])
    x = np.zeros((n, 2, WIDTH, d), dtype=np.int16)
    base = np.zeros((n, 2, WIDTH), np.float32)
    meta = []
    for i, (part, r) in enumerate(output):
        width = r["n"]
        x[i, :, :width] = r["p"]
        base[i, :, :width] = np.asarray(r["base"]) / 256
        meta.append((r["y"], width, part, r["release"], r["active"]))
    return (
        torch.from_numpy(x).cuda(),
        torch.from_numpy(base).cuda(),
        torch.tensor(meta, device="cuda"),
        counts,
    )


def run(root, out):
    x, base, m, counts = rows(root)
    y, n, part, released, active = m.T
    fit = torch.where((part == 0) & (y >= 0) & (n > 1))[0]
    vv = torch.where(part == 1)[0]
    jan = torch.where(part == 2)[0]
    nov = torch.where(part == 3)[0]

    def masks(logits, ix):
        return logits.masked_fill(
            torch.arange(WIDTH, device="cuda")[None, None, :] >= n[ix, None, None], -1e6
        )

    class Pattern(nn.Module):
        def __init__(self):
            super().__init__()
            d = x.shape[-1]
            self.linear = nn.Linear(d, 1, bias=False)
            self.middle = nn.Linear(d, 32)
            self.final = nn.Linear(32, 1, bias=False)
            nn.init.zeros_(self.final.weight)
            nn.init.zeros_(self.linear.weight)

        def forward(self, v):
            return (self.linear(v) + self.final(torch.tanh(self.middle(v)))).squeeze(-1)

    def features(ix):
        return (x[ix].float() / 256).clamp(-4, 4)

    @torch.no_grad()
    def measure(net, ix, scale):
        own = peer = prior = wide = eligible = 0
        co = cp = 0.0
        for ii in ix.split(384):
            scores = masks(base[ii] + scale * net(features(ii)), ii)
            pred = scores.argmax(-1)
            target = y[ii]
            own += int((pred[:, 0] == target).sum())
            peer += int((pred[:, 1] == target).sum())
            prior += int((released[ii] == target).sum())
            wide += int((active[ii] == target).sum())
            mask = (target >= 0) & (n[ii] > 1)
            eligible += int(mask.sum())
            lp = (
                scores[mask]
                .log_softmax(-1)
                .gather(-1, target[mask, None, None].expand(-1, 2, 1))
                .sum(0)
            )
            co -= float(lp[0, 0])
            cp -= float(lp[1, 0])
        return {
            "total": len(ix),
            "own": own,
            "peer": peer,
            "released": prior,
            "active": wide,
            "eligible": eligible,
            "ownNll": co / eligible,
            "peerNll": cp / eligible,
        }

    best = None
    trace = []
    for lam in (1.0, 5.0, 12.0):
        torch.manual_seed(SEED)
        net = Pattern().cuda()
        opt = torch.optim.AdamW(net.parameters(), lr=0.0012, weight_decay=0.05)
        for epoch in range(1, 15):
            for ix in fit[torch.randperm(len(fit), device="cuda")].split(256):
                correction = net(F.dropout(features(ix), 0.12, training=True))
                scores = masks(base[ix] + correction, ix)
                target = y[ix, None, None].expand(-1, 2, 1)
                ce = -scores.log_softmax(-1).gather(-1, target).squeeze(-1)
                loss = (
                    ce[:, 0].mean()
                    + lam * F.softplus((ce[:, 0] - ce[:, 1]) / 0.7).mean()
                    + 0.03 * correction.square().mean()
                )
                opt.zero_grad()
                loss.backward()
                torch.nn.utils.clip_grad_norm_(net.parameters(), 1.5)
                opt.step()
            if epoch not in (2, 5, 9, 14):
                continue
            for scale in (0.5, 1.0, 1.5):
                v = measure(net, vv, scale)
                metric = (
                    int(v["own"] > max(v["peer"], v["released"])),
                    2 * (v["peerNll"] - v["ownNll"]) - v["ownNll"],
                )
                info = dict(lam=lam, scale=scale, epoch=epoch, **v)
                trace.append(info)
                if best is None or metric > best:
                    best = metric
                    selected = info
                    params = {
                        k: v.detach().clone() for k, v in net.state_dict().items()
                    }
    net.load_state_dict(params)
    scale = selected["scale"]
    weights = {k: v.tolist() for k, v in params.items()}
    weights["scale"] = scale
    path = out / "pattern-weights.json"
    with path.open("x") as f:
        json.dump(weights, f, allow_nan=False, separators=(",", ":"))
    frozen = hashlib.sha256(path.read_bytes()).hexdigest()
    final = {
        "januaryNarrow": measure(net, jan, scale),
        "novemberWide": measure(net, nov, scale),
    }
    passes = all(
        100 * (v["own"] - v["peer"]) >= v["total"] and v["own"] > v["released"]
        for v in final.values()
    )
    result = {
        "gpu": torch.cuda.get_device_name(),
        "seed": SEED,
        "developmentCounts": counts,
        "validation": selected,
        "development": final,
        "advance": passes,
        "weightsSHA256": frozen,
    }
    (out / "pattern-development.json").write_text(json.dumps(result, indent=2) + "\n")
    print(result, flush=True)


if __name__ == "__main__":
    root, out = map(Path, sys.argv[1:])
    out.mkdir(exist_ok=True, parents=True)
    run(root, out)
