# LEM Chess Lite R9 source and rebuild

This folder contains the Rust source and exact evaluation network used by the R9 WebAssembly opponent, plus the generator for its endgame proof table. The main web app loads its R9 runtime files from `apps/web/public/r9/lem-chess-lite.wasm` and `apps/web/public/r9/tablice.bin`; this folder does not duplicate either runtime binary.

The position-evaluation network was trained locally on an Apple GPU with PyTorch’s Metal Performance Shaders (MPS) backend. The training run produced the SHA-256 listed below for the bundled weights. Importing games into the web app fits the player's opening repertoire and style profile while keeping those weights fixed.

## Pinned inputs and outputs

- Rust source and network: pinned by the rebuild hashes below.
- Endgame table generator: verified against the bundled table hash below.
- Network: `rebuild/network/r9.bin`, 1,579,072 bytes, SHA-256 `c3449dd4ecd4f546fa0c5557835169fccd6d31b8b14509366ba08c19f8523e08`.
- Shipped WASM: 1,056,134 bytes, SHA-256 `4fdab637d544868215c8d9d96c6784a4a3c6a2d6ce0c47ec692a66923b492860`.
- Shipped KQK/KRK proof table: 163,840 bytes, SHA-256 `da9935862f1ccf1e2fdb3dc12783a7245ea7837a0ae9734be992cdaf1c0b37e8`.

The selected engine build is the `tree-v4` variant: `packed-network,wasm-dot`, `SEARCH_EVAL_PERCENT=100`, SIMD128, an 8 MiB stack, and stripped symbols. The runtime embeds a packed copy of the network above. This package is build-specific to the `tree-v4` R9 configuration; other engine variants are outside its build scope.

## Rebuild and verify

From the repository root, build the WASM and compare it with the shipped runtime:

```sh
./engines/r9/build-r9-wasm.sh
```

The build requires Rust 1.93.1 and the `wasm32-unknown-unknown` target. Cargo uses the locked dependencies and may fetch missing crates. For a first-time setup, prefetch them with:

```sh
cargo fetch --locked --target wasm32-unknown-unknown --manifest-path engines/r9/rebuild/silnik2/Cargo.toml
```

The build script remaps the current toolchain home, Cargo cache, Rust sysroot, and source directory to fixed build prefixes so local absolute paths do not enter the WASM. I verified the same output from the integrated checkout and a second synthetic checkout under a longer, different source path. The verified toolchain was Rust 1.93.1 on Apple Silicon macOS. The output stays under Cargo's ignored `target/` directory; by default the script does not copy or overwrite the main web app runtime. To intentionally update that runtime after review, use `--write-runtime`. The `--fetch` option fetches only locked dependencies for the WebAssembly target before the build.

Verify the endgame table separately with a C++17 compiler:

```sh
python3 engines/r9/proof-table/verify-table.py
```

This compiles the small first-party generator in a temporary directory, rebuilds the table, and compares it with the one app runtime copy. It keeps no generated duplicate.

## License scope

First-party R9-specific contributions, the trained network, and the endgame table generator are licensed under Apache-2.0. The full text is `licenses/R9-First-Party-Apache-2.0.txt`. The Hobbes 3.0 search implementation remains under Dan Kelsey's MIT license; the preserved Akimbo MIT notice and Rust dependency/toolchain notices remain under their original terms. See [LICENSE-SCOPE.md](LICENSE-SCOPE.md) and the runtime [NOTICE](../../apps/web/public/r9/NOTICE.txt).
