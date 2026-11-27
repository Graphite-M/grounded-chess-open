"""Rebuild the single-page release from local sources and the pinned R9 WebAssembly core."""
import base64
import json
import os
from pathlib import Path
import subprocess

root = Path(__file__).resolve().parent
esbuild = os.environ.get("ESBUILD", "esbuild")
if subprocess.check_output([esbuild, "--version"], text=True).strip() != "0.25.12":
    raise SystemExit("This release uses esbuild 0.25.12.")

def bundle(entry):
    return subprocess.check_output(
        [esbuild, entry, "--bundle", "--minify", "--target=es2022", "--format=iife", "--platform=browser", "--loader:.bin=binary"],
        cwd=root,
    )

def encode(data):
    return base64.b64encode(data).decode("ascii")

data = json.loads((root / "src/demo.json").read_text(encoding="utf-8"))
data["wasm"] = encode((root / "engine/r9.wasm").read_bytes())
data["worker"] = encode(bundle("src/worker.ts"))
html = (root / "src/page.html").read_text(encoding="utf-8")
html = html.replace("__DATA__", json.dumps(data)).replace("__SCRIPT__", bundle("src/app.mjs").decode("utf-8"))
license_root = root / "licenses"
license_files = [
    root / "LICENSE",
    *sorted(path for path in license_root.rglob("*") if path.is_file()),
]
notices = "\n\n".join(
    f"===== {path.relative_to(root).as_posix()} =====\n"
    + path.read_text(encoding="utf-8").rstrip().replace("</script", "<\\/script")
    for path in license_files
)
html = html.replace(
    "</html>", '<script type="text/plain" id="license-notices">' + notices + "</script></html>"
)
(root / "index.html").write_text(html, encoding="utf-8")
