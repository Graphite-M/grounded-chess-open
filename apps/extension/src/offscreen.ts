import { Chess } from "chess.js";
import {
  automaticOutcome,
  buildTriptychSteps,
  classifyMove,
  extractGroundedFacts,
  formatScore,
  hashPosition,
  isTerminalResult,
  placementOf,
  PositionTracker,
  resolveLiveAssistPolicy,
  UciEngineController,
  uciOf,
  type AnalysisResult,
  type BoardSnapshot,
  type SpeedProfileId,
  type TrainingExercise,
  type WorkerLike,
} from "@grounded-chess/chess-core";
import {
  checkChromeNanoStatus,
  getChromeLanguageModelAPI,
  GroundedSyncStore,
  HybridChessCoach,
  initGroundedFirebase,
  SyncStoreAiAnswerCache,
  readFirebaseConfigFromEnv,
  warmUpOnDeviceModel,
  type AppCheckTokenCheck,
  type CoachModeOverride,
  type GroundedFirebaseServices,
} from "@grounded-chess/hybrid-ai";
import {
  buildBlockedPolicyView,
  DEFAULT_MODE_OVERRIDE,
  DEFAULT_SPEED_PROFILE,
  INITIAL_RUNTIME_STATUS,
  onDeviceModelUsable,
  resolveExtensionAnswerRoute,
  type BackgroundToOffscreenMessage,
  type ExtensionAppCheckState,
  type OffscreenRuntimeStatus,
  type OffscreenSettingsResponse,
  type OffscreenToBackgroundMessage,
  type OverlayView,
} from "./protocol.js";

interface UserRecommendationMemo {
  fen: string;
  color: "w" | "b";
  analysis: AnalysisResult;
  gameTitle: string;
}

let speedProfile: SpeedProfileId = DEFAULT_SPEED_PROFILE;
let modeOverride: CoachModeOverride = DEFAULT_MODE_OVERRIDE;

let engine: UciEngineController | null = null;
let engineInitPromise: Promise<UciEngineController> | null = null;
let servicesPromise: Promise<GroundedFirebaseServices> | null = null;
let services: GroundedFirebaseServices | null = null;
let coach: HybridChessCoach | null = null;
let syncStore: GroundedSyncStore | null = null;
/** Result of the first App Check token exchange, once known. */
let appCheckCheck: AppCheckTokenCheck | null = null;

const tracker = new PositionTracker();
let activeAbort: AbortController | null = null;
let lastAnalyzedKey = "";
let lastTabId: number | null = null;
interface SnapshotPayload {
  tabId: number;
  snapshot: BoardSnapshot | null;
  error?: string;
  path: string;
  seq: number;
  gameOver: boolean;
  reviewRequested: boolean;
}

let lastSnapshotPayload: SnapshotPayload | null = null;
let lastUserRec: UserRecommendationMemo | null = null;
const recordedMistakeKeys = new Set<string>();

let runtimeStatus: OffscreenRuntimeStatus = { ...INITIAL_RUNTIME_STATUS };

function postToBackground(message: OffscreenToBackgroundMessage): void {
  void chrome.runtime.sendMessage(message).catch(() => {
    // Background worker may wake on demand; ignore transient disconnect.
  });
}

function broadcastRuntimeStatus(): void {
  postToBackground({
    type: "OFFSCREEN_RUNTIME_STATUS",
    status: {
      ...runtimeStatus,
      telemetrySummary: coach
        ? coach.getTelemetrySummary()
        : runtimeStatus.telemetrySummary,
    },
  });
}

function sendOverlay(tabId: number, view: OverlayView): void {
  postToBackground({
    type: "OFFSCREEN_OVERLAY_UPDATE",
    tabId,
    view,
  });
}

function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" ||
      error.message.toLowerCase().includes("cancel") ||
      error.message.toLowerCase().includes("abort"))
  );
}

/**
 * The App Check debug token the tester saved in the options page. Offscreen
 * documents cannot use chrome.storage, so the background hands it over.
 */
async function requestAppCheckDebugToken(): Promise<string | null> {
  try {
    const message: OffscreenToBackgroundMessage = { type: "OFFSCREEN_GET_SETTINGS" };
    const res = (await chrome.runtime.sendMessage(message)) as
      | OffscreenSettingsResponse
      | undefined;
    return res?.ok && typeof res.appCheckDebugToken === "string"
      ? res.appCheckDebugToken
      : null;
  } catch {
    return null;
  }
}

