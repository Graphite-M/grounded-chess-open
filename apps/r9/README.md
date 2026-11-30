# LEM Chess Lite R9 · Opponent Twin

A standalone chess app that runs locally in your browser. Play against R9, compare two style profiles in exact rook and queen endings, or fit a personal style profile from one PGN game.

## Open the demo

- [Download the standalone HTML file](index.html?raw=1), then open the saved file in your browser.
- To download the complete source and engine, choose **Code → Download ZIP** on GitHub. After extracting the archive, open `apps/r9/index.html` in a modern browser. The app also works offline.
- The self-contained HTML includes the chessboard, search worker, endgame tables, and WebAssembly engine.

## Compare the profiles

Choose **Two styles, the same mate distance**, then select **Find R9 move**. Profile A plays **Qf6+** and Profile B plays **Qe4**. Both force checkmate in five moves against best defense. Play a legal reply to explore the line. Choose **Play a full game from the start** to return to the standard opening position and play against R9.

In **Opponent Twin**, choose Profile A, Profile B, or **No style profile**. To fit a personal profile on your device, open **Profile from my game**, paste one PGN game, choose the player’s color, and select **Fit profile on this device**. The fitted profile ranks only moves that preserve the shortest proven mate.

## Optional Stockfish referee

You do not need the referee to play. If you have Python 3 and Stockfish 19 installed, run `python3 sedzia.py` and open the local address it prints. Ask R9 to find a move, then choose **Check move with Stockfish 19** to compare the expected score after each move. Set `R9_STOCKFISH` to select a specific Stockfish executable. On macOS, `Sedzia-Stockfish.command` starts the same service. Stop it with Ctrl+C in that terminal.

## Source and rebuild

- `src/` contains the browser app, engine worker, exact endgame lookup, profile selection, and local PGN fitting.
- [R9 source and ready-to-use weights](../../engines/r9/) are included separately from the standalone runtime.
- `engine/r9.wasm` is the compiled search runtime used by the standalone companion.
- `engine/generator.cpp` generates the exact rook and queen endgame tables. To regenerate them, run `c++ -O3 -std=c++17 engine/generator.cpp -o /tmp/r9-tables`, then `/tmp/r9-tables engine/tablice.bin`.
- Rebuild the standalone page with Python 3 and esbuild 0.25.12 on your PATH, or set `ESBUILD` to its executable. Run `python3 build.py`. The checked-in HTML is ready to open.
- `vendor/chess.mjs` contains the bundled chess.js dependency.
- [License](LICENSE) applies Apache-2.0 to the first-party R9 materials listed in [the R9 notice](licenses/NOTICE-LEM-R9). Third-party components retain their own licenses, recorded in `licenses/`. The standalone page embeds these license notices. Keep them when redistributing it.

## Measurements

On a sample of 256 supported endgame positions, the original search found a fastest-mate move in 185. The exact lookup found one in all 256. Profiles A and B chose different moves in 10 positions. All 512 profile decisions preserved the optimal mate distance.

In a separate sample of 55 moves from nine later human games, both the matching and swapped profiles selected the recorded move 29 times. The result shows that the profiles can vary their choices while preserving proven mate distance. It does not establish that an ending profile identifies a particular player.
