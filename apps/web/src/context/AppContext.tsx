import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { onAuthStateChanged } from "firebase/auth";
import {
  AnalysisQueue,
  CURATED_OFFLINE_TWINS,
  PRESET_AGENTS,
  UciEngineController,
  type MoveClassification,
  type OpponentTwinProfile,
  type TrainingExercise,
  type TwinMoveDecision,
  type WorkerLike,
} from "@grounded-chess/chess-core";
import {
  DEFAULT_RUNTIME_POLICY,
  EMPTY_TELEMETRY_SUMMARY,
  GroundedSyncStore,
  HybridChessCoach,
  SyncStoreAiAnswerCache,
  TelemetryLog,
  checkChromeNanoStatus,
  initGroundedFirebase,
  linkOrSwitchAccount,
  refreshRemoteConfigPolicy,
  signOutAccount,
  summarizeAuthUser,
  type AuthUserSummary,
  type CloudBlock,
  type CoachModeOverride,
  type DeviceModelStatus,
  type GroundedFirebaseServices,
  type OpponentScoutingReport,
  type RuntimePolicy,
  type SyncedExerciseDoc,
  type SyncedGameDoc,
  type SyncedOpponentTwinDoc,
  type TelemetryEntry,
  type TelemetrySummary,
} from "@grounded-chess/hybrid-ai";

export type AppTab = "live" | "review" | "training";

/** Tab 1 mode: play a match against an AI Agent / Opponent Twin, or analyze freely. */
export type LiveMode = "play" | "free";

/** One-click handoff of a finished (or in-progress) Play vs Agent game into Review. */
export interface ReviewHandoffGame {
  id: string;
  title: string;
  pgn: string;
}

export interface PlayedMove {
  uci: string;
  san: string;
  from: string;
  to: string;
  promotion?: string;
  color: "w" | "b";
  by: "human" | "agent";
  decision?: TwinMoveDecision;
  classification?: MoveClassification;
  cpLoss?: number;
  /** Every legal move lost to a forced mate, so the grade reads "Mate can't be stopped". */
  mateUnstoppable?: boolean;
}

export interface PlayGameOverInfo {
  result: "1-0" | "0-1" | "1/2-1/2";
  reason: string;
  winner: "human" | "twin" | "draw";
}

/** Snapshot of the current Play vs Agent match, preserved across tab switches. */
export interface PlaySessionSnapshot {
  twinId: string;
  playerColor: "w" | "b";
  startedAt: number;
  moves: PlayedMove[];
  gameOver: PlayGameOverInfo | null;
  startFen?: string;
  demoMode?: boolean;
  r9Profile?: "A" | "B";
  r9Difficulty?: "beginner" | "casual" | "club" | "strong";
}

const ACTIVE_OPPONENT_KEY = "grounded-chess:active-opponent";
const LIVE_MODE_KEY = "grounded-chess:live-mode";
const DEFAULT_OPPONENT_ID = "preset-club";
/** Waits before asking Firebase Auth again after a failed sign-in. */
const SIGN_IN_RETRY_DELAYS_MS = [5_000, 15_000, 45_000];
const EMPTY_EXERCISES: SyncedExerciseDoc[] = [];

export const BUILT_IN_OPPONENTS: OpponentTwinProfile[] = [
  ...PRESET_AGENTS,
  ...CURATED_OFFLINE_TWINS,
];

function readStorage(key: string): string | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage unavailable (private mode) — keep in-memory state only.
  }
}

interface AppContextValue {
  activeTab: AppTab;
  setActiveTab: (tab: AppTab) => void;
  drawerOpen: boolean;
  setDrawerOpen: (open: boolean) => void;

  // Stockfish 19 WASM engine + priority queue
  engine: UciEngineController | null;
  queue: AnalysisQueue | null;
  engineReady: boolean;
  engineError: string | null;

  // Hybrid AI Coach + Firebase
  coach: HybridChessCoach;
  services: GroundedFirebaseServices | null;
  policy: RuntimePolicy;
  refreshPolicy: () => Promise<void>;
  modeOverride: CoachModeOverride;
  setModeOverride: (mode: CoachModeOverride) => void;

  // Connectivity & Offline testing
  browserOnline: boolean;
  simulatedOffline: boolean;
  setSimulatedOffline: (offline: boolean) => void;
  effectiveOnline: boolean;