function appCheckStateFor(
  initialized: GroundedFirebaseServices,
  check: AppCheckTokenCheck | null,
): { appCheckState: ExtensionAppCheckState; appCheckDetail: string | null } {
  if (!initialized.configured) return { appCheckState: "off", appCheckDetail: null };
  if (initialized.appCheckMode !== "debug_token") {
    return { appCheckState: "no_token", appCheckDetail: initialized.appCheckDetail };
  }
  if (check === null) return { appCheckState: "checking", appCheckDetail: null };
  if (check.state === "rejected") {
    return { appCheckState: "rejected", appCheckDetail: check.reason };
  }
  return { appCheckState: "accepted", appCheckDetail: null };
}

async function ensureServices(): Promise<GroundedFirebaseServices> {
  if (services) return services;
  if (!servicesPromise) {
    servicesPromise = (async () => {
      // The token comes only from the options page; the bundle carries none.
      const appCheckDebugToken = await requestAppCheckDebugToken();
      const initialized = await initGroundedFirebase(
        { ...readFirebaseConfigFromEnv(), appCheckDebugToken: appCheckDebugToken ?? undefined },
        { isExtension: true },
      );
      services = initialized;
      void initialized.firstAppCheckToken.then((check) => {
        appCheckCheck = check;
        runtimeStatus = { ...runtimeStatus, ...appCheckStateFor(initialized, check) };
        broadcastRuntimeStatus();
      });

      // Detect at runtime whether Chrome exposes Gemini Nano in this offscreen
      // document; without it the coach asks the cloud (or the offline coach).
      coach = new HybridChessCoach({
        ai: initialized.ai,
        policy: initialized.policy,
        modeOverride,
        cloudReadiness: initialized.checkAppCheckToken,
        onDeviceApiAvailable: () => getChromeLanguageModelAPI() !== null,
        // Saved answers (this account's and the shared demo answers), shown
        // labelled as saved when no model answers.
        answerCache: new SyncStoreAiAnswerCache(() => syncStore),
      });

      coach.getTelemetryLog().subscribe((entries, summary) => {
        runtimeStatus = {
          ...runtimeStatus,
          telemetrySummary: summary,
        };
        broadcastRuntimeStatus();
      });

      syncStore = new GroundedSyncStore({
        db: initialized.db,
        auth: initialized.auth,
        platform: "extension",
      });
      const syncInfo = await syncStore.init();
      const existingExercises = await syncStore.listExercises().catch(() => []);
      const deviceStatus = await checkChromeNanoStatus();

      const onDeviceApiPresent = getChromeLanguageModelAPI() !== null;
      runtimeStatus = {
        ...runtimeStatus,
        onDeviceApiPresent,
        answerRoute: resolveExtensionAnswerRoute(
          onDeviceModelUsable(onDeviceApiPresent, deviceStatus.availability),
          initialized.configured,
        ),
        deviceStatus,
        firebaseConfigured: initialized.configured,
        appCheckMode: initialized.appCheckMode,
        ...appCheckStateFor(initialized, appCheckCheck),
        syncMode: syncInfo.mode,
        syncUid: syncInfo.uid,
        savedMistakesCount: existingExercises.filter(
          (ex) => ex.source === "game_mistake",
        ).length,
        policyMode: initialized.policy.hybridInferenceMode,
        policySource: initialized.policy.source,
      };
      broadcastRuntimeStatus();
      return initialized;
    })();
  }
  return servicesPromise;
}

async function ensureEngine(): Promise<UciEngineController> {
  if (engine?.ready) return engine;
  if (engineInitPromise) return engineInitPromise;

  runtimeStatus = {
    ...runtimeStatus,
    engineState: "loading",
    engineDetail: "Loading Stockfish 19 WASM…",
  };
  broadcastRuntimeStatus();

  engineInitPromise = (async () => {
    try {
      const workerUrl = chrome.runtime.getURL(
        "stockfish/stockfish-19-lite-single.js",
      );
      const worker = new Worker(workerUrl);
      const controller = new UciEngineController(
        worker as unknown as WorkerLike,
      );
      await controller.init(20_000);
      engine = controller;
      runtimeStatus = {
        ...runtimeStatus,
        engineState: "ready",
        engineDetail: "Stockfish 19 WASM · Ready",
      };
      broadcastRuntimeStatus();
      return controller;
    } catch (error) {
      engineInitPromise = null;
      engine?.terminate();
      engine = null;
      runtimeStatus = {
        ...runtimeStatus,
        engineState: "error",
        engineDetail:
          error instanceof Error ? error.message : "Failed to start Stockfish",
      };
      broadcastRuntimeStatus();
      throw error;
    }
  })();

  return engineInitPromise;
}

