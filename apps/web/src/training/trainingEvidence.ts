import { hashPosition } from "@grounded-chess/chess-core";

const STORAGE_KEY = "grounded-chess:first-try:v1";
const STARTUP_HISTORY_KEY = "grounded-chess:first-try:startup-history:v1";
const SCHEMA_VERSION = 1;

type FirstMoveOutcome = "correct" | "wrong";

interface PositionEvidence {
  status: "historical_unknown" | "fresh";
  hintedBeforeFirstMove: boolean;
  firstMoveOutcome: FirstMoveOutcome | null;
  solvedAfterFirstMiss: boolean;
}

interface StoredTrainingEvidence {
  version: typeof SCHEMA_VERSION;
  baselineInitialized: boolean;
  positions: Record<string, PositionEvidence>;
}

export interface TrainingEvidenceSnapshot {
  available: boolean;
  uniqueFreshPositions: number;
  unhintedCorrect: number;
  unhintedFirstMoves: number;
  hintedBeforeFirstMove: number;
  solvedAfterFirstMiss: number;
}

export type TrainingEvidenceStorage = Pick<Storage, "getItem" | "setItem">;

function browserStorage(): TrainingEvidenceStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** Existing app state means old starter hints may have been seen before tracking. */
export function hasPreexistingTrainingData(
  storage: TrainingEvidenceStorage | null = browserStorage(),
): boolean {
  if (!storage) return true;
  const enumerable = storage as TrainingEvidenceStorage & Partial<Pick<Storage, "length" | "key">>;
  if (typeof enumerable.length !== "number" || typeof enumerable.key !== "function") return false;
  try {
    for (let index = 0; index < enumerable.length; index++) {
      const key = enumerable.key(index);
      if (
        key &&
        key !== STORAGE_KEY &&
        key !== STARTUP_HISTORY_KEY &&
        (key.startsWith("grounded_chess_v1:") ||
          key.startsWith("grounded_chess_v1_") ||
          key.startsWith("grounded-chess:"))
      ) {
        return true;
      }
    }
    return false;
  } catch {
    return true;
  }
}

/**
 * Capture legacy exposure before the app's normal startup writes create local
 * sync buckets. The saved decision keeps a fresh install fresh across reloads.
 */
export function snapshotTrainingHistoryAtStartup(
  storage: TrainingEvidenceStorage | null = browserStorage(),
): boolean {
  if (!storage) return true;
  try {
    const existing = storage.getItem(STARTUP_HISTORY_KEY);
    if (existing === "true") return true;
    if (existing === "false") return false;
    const hadPriorData = hasPreexistingTrainingData(storage);
    storage.setItem(STARTUP_HISTORY_KEY, String(hadPriorData));
    return hadPriorData;
  } catch {
    return true;
  }
}

/** Use the boot-time snapshot when deciding whether starter exposure is unknown. */
export function hadPreexistingTrainingDataAtStartup(
  storage: TrainingEvidenceStorage | null = browserStorage(),
): boolean {
  return snapshotTrainingHistoryAtStartup(storage);
}

/** Hash only the board, side to move, castling and en-passant fields; never store a FEN. */
export function trainingPositionKey(fen: string): string {
  const fields = fen.trim().split(/\s+/);
  if (fields.length < 4) throw new Error("Training position has an invalid FEN.");
  return hashPosition(fields.slice(0, 4).join(" "));
}

function emptySnapshot(available: boolean): TrainingEvidenceSnapshot {
  return {
    available,
    uniqueFreshPositions: 0,
    unhintedCorrect: 0,
    unhintedFirstMoves: 0,
    hintedBeforeFirstMove: 0,
    solvedAfterFirstMiss: 0,
  };
}

function isPositionEvidence(value: unknown): value is PositionEvidence {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return (
    (item.status === "historical_unknown" || item.status === "fresh") &&
    typeof item.hintedBeforeFirstMove === "boolean" &&
    (item.firstMoveOutcome === null || item.firstMoveOutcome === "correct" || item.firstMoveOutcome === "wrong") &&
    typeof item.solvedAfterFirstMiss === "boolean"
  );
}

function readStored(storage: TrainingEvidenceStorage): StoredTrainingEvidence {
  const raw = storage.getItem(STORAGE_KEY);
  if (raw === null) return { version: SCHEMA_VERSION, baselineInitialized: false, positions: {} };
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object") throw new Error("Invalid first-try data.");
  const value = parsed as Record<string, unknown>;
  if (
    value.version !== SCHEMA_VERSION ||
    typeof value.baselineInitialized !== "boolean" ||
    !value.positions ||
    typeof value.positions !== "object"
  ) {
    throw new Error("Unsupported first-try data.");
  }
  const positions = value.positions as Record<string, unknown>;
  if (!Object.values(positions).every(isPositionEvidence)) throw new Error("Invalid first-try data.");
  return {
    version: SCHEMA_VERSION,
    baselineInitialized: value.baselineInitialized,
    positions: positions as Record<string, PositionEvidence>,
  };
}

