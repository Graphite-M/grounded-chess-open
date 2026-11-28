"""Train a player-conditioning adapter on a Colab GPU. Inputs are the released
human-v1 binary/shape manifest and the private training export from pack.mjs.
Run: python train.py --data train.json.gz --policy . --out run/
"""
import argparse
import gzip
import hashlib
import json
import math
from pathlib import Path

import torch
from torch import nn
from torch.nn import functional as F

SEED = 20161028
DEVICE = "cuda"
BATCH = 48
STEPS = 6
MAX_SHIFT = 0.85


class FrozenPolicy:
    """Use the exact transposed linear weights exported for the browser."""
    def __init__(self, folder):
        shapes = json.loads((folder / "human-v1.json").read_text())
        flat = torch.frombuffer(bytearray((folder / "human-v1.bin").read_bytes()), dtype=torch.float32)
        self.w = {}
        start = 0
        for name, shape in shapes.items():
            n = math.prod(shape)
            self.w[name] = flat[start:start+n].reshape(shape).to(DEVICE)
            start += n
        assert start == flat.numel()

    def linear(self, x, name):
        return F.linear(x, self.w[name+".weight"].T, self.w[name+".bias"])

    def norm(self, x, name):
        return F.layer_norm(x, (160,), self.w[name+".weight"], self.w[name+".bias"])

    def move_heads(self, board, history, ep, context, vector):
        w = self.w
        x = w["piece_embedding.weight"][board] + w["square_embedding.weight"]
        x = x + w["history_embedding.weight"][history] + w["ep_embedding.weight"][ep]
        c = self.linear(F.gelu(self.linear(context, "context_mlp.0")), "context_mlp.2")
        x = x + (c + self.linear(vector, "player_projection"))[:, None, :]
        for i in range(6):
            b = "blocks." + str(i) + "."
            q,k,v = self.linear(self.norm(x,b+"norm1"),b+"qkv").reshape(-1,64,3,4,40).permute(2,0,3,1,4).unbind()
            a = F.scaled_dot_product_attention(q,k,v).transpose(1,2).reshape(-1,64,160)
            x = x + self.linear(a,b+"proj")
            x = x + self.linear(F.gelu(self.linear(self.norm(x,b+"norm2"),b+"fc1")),b+"fc2")
        x = self.norm(x, "final_norm")
        return self.linear(x, "query"), self.linear(x, "key")

    def __call__(self, board, history, ep, context, vector):
        q,k = self.move_heads(board,history,ep,context,vector)
        return (q @ k.transpose(1,2)).flatten(1) / 8