async function detectAndSaveLiveMistake(
  currentBoard: Chess,
  uciEngine: UciEngineController,
): Promise<void> {
  const memo = lastUserRec;
  if (!memo || !syncStore) return;
  if (currentBoard.turn() === memo.color) return;

  // Check if currentBoard is exactly 1 legal ply after memo.fen
  const prevBoard = new Chess(memo.fen);
  const currentPlacement = placementOf(currentBoard.fen());
  const matched = prevBoard
    .moves({ verbose: true })
    .filter((move) => {
      prevBoard.move(move);
      const matches = placementOf(prevBoard.fen()) === currentPlacement;
      prevBoard.undo();
      return matches;
    });

  if (matched.length !== 1) return;
  const played = matched[0];
  const playedUci = uciOf(played);
  lastUserRec = null;

  if (playedUci === memo.analysis.bestMove.uci) return;

  const mistakeKey = `${hashPosition(memo.fen)}:${playedUci}`;
  if (recordedMistakeKeys.has(mistakeKey)) return;

  // Check if played move was already evaluated in MultiPV candidates
  const knownCandidate = memo.analysis.candidates.find(
    (c) => c.uci === playedUci,
  );
  let afterScore = knownCandidate?.score ?? null;

  if (!afterScore && currentBoard.moves().length > 0) {
    try {
      const quick = await uciEngine.analyze({
        fen: currentBoard.fen(),
        movetimeMs: 180,
        multiPv: 1,
      });
      afterScore = quick.bestMove.score;
    } catch {
      return;
    }
  }
  if (!afterScore) return;

  const verdict = classifyMove(
    memo.analysis.bestMove.score,
    afterScore,
    memo.color,
    false,
  );

  if (
    verdict.classification !== "mistake" &&
    verdict.classification !== "blunder" &&
    verdict.cpLoss < 120
  ) {
    return;
  }

  recordedMistakeKeys.add(mistakeKey);
  const exercise: TrainingExercise = {
    id: `ext-${hashPosition(memo.fen).slice(0, 10)}-${playedUci}`,
    fen: memo.fen,
    sideToMove: memo.color,
    solutionUci: memo.analysis.bestMove.uci,
    solutionSan: memo.analysis.bestMove.san,
    altSolutionsUci: memo.analysis.candidates
      .slice(1)
      .filter((c) => {
        if (
          c.score.type === "cp" &&
          memo.analysis.bestMove.score.type === "cp"
        ) {
          return Math.abs(c.score.value - memo.analysis.bestMove.score.value) <= 35;
        }
        return false;
      })
      .map((c) => c.uci),
    theme:
      verdict.classification === "blunder"
        ? "Live Game Blunder"
        : "Live Game Mistake",
    source: "game_mistake",
    gameTitle: memo.gameTitle,
    evalGainCp: verdict.cpLoss,
    dueAt: Date.now(),
    intervalIndex: 0,
    attempts: 0,
    solved: 0,
  };

  try {
    await syncStore.saveExercise(exercise);
    runtimeStatus = {
      ...runtimeStatus,
      savedMistakesCount: runtimeStatus.savedMistakesCount + 1,
    };
    broadcastRuntimeStatus();
  } catch {
    // Offline-safe: local storage already updated inside GroundedSyncStore.
  }
}

/** Cancels every in-flight engine search and coach call and forgets game state. */
function stopAllWork(): void {
  activeAbort?.abort();
  activeAbort = null;
  lastAnalyzedKey = "";
  lastUserRec = null;
}