  // On-device Gemini Nano
  deviceStatus: DeviceModelStatus;
  refreshDeviceStatus: () => Promise<void>;
  warmingUp: boolean;
  warmUpProgress: number | null;
  warmUpError: string | null;
  /** Time of the last warm-up generation (Gemini Nano loaded), in ms; null until one finished. */
  warmUpGenerationMs: number | null;
  warmUpNano: () => Promise<void>;

  // Auth & Firestore sync
  authUser: AuthUserSummary | null;
  syncMode: "firestore" | "local_storage";
  authBusy: boolean;
  authError: string | null;
  signInWithGoogle: () => Promise<void>;
  signOut: () => Promise<void>;

  // Synced collections
  savedGames: SyncedGameDoc[];
  syncedExercises: SyncedExerciseDoc[];
  /** True when this account's local store or an authoritative server snapshot is available. */
  trainingEvidenceReady: boolean;
  saveGameDoc: (
    game: Omit<SyncedGameDoc, "updatedAt" | "platform"> & {
      updatedAt?: number;
    },
  ) => Promise<SyncedGameDoc>;
  saveExerciseDoc: (
    exercise: TrainingExercise | SyncedExerciseDoc,
  ) => Promise<SyncedExerciseDoc>;
  addReviewExercises: (exercises: TrainingExercise[]) => Promise<SyncedExerciseDoc[]>;

  // Live Telemetry
  telemetryEntries: TelemetryEntry[];
  telemetrySummary: TelemetrySummary;
  clearTelemetry: () => void;

  // Play vs Agent & Opponent Twins
  liveMode: LiveMode;
  setLiveMode: (mode: LiveMode) => void;
  activeOpponent: OpponentTwinProfile;
  setActiveOpponent: (twin: OpponentTwinProfile) => void;
  savedOpponentTwins: SyncedOpponentTwinDoc[];
  saveOpponentTwin: (twin: OpponentTwinProfile) => Promise<SyncedOpponentTwinDoc>;
  playSession: PlaySessionSnapshot | null;
  setPlaySession: (session: PlaySessionSnapshot | null) => void;

  // Scouting reports of this visit, by opponent, so a report survives leaving and returning to the view
  scoutingReports: Readonly<Record<string, OpponentScoutingReport>>;
  rememberScoutingReport: (twinId: string, report: OpponentScoutingReport) => void;

  // Play → Review handoff
  reviewHandoff: ReviewHandoffGame | null;
  handoffGameToReview: (game: ReviewHandoffGame) => void;
  clearReviewHandoff: () => void;
}