function summarize(state: StoredTrainingEvidence): TrainingEvidenceSnapshot {
  const entries = Object.values(state.positions).filter(
    (item) =>
      item.status === "fresh" &&
      (item.hintedBeforeFirstMove || item.firstMoveOutcome !== null),
  );
  const unhinted = entries.filter((item) => !item.hintedBeforeFirstMove && item.firstMoveOutcome !== null);
  return {
    available: true,
    uniqueFreshPositions: entries.length,
    unhintedCorrect: unhinted.filter((item) => item.firstMoveOutcome === "correct").length,
    unhintedFirstMoves: unhinted.length,
    hintedBeforeFirstMove: entries.filter((item) => item.hintedBeforeFirstMove).length,
    solvedAfterFirstMiss: entries.filter((item) => item.solvedAfterFirstMiss).length,
  };
}

function persist(
  state: StoredTrainingEvidence,
  storage: TrainingEvidenceStorage | null,
): TrainingEvidenceSnapshot {
  if (!storage) return emptySnapshot(false);
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(state));
    return summarize(state);
  } catch {
    return emptySnapshot(false);
  }
}

/**
 * Mark every pre-existing position as historically unknown before collecting
 * first-try data. This baseline is written once; later new drills can record
 * their first move. Position keys are hashes only; FENs and game details
 * never enter this record.
 */
export function initializeTrainingEvidence(
  knownPositionKeys: readonly string[],
  storage: TrainingEvidenceStorage | null = browserStorage(),
): TrainingEvidenceSnapshot {
  if (!storage) return emptySnapshot(false);
  try {
    const state = readStored(storage);
    if (!state.baselineInitialized) {
      for (const key of knownPositionKeys) {
        if (state.positions[key]) continue;
        state.positions[key] = {
          status: "historical_unknown",
          hintedBeforeFirstMove: false,
          firstMoveOutcome: null,
          solvedAfterFirstMiss: false,
        };
      }
      state.baselineInitialized = true;
    }
    return persist(state, storage);
  } catch {
    return emptySnapshot(false);
  }
}

/** Mark already-attempted drills that arrive after the initial sync as historical. */
export function markHistoricalTrainingPositions(
  positionKeys: readonly string[],
  storage: TrainingEvidenceStorage | null = browserStorage(),
): TrainingEvidenceSnapshot {
  if (!storage) return emptySnapshot(false);
  try {
    const state = readStored(storage);
    for (const key of positionKeys) {
      if (state.positions[key]) continue;
      state.positions[key] = {
        status: "historical_unknown",
        hintedBeforeFirstMove: false,
        firstMoveOutcome: null,
        solvedAfterFirstMiss: false,
      };
    }
    return persist(state, storage);
  } catch {
    return emptySnapshot(false);
  }
}

/** Register a just-created drill so a later first move can be measured. */
export function registerFreshTrainingPosition(
  positionKey: string,
  storage?: TrainingEvidenceStorage | null,
): TrainingEvidenceSnapshot {
  return updatePosition(
    positionKey,
    (current) =>
      current ?? {
        status: "fresh",
        hintedBeforeFirstMove: false,
        firstMoveOutcome: null,
        solvedAfterFirstMiss: false,
      },
    storage === undefined ? browserStorage() : storage,
  );
}

function updatePosition(
  positionKey: string,
  update: (current: PositionEvidence | undefined) => PositionEvidence | undefined,
  storage: TrainingEvidenceStorage | null = browserStorage(),
): TrainingEvidenceSnapshot {
  if (!storage) return emptySnapshot(false);
  try {
    const state = readStored(storage);
    const next = update(state.positions[positionKey]);
    if (next) state.positions[positionKey] = next;
    return persist(state, storage);
  } catch {
    return emptySnapshot(false);
  }
}

/** Persist that a hint was revealed before this position's first legal move. */
export function recordTrainingHint(
  positionKey: string,
  storage?: TrainingEvidenceStorage | null,
): TrainingEvidenceSnapshot {
  return updatePosition(
    positionKey,
    (current) => {
      if (current?.status === "historical_unknown" || current?.firstMoveOutcome) return current;
      return {
        status: "fresh",
        hintedBeforeFirstMove: true,
        firstMoveOutcome: null,
        solvedAfterFirstMiss: false,
      };
    },
    storage === undefined ? browserStorage() : storage,
  );
}

/** Keep the original first legal move outcome across retries and reloads. */
export function recordTrainingMove(
  positionKey: string,
  correct: boolean,
  storage?: TrainingEvidenceStorage | null,
): TrainingEvidenceSnapshot {
  return updatePosition(
    positionKey,
    (current) => {
      if (current?.status === "historical_unknown") return current;
      if (!current) {
        return {
          status: "fresh",
          hintedBeforeFirstMove: false,
          firstMoveOutcome: correct ? "correct" : "wrong",
          solvedAfterFirstMiss: false,
        };
      }
      if (current.firstMoveOutcome === null) {
        return { ...current, firstMoveOutcome: correct ? "correct" : "wrong" };
      }
      if (current.firstMoveOutcome === "wrong" && correct && !current.solvedAfterFirstMiss) {
        return { ...current, solvedAfterFirstMiss: true };
      }
      return current;
    },
    storage === undefined ? browserStorage() : storage,
  );
}