async function handleSnapshot(
  payload: SnapshotPayload,
  forceReanalyze = false,
): Promise<void> {
  const { tabId, snapshot, error, path, seq, reviewRequested } = payload;
  lastTabId = tabId;

  // Fair play (https://www.chess.com/legal/fair-play): recompute the policy here
  // too. When a board snapshot is present, only its own DOM result counts as
  // game-over evidence.
  const gameOver = snapshot
    ? isTerminalResult(snapshot.metadata.result)
    : payload.gameOver;
  const policy = resolveLiveAssistPolicy(path, { gameOver, reviewRequested });

  if (!policy.allowed) {
    stopAllWork();
    lastSnapshotPayload = null;
    sendOverlay(
      tabId,
      buildBlockedPolicyView(policy, path, speedProfile, modeOverride),
    );
    return;
  }

  if (!snapshot) {
    activeAbort?.abort();
    lastAnalyzedKey = "";
    sendOverlay(tabId, {
      key: `unavailable:${seq}`,
      status: "unavailable",
      orientation: "w",
      speedProfile,
      modeOverride,
      message: error ?? "No active board found.",
    });
    return;
  }

  lastSnapshotPayload = payload;

  // A finished game against the computer just shows the result. In review and
  // analysis modes the position on the board (any move of the game) is analysed.
  if (policy.turnGated && isTerminalResult(snapshot.metadata.result)) {
    stopAllWork();
    sendOverlay(tabId, {
      key: `terminal:${snapshot.placement}:${snapshot.metadata.result}`,
      status: "terminal",
      orientation: snapshot.orientation,
      speedProfile,
      modeOverride,
      terminalLabel: snapshot.metadata.result,
    });
    return;
  }

  let board: Chess;
  try {
    board = tracker.accept(snapshot);
  } catch {
    // A new game or jump may have occurred; reset tracker and retry once.
    tracker.reset();
    try {
      board = tracker.accept(snapshot);
    } catch (retryErr) {
      activeAbort?.abort();
      lastAnalyzedKey = "";
      sendOverlay(tabId, {
        key: `needs-sync:${snapshot.placement}`,
        status: "needs-sync",
        orientation: snapshot.orientation,
        speedProfile,
        modeOverride,
        message:
          retryErr instanceof Error
            ? retryErr.message
            : "Waiting for full move history.",
        canRetry: true,
      });
      return;
    }
  }

  const outcome = automaticOutcome(board);
  if (outcome) {
    activeAbort?.abort();
    lastAnalyzedKey = "";
    sendOverlay(tabId, {
      key: `outcome:${board.fen()}`,
      status: "terminal",
      orientation: snapshot.orientation,
      speedProfile,
      modeOverride,
      terminalLabel: `${outcome.result} · ${outcome.label}`,
    });
    return;
  }

  const fen = board.fen();
  const analysisKey = `${fen}|${snapshot.orientation}|${policy.kind}|${policy.mode}|${speedProfile}|${modeOverride}`;
  if (!forceReanalyze && analysisKey === lastAnalyzedKey) {
    return;
  }
  lastAnalyzedKey = analysisKey;

  // Cancel any in-flight search or AI call cleanly.
  activeAbort?.abort();
  const controller = new AbortController();
  activeAbort = controller;
  const { signal } = controller;

  await ensureServices();

  // Against the computer, analyse only on the user's turn and check the move
  // they just played for a mistake worth saving as a drill.
  if (policy.turnGated && board.turn() !== snapshot.orientation) {
    sendOverlay(tabId, {
      key: `opp:${fen}`,
      status: "opponent-turn",
      orientation: snapshot.orientation,
      turn: board.turn(),
      speedProfile,
      modeOverride,
      savedMistakesCount: runtimeStatus.savedMistakesCount,
    });
    if (policy.trackLiveMistakes && engine?.ready && lastUserRec) {
      void detectAndSaveLiveMistake(board, engine);
    }
    return;
  }

  // User's turn against the computer, analysis board, or post-game review.
  sendOverlay(tabId, {
    key: `thinking:${fen}`,
    status: "thinking",
    orientation: snapshot.orientation,
    turn: board.turn(),
    speedProfile,
    modeOverride,
    message: "Finding best move…",
  });

  let uciEngine: UciEngineController;
  try {
    uciEngine = await ensureEngine();
  } catch (engineErr) {
    if (signal.aborted) return;
    lastAnalyzedKey = "";
    sendOverlay(tabId, {
      key: `engine-err:${fen}`,
      status: "unavailable",
      orientation: snapshot.orientation,
      speedProfile,
      modeOverride,
      message:
        engineErr instanceof Error
          ? engineErr.message
          : "Stockfish WASM failed to initialize.",
      canRetry: true,
    });
    return;
  }

  if (signal.aborted) return;

  let analysis: AnalysisResult;
  try {
    analysis = await uciEngine.runAdaptiveAnalysis(fen, {
      profile: speedProfile,
      signal,
    });
  } catch (err) {
    if (signal.aborted || isAbortError(err)) return;
    lastAnalyzedKey = "";
    sendOverlay(tabId, {
      key: `analysis-err:${fen}`,
      status: "unavailable",
      orientation: snapshot.orientation,
      speedProfile,
      modeOverride,
      message: err instanceof Error ? err.message : "Engine analysis failed.",
      canRetry: true,
    });
    return;
  }

  if (signal.aborted) return;

  const steps = buildTriptychSteps(fen, analysis.bestMove.pvUci);
  const facts = extractGroundedFacts(fen, analysis);
  const evalDisplay = formatScore(analysis.bestMove.score);
  const positionKey = `${hashPosition(fen)}:${speedProfile}`;

  // Remember this recommendation so a mistake on the next move becomes a drill.
  if (policy.trackLiveMistakes) {
    const gameLabel = snapshot.metadata.gameId
      ? `Chess.com #${snapshot.metadata.gameId}`
      : "Chess.com vs computer";
    lastUserRec = {
      fen,
      color: board.turn(),
      analysis,
      gameTitle: gameLabel,
    };
  }

  const baseReadyView: OverlayView = {
    key: positionKey,
    status: "ready",
    orientation: snapshot.orientation,
    turn: board.turn(),
    speedProfile,
    modeOverride,
    bestMove: {
      san: analysis.bestMove.san,
      uci: analysis.bestMove.uci,
      from: analysis.bestMove.from,
      to: analysis.bestMove.to,
      evalDisplay,
      depth: analysis.depth,
      elapsedMs: analysis.elapsedMs,
    },
    steps,
    facts,
    coachPending: true,
    savedMistakesCount: runtimeStatus.savedMistakesCount,
  };

  // Push Triptych immediately while Hybrid AI Coach generates the grounded explanation!
  sendOverlay(tabId, baseReadyView);

  if (!coach || signal.aborted) return;

  try {
    const coachResult = await coach.explainMove({
      fen,
      sideToMove: board.turn(),
      bestMoveSan: analysis.bestMove.san,
      bestMoveUci: analysis.bestMove.uci,
      evalDisplay,
      bestScore: analysis.bestMove.score,
      pvSan: analysis.bestMove.pvSan,
      facts,
      secondBestSan: analysis.candidates[1]?.san,
      secondBestScore: analysis.candidates[1]?.score,
      signal,
    });

    if (signal.aborted) return;

    sendOverlay(tabId, {
      ...baseReadyView,
      coachPending: false,
      coach: {
        headline: coachResult.headline,
        explanation: coachResult.explanation,
        tacticalPlan: coachResult.tacticalPlan,
        inferenceSource: coachResult.inferenceSource,
        modelId: coachResult.modelId,
        modelLabel: coachResult.modelLabel,
        savedAnswer: coachResult.savedAnswer,
        latencyMs: coachResult.latencyMs,
        groundedPassed: coachResult.groundedCheck.passed,
        flaggedMoves:
          coachResult.rejectedModelAnswer?.flaggedMoves ??
          coachResult.groundedCheck.flaggedMoves,
        rejectedModelAnswer: coachResult.rejectedModelAnswer !== undefined,
        fallbackReason: coachResult.fallbackReason,
      },
    });

    // Fire-and-forget telemetry sync to Firestore / local store.
    if (syncStore) {
      void syncStore
        .syncTelemetry(coach.getTelemetrySummary())
        .catch(() => undefined);
    }
  } catch (err) {
    if (signal.aborted || isAbortError(err)) return;
    sendOverlay(tabId, {
      ...baseReadyView,
      coachPending: false,
    });
  }
}

