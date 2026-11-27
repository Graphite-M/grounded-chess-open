# Features

## Play

**Play Agent** lets you choose a practice agent, a built-in historical opponent, or a twin built from imported games. The Twin uses the chosen player’s opening book. R9 searches outside the book. In eligible middlegames a model fitted locally to the imported player can rank R9’s closely scored candidates. It learns how the player chooses between legal alternatives in up to 384 earlier decisions. [Matched-player test](./TWIN-STYLE-V2.md) In supported endgames a fitted profile can change the move while preserving its exact result and mate distance. The level controls choose a practice difficulty. A player’s imported rating describes their games.

**Scout Opponent** summarizes openings and playing tendencies from the selected opponent's imported games or preset profile. Its answer shows whether it came from an on-device model, a cloud model, a saved answer, or the offline coach.

**Live Coach** explains weaker moves using facts calculated from the position and engine analysis. The app assembles the visible lesson from checked facts and a model-selected teaching focus. It offers take-back and retry controls.

**Free Board** provides an analysis board with candidate moves, an expected sequence, and a comparison between moves.

## Review and training

Import or paste a game to review engine grades, key moments, and a study plan. Add selected mistakes to Training for repeated practice. Starter positions and personal drills include hints and spaced repetition.

Accuracy and other measured values appear only when the app has data for them. Missing measurements are left blank instead of being presented as zero.

## Hybrid AI

The drawer provides inference mode controls, on-device model status, answer source, telemetry, route details, Remote Config values, App Check status, and account sync controls. Simulate offline prevents cloud AI requests; the offline coach can still explain checked chess facts.

## Installable web app

The web app precaches its shell, R9 assets and Stockfish assets as an installable PWA. Once loaded, it can open and analyze positions without a network connection. Firebase services and cloud inference still require network access.

## Help tips

Move grades, engine scores, opening-book counts, strength labels, and answer-source badges have accessible explanations on hover, tap, or keyboard focus.
