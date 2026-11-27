"""Export the frozen Colab transformer. The training-player table is private."""
import hashlib
import json
import sys
from pathlib import Path

import torch

checkpoint = Path(sys.argv[1])
expected = "e5fd92ff0fee198f5f275c78711d34923bc84bd0075bc129189f3ee9c13a1e99"
if hashlib.sha256(checkpoint.read_bytes()).hexdigest() != expected:
    raise SystemExit("The supplied file does not match the reviewed checkpoint.")
model = torch.load(checkpoint, map_location="cpu", weights_only=True)
root = Path(__file__).resolve().parents[2] / "apps/web/public/policy"
root.mkdir(exist_ok=True, parents=True)
shapes = {}
with (root / "human-v1.bin").open("wb") as out:
    for key, tensor in model["state_dict"].items():
        if key == "player_embedding.weight":
            key, tensor = "unknown", tensor[0]
        elif key.endswith(".weight") and tensor.ndim == 2 and "embedding" not in key:
            tensor = tensor.T
        array = tensor.contiguous().numpy().astype("<f4", copy=False)
        shapes[key] = list(array.shape)
        out.write(array.tobytes())
(root / "human-v1.json").write_text(json.dumps(shapes, indent=2) + "\n")
