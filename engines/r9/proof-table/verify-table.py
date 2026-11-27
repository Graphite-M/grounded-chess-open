#!/usr/bin/env python3
from __future__ import annotations
import hashlib
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import tempfile

EXPECTED_SIZE = 163_840
EXPECTED_SHA256 = "da9935862f1ccf1e2fdb3dc12783a7245ea7837a0ae9734be992cdaf1c0b37e8"

def main() -> int:
    source_dir = Path(__file__).resolve().parent
    repo = source_dir.parents[2]
    runtime = repo / "apps/web/public/r9/tablice.bin"
    if not runtime.is_file():
        raise SystemExit("R9 endgame table is missing")
    compiler = shlex.split(os.environ.get("CXX", "c++"))
    if not compiler or not shutil.which(compiler[0]):
        raise SystemExit("A C++ compiler is required to verify the R9 endgame table")
    with tempfile.TemporaryDirectory(prefix="r9-table-check-") as directory:
        work = Path(directory)
        executable = work / "generate-r9-table"
        output = work / "tablice.bin"
        subprocess.run(compiler + ["-std=c++17", "-O3", str(source_dir / "generator.cpp"), "-o", str(executable)], check=True)
        subprocess.run([str(executable), str(output)], check=True, stdout=subprocess.DEVNULL)
        generated = output.read_bytes()
    bundled = runtime.read_bytes()
    digest = hashlib.sha256(generated).hexdigest()
    if len(generated) != EXPECTED_SIZE or digest != EXPECTED_SHA256 or generated != bundled:
        raise SystemExit("generated R9 endgame table does not match the bundled table")
    print(f"R9 endgame table verified: {len(generated)} bytes, SHA-256 {digest}")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