/**
 * The offscreen document never has a user click, so it cannot start a model
 * download; warmUpOnDeviceModel refuses one without activation. Downloads start
 * from the popup's Warm up button, which runs in the click.
 */
async function handleWarmUpNano(): Promise<OffscreenRuntimeStatus> {
  await ensureServices();
  runtimeStatus = {
    ...runtimeStatus,
    warmingUp: true,
    warmUpProgress: 0,
  };
  broadcastRuntimeStatus();

  try {
    const updated = await warmUpOnDeviceModel(services?.ai ?? null, (progress) => {
      runtimeStatus = {
        ...runtimeStatus,
        warmingUp: progress < 1,
        warmUpProgress: progress,
      };
      broadcastRuntimeStatus();
    });
    runtimeStatus = {
      ...runtimeStatus,
      deviceStatus: updated,
      warmingUp: false,
      warmUpProgress: updated.ready ? 1 : runtimeStatus.warmUpProgress,
    };
  } catch (err) {
    const refreshed = await checkChromeNanoStatus();
    runtimeStatus = {
      ...runtimeStatus,
      deviceStatus: {
        ...refreshed,
        detail:
          err instanceof Error
            ? err.message
            : refreshed.detail,
      },
      warmingUp: false,
    };
  }

  broadcastRuntimeStatus();
  return runtimeStatus;
}