const INITIAL_DEVICE_STATUS: DeviceModelStatus = {
  availability: "unsupported",
  supported: false,
  ready: false,
  canDownload: false,
  detail: "Checking on-device model status…",
  chromeFlagsHint: "",
};

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [activeTab, setActiveTab] = useState<AppTab>("live");
  const [drawerOpen, setDrawerOpen] = useState(false);

  // Online / Simulated offline
  const [browserOnline, setBrowserOnline] = useState<boolean>(() =>
    typeof navigator !== "undefined" ? navigator.onLine : true,
  );
  const [simulatedOffline, setSimulatedOffline] = useState(false);
  const effectiveOnline = browserOnline && !simulatedOffline;
  const effectiveOnlineRef = useRef(effectiveOnline);
  effectiveOnlineRef.current = effectiveOnline;
  // Read by the coach before every model call: while set, no network AI call is made.
  const cloudBlockRef = useRef<CloudBlock | null>(null);
  cloudBlockRef.current = simulatedOffline
    ? "simulated_offline"
    : browserOnline
      ? null
      : "offline";

  useEffect(() => {
    const onOnline = () => setBrowserOnline(true);
    const onOffline = () => setBrowserOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  // Telemetry & HybridChessCoach singleton
  const telemetryRef = useRef<TelemetryLog | null>(null);
  if (!telemetryRef.current) {
    telemetryRef.current = new TelemetryLog(60);
  }

  const coachRef = useRef<HybridChessCoach | null>(null);
  if (!coachRef.current) {
    coachRef.current = new HybridChessCoach({
      ai: null,
      policy: DEFAULT_RUNTIME_POLICY,
      modeOverride: "auto",
      telemetry: telemetryRef.current,
      isOnline: () => effectiveOnlineRef.current,
      cloudBlock: () => cloudBlockRef.current,
      // Saved answers: this account's (local storage and Firestore) and the
      // shared demo answers, read through the store current at call time.
      answerCache: new SyncStoreAiAnswerCache(() => syncStoreRef.current),
    });
  }

  const [telemetryEntries, setTelemetryEntries] = useState<TelemetryEntry[]>(
    [],
  );
  const [telemetrySummary, setTelemetrySummary] = useState<TelemetrySummary>(
    EMPTY_TELEMETRY_SUMMARY,
  );

  // Engine & Queue
  const [engine, setEngine] = useState<UciEngineController | null>(null);
  const [queue, setQueue] = useState<AnalysisQueue | null>(null);
  const [engineReady, setEngineReady] = useState(false);
  const [engineError, setEngineError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let worker: Worker | null = null;
    let ctrl: UciEngineController | null = null;
    let q: AnalysisQueue | null = null;

    try {
      worker = new Worker("/stockfish/stockfish-19-lite-single.js");
      ctrl = new UciEngineController(worker as unknown as WorkerLike);
      q = new AnalysisQueue(ctrl);
      setEngine(ctrl);
      setQueue(q);

      ctrl
        .init(8000)
        .then(() => {
          if (!cancelled) {
            setEngineReady(true);
            setEngineError(null);
          }
        })
        .catch((err: unknown) => {
          if (!cancelled) {
            setEngineError(
              err instanceof Error ? err.message : "Failed to load Stockfish 19",
            );
          }
        });
    } catch (err: unknown) {
      setEngineError(
        err instanceof Error ? err.message : "Failed to initialize Stockfish 19",
      );
    }

    return () => {
      cancelled = true;
      q?.close();
      ctrl?.terminate();
    };
  }, []);

  // Firebase + Remote Config + SyncStore
  const [services, setServices] = useState<GroundedFirebaseServices | null>(
    null,
  );
  const [policy, setPolicy] = useState<RuntimePolicy>(DEFAULT_RUNTIME_POLICY);
  const [modeOverride, setModeOverrideState] =
    useState<CoachModeOverride>("auto");

  const syncStoreRef = useRef<GroundedSyncStore>(
    new GroundedSyncStore({ db: null, auth: null, platform: "web" }),
  );
  const [syncVersion, setSyncVersion] = useState(0);
  const [syncInitialized, setSyncInitialized] = useState(false);
  const [syncMode, setSyncMode] = useState<"firestore" | "local_storage">(
    "local_storage",
  );
  const [authUser, setAuthUser] = useState<AuthUserSummary | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [savedGames, setSavedGames] = useState<SyncedGameDoc[]>([]);
  const [exerciseSnapshot, setExerciseSnapshot] = useState<{
    version: number;
    uid: string | undefined;
    rows: SyncedExerciseDoc[];
    complete: boolean;
  } | null>(null);
  const currentSnapshot = exerciseSnapshot?.version === syncVersion && exerciseSnapshot.uid === authUser?.uid
    ? exerciseSnapshot : null;
  const syncedExercises = currentSnapshot?.rows ?? EMPTY_EXERCISES;
  const trainingEvidenceReady = syncInitialized && (currentSnapshot?.complete ?? false);

  // Play vs Agent & Opponent Twins
  const [liveMode, setLiveModeState] = useState<LiveMode>(() =>
    readStorage(LIVE_MODE_KEY) === "free" ? "free" : "play",
  );
  const [savedOpponentTwins, setSavedOpponentTwins] = useState<
    SyncedOpponentTwinDoc[]
  >([]);
  const activeOpponentPinnedRef = useRef(false);
  const [activeOpponent, setActiveOpponentState] = useState<OpponentTwinProfile>(
    () => {
      const storedId = readStorage(ACTIVE_OPPONENT_KEY);
      return (
        BUILT_IN_OPPONENTS.find((t) => t.id === storedId) ??
        BUILT_IN_OPPONENTS.find((t) => t.id === DEFAULT_OPPONENT_ID) ??
        BUILT_IN_OPPONENTS[0]
      );
    },
  );
  const [playSession, setPlaySession] = useState<PlaySessionSnapshot | null>(
    null,
  );
  const [scoutingReports, setScoutingReports] = useState<
    Readonly<Record<string, OpponentScoutingReport>>
  >({});
  const rememberScoutingReport = useCallback(
    (twinId: string, report: OpponentScoutingReport) => {
      setScoutingReports((current) => ({ ...current, [twinId]: report }));
    },
    [],
  );
  const [reviewHandoff, setReviewHandoff] = useState<ReviewHandoffGame | null>(
    null,
  );

  // Device status (Chrome built-in AI / Gemini Nano)
  const [deviceStatus, setDeviceStatus] = useState<DeviceModelStatus>(
    INITIAL_DEVICE_STATUS,
  );
  const [warmingUp, setWarmingUp] = useState(false);
  const [warmUpProgress, setWarmUpProgress] = useState<number | null>(null);
  const [warmUpError, setWarmUpError] = useState<string | null>(null);
  const [warmUpGenerationMs, setWarmUpGenerationMs] = useState<number | null>(null);
  const autoWarmUpStartedRef = useRef(false);

  const refreshDeviceStatus = useCallback(async () => {
    const status = await checkChromeNanoStatus();
    setDeviceStatus(status);
  }, []);

  useEffect(() => {
    void refreshDeviceStatus();
  }, [refreshDeviceStatus]);

  useEffect(() => {
    let active = true;
    let authUnsub: (() => void) | null = null;
    let removeOnlineListener: (() => void) | null = null;
    let retryTimer: number | null = null;
    let retryIndex = 0;

    const clearRetry = () => {
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }
    };

    // Sign in (anonymously by default). A failure is shown in the drawer and
    // retried a few times, and again whenever the browser comes back online.
    const signIn = async (store: GroundedSyncStore): Promise<void> => {
      const initRes = await store.init().catch(() => ({
        uid: "local-demo-user",
        mode: "local_storage" as const,
        user: null,
        error: "Firebase sync could not be initialized.",
      }));
      if (!active) return;
      setSyncMode(initRes.mode);
      setSyncInitialized(true);
      setAuthUser(initRes.user);
      setAuthError(
        initRes.error ? "Firebase sync could not be initialized." : null,
      );
      setSyncVersion((v) => v + 1);
      if (initRes.error && retryIndex < SIGN_IN_RETRY_DELAYS_MS.length) {
        const delay = SIGN_IN_RETRY_DELAYS_MS[retryIndex++];
        clearRetry();
        retryTimer = window.setTimeout(() => {
          retryTimer = null;
          void signIn(store);
        }, delay);
      }
    };

    const startup = initGroundedFirebase(undefined, { loadHostingConfig: true })
      .then((svc) => {
        if (!active) return null;
        setServices(svc);
        setPolicy(svc.policy);
        coachRef.current?.setAI(svc.ai);
        coachRef.current?.setCloudReadiness(svc.checkAppCheckToken);
        coachRef.current?.updatePolicy(svc.policy);

        const store = new GroundedSyncStore({
          db: svc.db,
          auth: svc.auth,
          platform: "web",
        });
        syncStoreRef.current = store;

        const auth = svc.auth;
        if (auth) {
          authUnsub = onAuthStateChanged(auth, (user) => {
            if (!active) return;
            setAuthUser(summarizeAuthUser(user));
            setSyncMode(user && svc.db ? "firestore" : "local_storage");
            if (user) setAuthError(null);
            setSyncVersion((v) => v + 1);
          });
          const onOnline = () => {
            if (auth.currentUser) return;
            clearRetry();
            retryIndex = 0;
            void signIn(store);
          };
          window.addEventListener("online", onOnline);
          removeOnlineListener = () => window.removeEventListener("online", onOnline);
        }

        // Auth and Firestore sync start in the background; the coach needs the
        // Firebase services and Remote Config policy, not a signed-in user.
        void signIn(store).catch(() => {
          if (!active) return;
          setSyncMode("local_storage");
          setSyncInitialized(true);
          setAuthError("Firebase sync could not be initialized.");
          setSyncVersion((version) => version + 1);
        });
        return svc;
      })
      .catch(() => {
        if (!active) return null;
        setAuthError("Firebase services could not be started.");
        setSyncInitialized(true);
        setSyncVersion((version) => version + 1);
        return null;
      });
    coachRef.current?.setServiceStartup(startup);

    return () => {
      active = false;
      authUnsub?.();
      removeOnlineListener?.();
      clearRetry();
    };
  }, []);

  // Subscribe to telemetry log + persist counters to SyncStore
  useEffect(() => {
    const log = telemetryRef.current;
    if (!log) return;
    return log.subscribe((entries, summary) => {
      setTelemetryEntries(entries);
      setTelemetrySummary(summary);
      if (summary.totalCalls > 0) {
        void syncStoreRef.current.syncTelemetry(summary).catch(() => undefined);
      }
    });
  }, []);

  // Subscribe to games & exercises from SyncStore
  useEffect(() => {
    let active = true;
    const store = syncStoreRef.current;
    const unsubGames = store.subscribeGames((games) => {
      setSavedGames(games);
    });
    const unsubEx = store.subscribeExercises((rows, complete) => {
      if (active) setExerciseSnapshot({ rows, complete, version: syncVersion, uid: authUser?.uid });
    });
    const unsubOpponents = store.subscribeOpponentTwins((opponents) => {
      setSavedOpponentTwins(opponents);
    });
    return () => {
      active = false;
      unsubGames();
      unsubEx();
      unsubOpponents();
    };
  }, [syncVersion, authUser?.uid]);

  // Resolve a persisted saved-twin selection once synced twins arrive.
  useEffect(() => {
    if (activeOpponentPinnedRef.current) return;
    const storedId = readStorage(ACTIVE_OPPONENT_KEY);
    if (!storedId || storedId === activeOpponent.id) return;
    const found = savedOpponentTwins.find((t) => t.id === storedId);
    if (found) setActiveOpponentState(found);
  }, [savedOpponentTwins, activeOpponent.id]);

  const setLiveMode = useCallback((mode: LiveMode) => {
    setLiveModeState(mode);
    writeStorage(LIVE_MODE_KEY, mode);
  }, []);

  const setActiveOpponent = useCallback((twin: OpponentTwinProfile) => {
    activeOpponentPinnedRef.current = true;
    setActiveOpponentState(twin);
    writeStorage(ACTIVE_OPPONENT_KEY, twin.id);
  }, []);

  const saveOpponentTwin = useCallback(async (twin: OpponentTwinProfile) => {
    return syncStoreRef.current.saveOpponentTwin(twin);
  }, []);

  const handoffGameToReview = useCallback((game: ReviewHandoffGame) => {
    setReviewHandoff(game);
    setActiveTab("review");
  }, []);

  const clearReviewHandoff = useCallback(() => {
    setReviewHandoff(null);
  }, []);

  const setModeOverride = useCallback((mode: CoachModeOverride) => {
    setModeOverrideState(mode);
    coachRef.current?.setModeOverride(mode);
  }, []);

  const refreshPolicy = useCallback(async () => {
    if (!services) return;
    const updated = await refreshRemoteConfigPolicy(services);
    setPolicy(updated);
    coachRef.current?.updatePolicy(updated);
  }, [services]);

  const warmUpNano = useCallback(async () => {
    if (warmingUp) return;
    // A model that is not downloaded yet needs the network; offline means offline.
    if (!effectiveOnline && !deviceStatus.ready) {
      setWarmUpError(
        simulatedOffline
          ? "Simulated offline: downloading Gemini Nano needs the network."
          : "Offline: downloading Gemini Nano needs the network.",
      );
      return;
    }
    setWarmingUp(true);
    setWarmUpProgress(0);
    setWarmUpError(null);
    try {
      const status = await coachRef.current!.warmUpDeviceModel((p) => {
        setWarmUpProgress(Math.round(p * 100));
      });
      setDeviceStatus(status);
      setWarmUpProgress(status.ready ? 100 : null);
      if (status.ready) {
        // The download alone does not load the model: one tiny generation does.
        const generation = await coachRef.current!.warmUpDeviceGeneration();
        if (generation.kind === "done") {
          setWarmUpGenerationMs(generation.generationMs);
        } else if (generation.kind === "failed") {
          setWarmUpError(generation.reason);
        }
      }
    } catch (err: unknown) {
      setWarmUpError(
        err instanceof Error ? err.message : "On-device warm-up failed",
      );
      setWarmUpProgress(null);
    } finally {
      setWarmingUp(false);
    }
  }, [warmingUp, effectiveOnline, deviceStatus.ready, simulatedOffline]);

  // Opening the Play tab with Gemini Nano already downloaded loads the model
  // once per visit, after the Firebase services (and so the hybrid model) are
  // ready. It never downloads anything and is not a coach answer.
  useEffect(() => {
    if (
      activeTab !== "live" ||
      !deviceStatus.ready ||
      services === null ||
      autoWarmUpStartedRef.current
    ) {
      return;
    }
    autoWarmUpStartedRef.current = true;
    void coachRef
      .current!.warmUpDeviceGeneration()
      .then((generation) => {
        if (generation.kind === "done") setWarmUpGenerationMs(generation.generationMs);
      })
      .catch(() => undefined);
  }, [activeTab, deviceStatus.ready, services]);

  const signInWithGoogle = useCallback(async () => {
    if (!services?.auth) {
      setAuthError("Firebase not configured");
      return;
    }
    setAuthBusy(true);
    setAuthError(null);
    try {
      const res = await linkOrSwitchAccount(services.auth);
      setAuthUser(summarizeAuthUser(res.user));
      setSyncVersion((v) => v + 1);
    } catch (err: unknown) {
      setAuthError(err instanceof Error ? err.message : "Sign-in failed");
    } finally {
      setAuthBusy(false);
    }
  }, [services]);

  const signOut = useCallback(async () => {
    if (!services?.auth) return;
    setAuthBusy(true);
    setAuthError(null);
    try {
      await signOutAccount(services.auth);
      await syncStoreRef.current.init();
      setSyncVersion((v) => v + 1);
    } catch (err: unknown) {
      setAuthError(err instanceof Error ? err.message : "Sign-out failed");
    } finally {
      setAuthBusy(false);
    }
  }, [services]);

  const saveGameDoc = useCallback(
    async (
      game: Omit<SyncedGameDoc, "updatedAt" | "platform"> & {
        updatedAt?: number;
      },
    ) => {
      return syncStoreRef.current.saveGame(game);
    },
    [],
  );

  const saveExerciseDoc = useCallback(
    async (exercise: TrainingExercise | SyncedExerciseDoc) => {
      return syncStoreRef.current.saveExercise(exercise);
    },
    [],
  );

  const addReviewExercises = useCallback(
    async (exercises: TrainingExercise[]) => {
      return syncStoreRef.current.addNewExercises(exercises);
    },
    [],
  );

  const clearTelemetry = useCallback(() => {
    telemetryRef.current?.clear();
  }, []);

  const value = useMemo<AppContextValue>(
    () => ({
      activeTab,
      setActiveTab,
      drawerOpen,
      setDrawerOpen,
      engine,
      queue,
      engineReady,
      engineError,
      coach: coachRef.current!,
      services,
      policy,
      refreshPolicy,
      modeOverride,
      setModeOverride,
      browserOnline,
      simulatedOffline,
      setSimulatedOffline,
      effectiveOnline,
      deviceStatus,
      refreshDeviceStatus,
      warmingUp,
      warmUpProgress,
      warmUpError,
      warmUpGenerationMs,
      warmUpNano,
      authUser,
      syncMode,
      authBusy,
      authError,
      signInWithGoogle,
      signOut,
      savedGames,
      syncedExercises,
      trainingEvidenceReady,
      saveGameDoc,
      saveExerciseDoc,
      addReviewExercises,
      telemetryEntries,
      telemetrySummary,
      clearTelemetry,
      liveMode,
      setLiveMode,
      activeOpponent,
      setActiveOpponent,
      savedOpponentTwins,
      saveOpponentTwin,
      playSession,
      setPlaySession,
      scoutingReports,
      rememberScoutingReport,
      reviewHandoff,
      handoffGameToReview,
      clearReviewHandoff,
    }),
    [
      activeTab,
      drawerOpen,
      engine,
      queue,
      engineReady,
      engineError,
      services,
      policy,
      refreshPolicy,
      modeOverride,
      setModeOverride,
      browserOnline,
      simulatedOffline,
      effectiveOnline,
      deviceStatus,
      refreshDeviceStatus,
      warmingUp,
      warmUpProgress,
      warmUpError,
      warmUpGenerationMs,
      warmUpNano,
      authUser,
      syncMode,
      authBusy,
      authError,
      signInWithGoogle,
      signOut,
      savedGames,
      syncedExercises,
      trainingEvidenceReady,
      saveGameDoc,
      saveExerciseDoc,
      addReviewExercises,
      telemetryEntries,
      telemetrySummary,
      clearTelemetry,
      liveMode,
      setLiveMode,
      activeOpponent,
      setActiveOpponent,
      savedOpponentTwins,
      saveOpponentTwin,
      playSession,
      scoutingReports,
      rememberScoutingReport,
      reviewHandoff,
      handoffGameToReview,
      clearReviewHandoff,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error("useApp must be used inside AppProvider");
  }
  return ctx;
}
