# Architecture

Grounded Chess uses engine analysis and chess rules to establish position facts. For live move feedback, Gemini selects a teaching focus and approach, and the app renders the lesson. Scouting reports and study plans use separate prompts and checks.

## Chess analysis

The web app and extension run Stockfish 19 WebAssembly in a worker. `chess.js` validates positions and legal moves. Shared logic in `packages/chess-core` builds move facts, reviews games, creates training drills, imports opponent games, and selects moves for practice agents.

The Live Coach derives a reason from the played move, legal replies, and engine analysis. The model receives checked facts and selects an available teaching focus and approach. The app assembles the displayed lesson from those selections and facts.

On the web Play board, a legal move in the selected Twin’s opening book takes priority. After a book miss the app sends the starting position and played moves to a local R9 worker. Each difficulty requests 100 ms for R9. For a fitted Twin in an eligible middlegame, the worker checks alternatives at equal depth. The Colab network scores them with the player's 64-value vector. New clones also learn a regularized preference adjustment from up to 384 earlier decisions in a separate local worker. The adjustment only reorders R9's shortlist. Saved v1 vectors keep their original behavior. [Implementation and evaluation](./TWIN-STYLE-V2.md) For ordinary difficulty-based play the strongest setting uses the final R9 move. Other practice levels can select a legal candidate from an earlier completed search depth. The Play board also applies a 320 ms minimum reply delay for readability, so visible response time includes more than the engine search. Exact queen-versus-king and rook-versus-king tables preserve the distance to mate while the style profile breaks ties. The Stockfish worker provides a separate evaluation for coaching. Gemini receives checked chess facts.

## Hybrid AI

`packages/hybrid-ai` coordinates Firebase AI Logic requests, on-device inference, cloud fallbacks, time limits, answer checks, saved answers, and the offline coach.

- Live move explanations and training hints can prefer on-device inference when it is available.
- Scouting reports and study plans use the configured cloud model, with on-device inference available when the request fits the app's policy.
- Each feature has its own request deadline and validates the claims it can check. Live Coach renders its lesson from checked facts; long-form answers are checked for supported moves and figures.
- When inference fails or an answer is rejected, the app tries an eligible fallback, then a matching saved answer, then the offline coach.
- Saved answers are keyed by the request facts and model. They are checked again before display.

The Hybrid AI drawer reports the source of an answer and why a fallback was used. Simulate offline prevents cloud AI requests. Firebase Auth, Firestore sync, and Remote Config remain separate network features.

## Firebase services

| Service | Use |
| :--- | :--- |
| AI Logic | On-device and cloud model requests |
| Remote Config | Inference mode, allowed cloud models, and engine budgets |
| App Check | reCAPTCHA for hosted web builds and configured local browser development; debug tokens for explicit or keyless local development and the extension options page; Play Integrity for Android releases |
| Auth and Firestore | Automatic anonymous authentication or an existing session. Firestore syncs saved games, drills, Twins, call counts and cached answers under the current user ID. Shared preset answers are publicly readable. |
| Hosting | Web app and service worker |

Firebase project IDs and credentials are supplied by each developer. No project is selected by this repository. See [Development](./DEVELOPMENT.md) before configuring or deploying Firebase resources.

## Clients and shared packages

```mermaid
flowchart TB
    Web[Web app] --> ChessCore[Chess core]
    Extension[Chrome extension] --> ChessCore
    Web --> R9[R9 opponent worker]
    Web --> HybridAI[Hybrid AI]
    Extension --> HybridAI
    Android[Android app] --> Firebase[Firebase AI Logic and services]
    HybridAI --> Firebase
    ChessCore --> Stockfish[Stockfish WebAssembly worker]
    Firebase --> OnDevice[On-device models]
    Firebase --> Cloud[Cloud models]
```

The web app is in `apps/web`, the Manifest V3 extension in `apps/extension`, and the Android companion app in `apps/android`. Shared chess and AI logic lives in `packages/chess-core` and `packages/hybrid-ai`.