async function refreshStatus(): Promise<OffscreenRuntimeStatus> {
  const initialized = await ensureServices();
  // Report the token check's result, not "checking", once it is known.
  const check = await initialized.firstAppCheckToken;
  const deviceStatus = await checkChromeNanoStatus();
  const onDeviceApiPresent = getChromeLanguageModelAPI() !== null;
  runtimeStatus = {
    ...runtimeStatus,
    onDeviceApiPresent,
    answerRoute: resolveExtensionAnswerRoute(
      onDeviceModelUsable(onDeviceApiPresent, deviceStatus.availability),
      runtimeStatus.firebaseConfigured,
    ),
    deviceStatus,
    ...appCheckStateFor(initialized, check),
    telemetrySummary: coach
      ? coach.getTelemetrySummary()
      : runtimeStatus.telemetrySummary,
  };
  broadcastRuntimeStatus();
  return runtimeStatus;
}

chrome.runtime.onMessage.addListener(
  (message: BackgroundToOffscreenMessage, sender, sendResponse) => {
    if (!message || typeof message !== "object" || message.target !== "offscreen") {
      return;
    }

    switch (message.type) {
      case "OFFSCREEN_SNAPSHOT": {
        speedProfile = message.speedProfile;
        modeOverride = message.modeOverride;
        coach?.setModeOverride(modeOverride);
        void handleSnapshot({
          tabId: message.tabId,
          snapshot: message.snapshot,
          error: message.error,
          path: message.path,
          seq: message.seq,
          gameOver: message.gameOver === true,
          reviewRequested: message.reviewRequested === true,
        });
        sendResponse({ ok: true });
        return;
      }

      case "OFFSCREEN_CONFIG": {
        if (message.speedProfile) speedProfile = message.speedProfile;
        if (message.modeOverride) {
          modeOverride = message.modeOverride;
          coach?.setModeOverride(modeOverride);
        }
        if (message.reanalyze && lastSnapshotPayload) {
          void handleSnapshot(lastSnapshotPayload, true);
        }
        sendResponse({ ok: true });
        return;
      }

      case "OFFSCREEN_RETRY": {
        if (lastSnapshotPayload) {
          void handleSnapshot(lastSnapshotPayload, true);
        } else if (lastTabId !== null) {
          sendOverlay(lastTabId, {
            key: `retry-wait:${Date.now()}`,
            status: "pending",
            orientation: "w",
            speedProfile,
            modeOverride,
            message: "Waiting for board snapshot…",
          });
        }
        sendResponse({ ok: true });
        return;
      }

      case "OFFSCREEN_RESET": {
        stopAllWork();
        tracker.reset();
        lastSnapshotPayload = null;
        lastTabId = null;
        sendResponse({ ok: true });
        return;
      }

      case "OFFSCREEN_GET_STATUS": {
        void refreshStatus().then((status) => {
          sendResponse({ ok: true, status });
        });
        return true;
      }

      case "OFFSCREEN_WARM_UP_NANO": {
        void handleWarmUpNano().then((status) => {
          sendResponse({ ok: true, status });
        });
        return true;
      }
    }
  },
);

// Eagerly initialize Firebase & Stockfish WASM when the offscreen runtime loads.
void ensureServices();
void ensureEngine().catch(() => {
  // Status already broadcast as error; will retry when analysis starts.
});
