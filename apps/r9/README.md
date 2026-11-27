# LEM Chess Lite R9 · Opponent Twin

A self-contained browser chess app with local R9 search, exact rook-and-queen endgame tables, and move-style profiles. The interface is in Polish.

## Downloads

- [Download the standalone HTML](index.html?raw=1)
- For the complete app and engine source, use **Code → Download ZIP** and open `apps/r9/index.html` after extraction. The archive includes the browser source, the ready R9 source and weights in `engines/r9/`, endgame tables and prebuilt WebAssembly runtime.
- Browse [application source](src/), [the complete R9 engine source and ready weights](../../engines/r9/), [standalone runtime and table files](engine/), [vendored chess.js](vendor/chess.mjs?raw=1), [the Apache-2.0 license](LICENSE), and [license notices](licenses/). Direct files: [core](src/rdzen.ts?raw=1) · [worker](src/worker.ts?raw=1) · [build script](build.py?raw=1).

The HTML contains the board, worker, tables and WebAssembly engine. Save it and open it in a modern browser; it also works offline.

## Try it

Choose the first position and select **Oblicz ruch R9**. Profile A plays **Qf6+**; profile B plays **Qe4**. Both force mate in five against best defence. Choose a legal reply to follow the line. **Pełna partia od początku** returns to the starting position, where you can play a complete game against R9. The PGN import fits a profile locally from one game using moves played with at most eight pieces on the board.

## Optional local referee

The referee is not needed to play. With Python 3 and Stockfish 19 installed, run `python3 sedzia.py` and open the loopback address it prints. Ask R9 to choose its move, then select **Sprawdź ruch Stockfishem 19** to run the separate check. Set `R9_STOCKFISH` to use a specific executable. On macOS, `Sedzia-Stockfish.command` starts the same service. Press Ctrl+C in that terminal to stop it.

## Source and build

- `src/` contains the board, worker, endgame lookup, profile selection and local PGN fitting. The complete R9 engine source and ready-to-use evaluation weights are included in [`../../engines/r9/`](../../engines/r9/). `build.py` bundles the browser sources around the prebuilt runtime; it does not rebuild the Rust engine.
- `engine/r9.wasm` is the prebuilt search runtime used by the offline companion. Its first-party source and weights are provided separately in `../../engines/r9/`.
- `vendor/chess.mjs` is the bundled chess.js dependency.
- `engine/generator.cpp` generates the exact rook and queen tables. To regenerate them, compile with `c++ -O3 -std=c++17 engine/generator.cpp -o /tmp/r9-tables`, then run `/tmp/r9-tables engine/tablice.bin`.
- Rebuild the standalone page with Python 3 and esbuild 0.25.12 on your PATH, or set `ESBUILD` to its executable, then run `python3 build.py`. The checked-in HTML is ready to use.
- `LICENSE` applies Apache-2.0 to the first-party R9 materials described in [`licenses/NOTICE-LEM-R9`](licenses/NOTICE-LEM-R9). Third-party components retain their separate terms. The complete text of `LICENSE` and every file in `licenses/` is embedded in the standalone HTML.
- `licenses/` contains the first-party scope notice plus the retained Hobbes and Akimbo (MIT), chess.js (BSD-2-Clause), and Rust crate notices and license texts.

## Measurements

On 256 sampled supported endings, the original search chose a distance-optimal move in 185 positions; the exact lookup chose one in all 256. Profiles A and B selected different moves on 10 positions, and all 512 profile decisions retained the optimal distance. In a separate sample of 55 moves from nine later human games, both the correct and swapped profile matched 29 moves. This demonstrates style variation at equal theoretical strength; identification of a particular person in these endings remains unconfirmed.

## License and third-party notices

The first-party browser application code and first-party generated R9 artifacts, plus the complete R9 engine source and ready evaluation weights in [`../../engines/r9/`](../../engines/r9/), are licensed under Apache-2.0. See [`LICENSE`](LICENSE) and [`licenses/NOTICE-LEM-R9`](licenses/NOTICE-LEM-R9). Bundled third-party components retain their own terms and notices in `licenses/`; the standalone HTML embeds the complete first-party license and all third-party license files. Keep the applicable notices and license texts when redistributing the companion.