class Examples:
    def __init__(self, file):
        with gzip.open(file,"rt") as stream:
            data = json.load(stream)
        players = data["players"]
        self.vectors = torch.tensor([p["vector"] for p in players], device=DEVICE)
        raw = torch.tensor([p["descriptor"] for p in players], device=DEVICE)
        # Separate whole pairs, so neither a validation owner nor their partner trains the adapter.
        pairs = list(range(len(players)//2))
        g = torch.Generator().manual_seed(SEED)
        held = set(torch.randperm(len(pairs), generator=g)[:len(pairs)//5].tolist())
        is_train = torch.tensor([i//2 not in held for i in range(len(players))], device=DEVICE)
        self.mean = raw[is_train].mean(0)
        self.std = raw[is_train].std(0,unbiased=False).clamp_min(.03)
        self.desc = ((raw-self.mean)/self.std).clamp(-4,4)
        samples = data["samples"]
        self.owner, *board_input = [torch.tensor([r[i] for r in samples],device=DEVICE)
                                    for i in (0,1,2,3,4)]
        self.board_input = board_input
        self.train = torch.where(is_train[self.owner])[0]
        self.valid = torch.where(~is_train[self.owner])[0]
        width = max(len(r[5]) for r in samples)
        def pad(values, fill):
            return values + [fill] * (width-len(values))
        self.moves = torch.tensor([pad(r[5],0) for r in samples],device=DEVICE)
        self.mask = torch.arange(width,device=DEVICE)[None,:] < torch.tensor([len(r[5]) for r in samples],device=DEVICE)[:,None]
        self.offset = torch.tensor([[pad(values,0) for values in r[6]] for r in samples],device=DEVICE)
        self.y = torch.tensor([r[7] for r in samples],device=DEVICE)
        self.players = len(players)
        self.train_players = int(is_train.sum())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data",type=Path,required=True)
    parser.add_argument("--policy",type=Path,required=True)
    parser.add_argument("--out",type=Path,required=True)
    args = parser.parse_args()
    args.out.mkdir(exist_ok=True,parents=True)
    torch.manual_seed(SEED)
    policy = FrozenPolicy(args.policy)
    data = Examples(args.data)
    net = nn.Sequential(nn.Linear(data.desc.shape[1],32),nn.Tanh(),nn.Linear(32,64),nn.Tanh()).cuda()
    nn.init.zeros_(net[2].weight)
    nn.init.zeros_(net[2].bias)
    opt = torch.optim.AdamW(net.parameters(),lr=.0015,weight_decay=.03)
    scaler = torch.amp.GradScaler("cuda",init_scale=256)
    def batch(ids, fraction):
        owners = data.owner[ids]
        pair = torch.cat([owners,owners ^ 1])
        delta = net(data.desc[pair]) * (MAX_SHIFT*fraction)
        inputs = [arg[ids].repeat(2,1) for arg in data.board_input]
        with torch.autocast(DEVICE,dtype=torch.float16):
            logits = policy(*inputs, data.vectors[pair]+delta)
        own,peer = logits.gather(1,data.moves[ids].repeat(2,1)).float().chunk(2)
        mask,y = data.mask[ids], data.y[ids,None]
        nll = []
        hits = []
        for j,values in enumerate((own,peer)):
            scores = (values + data.offset[ids,j]).masked_fill(~mask,-1e6)
            nll.append(-scores.log_softmax(-1).gather(1,y).squeeze(1))
            hits.append((scores.argmax(1,keepdim=True)==y).sum())
        gap = nll[1] - nll[0]
        primary = nll[0].mean() + .8 * F.softplus(-gap/.7).mean()
        return primary + .025*delta.square().mean(), primary.detach(), hits

    @torch.no_grad()
    def validate(fraction):
        losses, hits = 0., [0,0]
        for ids in data.valid.split(BATCH):
            _,loss,h = batch(ids,fraction)
            losses += float(loss)*len(ids)
            for i in (0,1): hits[i] += int(h[i])
        return {"objective":losses/len(data.valid),"own":hits[0],"peer":hits[1]}

    best = None
    trace = []
    baseline = validate(0)
    print("validation baseline", baseline,flush=True)
    for epoch in range(1,STEPS+1):
        order = data.train[torch.randperm(len(data.train),device=DEVICE)]
        for ids in order.split(BATCH):
            opt.zero_grad(set_to_none=True)
            loss,_,_ = batch(ids,1)
            scaler.scale(loss).backward()
            scaler.unscale_(opt)
            nn.utils.clip_grad_norm_(net.parameters(),1)
            scaler.step(opt)
            scaler.update()
        print("epoch",epoch,"completed",flush=True)
        if epoch not in (1,3,6): continue
        for frac in (.5,1.):
            stats = validate(frac)
            entry = {"epoch":epoch,"fraction":frac,**stats}
            trace.append(entry)
            print(entry,flush=True)
            if best is not None and stats["objective"] >= best["objective"]: continue
            best = entry
            export = {"mean":data.mean.tolist(),"std":data.std.tolist(),"scale":MAX_SHIFT*frac,
                      "w1":net[0].weight.tolist(),"b1":net[0].bias.tolist(),
                      "w2":net[2].weight.tolist(),"b2":net[2].bias.tolist()}
            (args.out/"adapter.json").write_text(json.dumps(export,separators=(",",":"),allow_nan=False)+"\n")
    info = {"gpu":torch.cuda.get_device_name(),"torch":str(torch.__version__),"seed":SEED,
            "trainingPlayers":data.train_players,"validationPlayers":data.players-data.train_players,
            "trainingExamples":len(data.train),"validationExamples":len(data.valid),
            "validationBaseline":baseline,"candidates":trace,"selected":best,
            "policySHA256":hashlib.sha256((args.policy/"human-v1.bin").read_bytes()).hexdigest(),
            "adapterSHA256":hashlib.sha256((args.out/"adapter.json").read_bytes()).hexdigest()}
    (args.out/"training.json").write_text(json.dumps(info,indent=2)+"\n")
    print("complete",info["adapterSHA256"],flush=True)

if __name__ == "__main__":
    main()
