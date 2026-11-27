# Provenance

Some Grounded Chess logic predates the #BuildHybridAI contest period (11–30 November 2026). The author adapted earlier personally developed chess software, including board validation, live position tracking, Stockfish search and UCI handling, game review, spaced-repetition drills, and parts of the browser-extension layout. That earlier software is not included here, and its AI layer is not used by this project.

The contest-period work includes the web app and its Firebase AI Logic integration, the opponent-twin features, the fair-play policy, the Manifest V3 offscreen engine setup, and the Android companion app. Publication history and file dates should not be treated as the creation dates of individual components.

## LEM Chess Lite R9

The web opponent uses a local WebAssembly build of the Hobbes-based search engine and a LEM evaluation network. Grounded Chess integrates the player’s opening book, a side-specific endgame style fit, exact queen and rook endings and an independent Stockfish coach on the main Play board. The engine and model were developed separately and are identified as such in the project notices.

## Third-party notices

Stockfish WebAssembly is distributed under GNU GPL v3 and is kept as a separate worker communicating over UCI. Chess piece artwork, fonts, and other third-party material are listed in [NOTICE](../NOTICE), with the relevant license texts in the repository.
