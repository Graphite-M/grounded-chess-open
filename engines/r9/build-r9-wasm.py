#!/usr/bin/env python3
from __future__ import annotations
import argparse
import os
from pathlib import Path
import subprocess
import sys

CANONICAL_HOME = "/build/portable-tool"
CANONICAL_CARGO_HOME = CANONICAL_HOME + "/.cargo"
CANONICAL_RUSTUP_HOME = CANONICAL_HOME + "/.rustup"
CANONICAL_SYSROOT = CANONICAL_RUSTUP_HOME + "/toolchains/stable-aarch64-apple-darwin"
CANONICAL_SOURCE = "/build/r9-source"

def main() -> int:
    bundle = Path(__file__).resolve().parent
    repo = bundle.parents[1]
    crate = bundle / "rebuild/silnik2"
    network = bundle / "rebuild/network/r9.bin"
    runtime = repo / "apps/web/public/r9/lem-chess-lite.wasm"
    parser = argparse.ArgumentParser()
    parser.add_argument("--runtime", type=Path, default=runtime, help="runtime WASM file to compare")
    parser.add_argument("--write-runtime", action="store_true", help="replace the runtime file after exact hash verification")
    parser.add_argument("--fetch", action="store_true", help="fetch only Cargo.lock dependencies before building")
    args = parser.parse_args()
    version = subprocess.run(["rustc", "--version"], check=True, text=True, capture_output=True).stdout.strip()
    if not version.startswith("rustc 1.93.1 "):
        raise SystemExit("Exact R9 reproduction requires rustc 1.93.1.")
    if not network.is_file():
        raise SystemExit("R9 network input is missing.")
    env = os.environ.copy()
    env.pop("RUSTFLAGS", None)
    env.pop("CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS", None)
    home_raw = Path.home().expanduser()
    home_paths = {home_raw.as_posix(), home_raw.resolve().as_posix()}
    source_prefix = crate.resolve().as_posix()
    cargo_raw = Path(env.get("CARGO_HOME", str(home_raw / ".cargo"))).expanduser()
    cargo_paths = {cargo_raw.as_posix(), cargo_raw.resolve().as_posix()}
    rustup_raw = Path(env.get("RUSTUP_HOME", str(home_raw / ".rustup"))).expanduser()
    rustup_paths = {rustup_raw.as_posix(), rustup_raw.resolve().as_posix()}
    sysroot = subprocess.run(["rustc", "--print", "sysroot"], check=True, text=True, capture_output=True).stdout.strip()
    sysroot_paths = {sysroot, Path(sysroot).resolve().as_posix()}
    remap_pairs = (
        [(path, CANONICAL_HOME) for path in home_paths]
        + [(path, CANONICAL_CARGO_HOME) for path in cargo_paths]
        + [(path, CANONICAL_RUSTUP_HOME) for path in rustup_paths]
        + [(path, CANONICAL_SYSROOT) for path in sysroot_paths]
        + [(source_prefix, CANONICAL_SOURCE)]
    )
    remaps = [f"--remap-path-prefix={source}={target}" for source, target in remap_pairs if source]
    rustflags = [
        "-C", "target-feature=+simd128",
        "-C", "link-arg=-zstack-size=8388608",
        "-C", "strip=symbols",
        *remaps,
    ]
    env["CARGO_ENCODED_RUSTFLAGS"] = "\x1f".join(rustflags)
    env["EVALFILE"] = "../network/r9.bin"
    env["SEARCH_EVAL_PERCENT"] = "100"
    cargo = ["cargo"]
    def cargo_run(command: list[str], label: str) -> None:
        result = subprocess.run(command, cwd=crate, env=env, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        if result.returncode:
            diagnostic = result.stdout
            for prefix in sorted(home_paths | cargo_paths | rustup_paths | sysroot_paths | {source_prefix}, key=len, reverse=True):
                diagnostic = diagnostic.replace(prefix, "<LOCAL_PATH>")
            print(diagnostic[-8000:], file=sys.stderr, end="" if diagnostic.endswith("\n") else "\n")
            raise SystemExit(f"Cargo {label} failed with exit code {result.returncode}.")
    if args.fetch:
        cargo_run(cargo + ["fetch", "--locked", "--target", "wasm32-unknown-unknown"], "fetch")
    command = cargo + ["build", "--locked", "--release", "--target", "wasm32-unknown-unknown", "--lib", "--features", "packed-network,wasm-dot"]
    cargo_run(command, "build")
    wasm = crate / "target/wasm32-unknown-unknown/release/lem_chess_lite_2.wasm"
    verify = [sys.executable, str(bundle / "verify-rebuild.py"), str(wasm), "--runtime", str(args.runtime)]
    if args.write_runtime:
        verify.append("--write")
    result = subprocess.run(verify, cwd=repo, env=env, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    if result.returncode:
        raise SystemExit(result.stdout.strip() or "R9 WASM verification failed.")
    print(result.stdout.strip())
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
