#!/usr/bin/env python3
from __future__ import annotations
import argparse
import hashlib
from pathlib import Path
import sys

WASM_SHA256 = "4fdab637d544868215c8d9d96c6784a4a3c6a2d6ce0c47ec692a66923b492860"
NETWORK_SHA256 = "c3449dd4ecd4f546fa0c5557835169fccd6d31b8b14509366ba08c19f8523e08"
WASM_SIZE = 1_056_134

def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()

def main() -> int:
    bundle = Path(__file__).resolve().parent
    repo = bundle.parents[1]
    parser = argparse.ArgumentParser()
    parser.add_argument("wasm", type=Path)
    parser.add_argument("--runtime", type=Path, default=repo / "apps/web/public/r9/lem-chess-lite.wasm")
    parser.add_argument("--write", action="store_true", help="replace the runtime file after byte-identical verification")
    args = parser.parse_args()
    network = bundle / "rebuild/network/r9.bin"
    if not network.is_file() or sha256(network.read_bytes()) != NETWORK_SHA256:
        raise SystemExit("R9 network hash mismatch")
    data = args.wasm.read_bytes()
    if len(data) != WASM_SIZE or sha256(data) != WASM_SHA256:
        raise SystemExit("R9 WASM hash mismatch")
    if data[:8] != b"\0asm\1\0\0\0":
        raise SystemExit("R9 output is not WebAssembly v1")
    home = str(Path.home()).encode()
    if home and home in data:
        raise SystemExit("host home path remains in the R9 WASM")
    runtime_data = args.runtime.read_bytes() if args.runtime.is_file() else b""
    if runtime_data != data:
        raise SystemExit("built R9 WASM differs from the selected runtime")
    if args.write:
        args.runtime.parent.mkdir(parents=True, exist_ok=True)
        args.runtime.write_bytes(data)
    print(f"R9 WASM verified: {len(data)} bytes, SHA-256 {sha256(data)}")
    print(f"R9 network verified: {network.stat().st_size} bytes, SHA-256 {NETWORK_SHA256}")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
