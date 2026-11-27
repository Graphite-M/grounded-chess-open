import {
  GoogleAuthProvider,
  linkWithPopup,
  onAuthStateChanged,
  signInAnonymously,
  signInWithCredential,
  signInWithPopup,
  signOut,
  type Auth,
  type User,
} from "firebase/auth";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  getDocsFromCache,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  setDoc,
  where,
  writeBatch,
  type Firestore,
  type Query,
  type QuerySnapshot,
} from "firebase/firestore";
import {
  trimOpeningBookForSync,
  type OpeningBookEdge,
} from "@grounded-chess/chess-core";
import {
  aiCacheDocId,
  newestPerModel,
  orderCacheHits,
  readCachedAiAnswer,
  type AiAnswerCache,
  type AiCacheHit,
  type AiCacheLookupOptions,
  type CachedAiAnswer,
} from "./answer-cache.js";
import { createLogger } from "./logger.js";
import type {
  AuthUserSummary,
  OpponentTwinProfile,
  PlatformKind,
  SyncedExerciseDoc,
  SyncedGameDoc,
  SyncedOpponentTwinDoc,
  SyncedTelemetryDoc,
  TelemetrySummary,
  TrainingExercise,
} from "./types.js";

const LOCAL_STORAGE_PREFIX = "grounded_chess_v1";

const log = createLogger("sync");

/**
 * Opening-book positions kept in the synced copy of a twin (Firestore and localStorage).
 * A 1,000-game import builds thousands of positions, which do not fit a Firestore document;
 * the full book stays on the device in IndexedDB.
 */
export const SYNCED_BOOK_POSITIONS = 400;

/** A twin's complete opening book, stored only on this device. */
export interface FullOpeningBook {
  openingBookWhite: Record<string, OpeningBookEdge[]>;
  openingBookBlack: Record<string, OpeningBookEdge[]>;
}

/** Device-local storage for complete opening books, keyed by "<uid>/<twinId>". */
export interface OpeningBookStore {
  put(key: string, book: FullOpeningBook): Promise<void>;
  /** Every stored book whose key starts with `prefix`. */
  getAll(prefix: string): Promise<Map<string, FullOpeningBook>>;
}

export class MemoryOpeningBookStore implements OpeningBookStore {
  private readonly books = new Map<string, FullOpeningBook>();

  async put(key: string, book: FullOpeningBook): Promise<void> {
    this.books.set(key, book);
  }

  async getAll(prefix: string): Promise<Map<string, FullOpeningBook>> {
    const out = new Map<string, FullOpeningBook>();
    for (const [key, book] of this.books) {
      if (key.startsWith(prefix)) out.set(key, book);
    }
    return out;
  }
}

const BOOK_DB_NAME = "grounded_chess_books";
const BOOK_DB_STORE = "books";

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

export class IndexedDbOpeningBookStore implements OpeningBookStore {
  private readonly factory: IDBFactory;
  private dbPromise: Promise<IDBDatabase> | null = null;

  constructor(factory: IDBFactory) {
    this.factory = factory;
  }

  private open(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      const request = this.factory.open(BOOK_DB_NAME, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(BOOK_DB_STORE)) {
          request.result.createObjectStore(BOOK_DB_STORE);
        }
      };
      this.dbPromise = requestToPromise(request).catch((err: unknown) => {
        this.dbPromise = null;
        throw err;
      });
    }
    return this.dbPromise;
  }

  async put(key: string, book: FullOpeningBook): Promise<void> {
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(BOOK_DB_STORE, "readwrite");
      tx.objectStore(BOOK_DB_STORE).put(book, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB write failed"));
      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB write aborted"));
    });
  }

  async getAll(prefix: string): Promise<Map<string, FullOpeningBook>> {
    const db = await this.open();
    const store = db.transaction(BOOK_DB_STORE, "readonly").objectStore(BOOK_DB_STORE);
    const range = IDBKeyRange.bound(prefix, `${prefix}\uffff`);
    const [keys, values] = await Promise.all([
      requestToPromise(store.getAllKeys(range)),
      requestToPromise(store.getAll(range)),
    ]);
    const out = new Map<string, FullOpeningBook>();
    keys.forEach((key, idx) => {
      if (typeof key === "string") out.set(key, values[idx] as FullOpeningBook);
    });
    return out;
  }
}

function createDefaultOpeningBookStore(): OpeningBookStore {
  try {
    if (typeof indexedDB !== "undefined" && typeof IDBKeyRange !== "undefined") {
      return new IndexedDbOpeningBookStore(indexedDB);
    }
  } catch {
    // Restricted storage environment.
  }
  return new MemoryOpeningBookStore();
}

/** The trimmed copy was saved, but the full opening book could not be stored on this device. */
export class FullBookStorageError extends Error {
  constructor(cause: unknown) {
    super(
      `Full opening book kept for this session only (${cause instanceof Error ? cause.message : String(cause)})`,
    );
    this.name = "FullBookStorageError";
  }
}

export function firestoreGamePath(uid: string, gameId: string): string {
  return `users/${uid}/games/${gameId}`;
}

export function firestoreExercisePath(uid: string, exerciseId: string): string {
  return `users/${uid}/exercises/${exerciseId}`;
}

export function firestoreOpponentPath(uid: string, opponentId: string): string {
  return `users/${uid}/opponents/${opponentId}`;
}

export function firestoreTelemetryPath(uid: string): string {
  return `users/${uid}/telemetry/latest`;
}

/** This account's saved answers: `users/{uid}/aiCache/{feature--hash--model}`. */
export function firestoreAiCachePath(uid: string, docId: string): string {
  return `users/${uid}/aiCache/${docId}`;
}

/** The shared, read-only demo answers (written only by the seeding account). */
export const PUBLIC_AI_CACHE_COLLECTION = "publicAiCache";

export function firestorePublicAiCachePath(docId: string): string {
  return `${PUBLIC_AI_CACHE_COLLECTION}/${docId}`;
}

/** Saved answers kept in local storage per account; the oldest go first. */
export const LOCAL_AI_CACHE_LIMIT = 120;

export function summarizeAuthUser(user: User | null): AuthUserSummary | null {
  if (!user) return null;
  return {
    uid: user.uid,
    isAnonymous: user.isAnonymous,
    displayName: user.displayName ?? null,
    email: user.email ?? null,
    photoURL: user.photoURL ?? null,
  };
}

/**
 * Ensures a Firebase user is signed in, falling back to zero-friction Anonymous Sign-In.
 */
export async function ensureSignedIn(auth: Auth): Promise<User> {
  if (auth.currentUser) {
    return auth.currentUser;
  }
  const existing = await new Promise<User | null>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        unsub();
        resolve(auth.currentUser);
      }
    }, 1500);
    const unsub = onAuthStateChanged(
      auth,
      (user) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          unsub();
          resolve(user);
        }
      },
      () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          unsub();
          resolve(null);
        }
      },
    );
  });
  if (existing) {
    return existing;
  }
  const cred = await signInAnonymously(auth);
  return cred.user;
}

/**
 * Interactive Google Sign-In via popup.
 */
export async function signInWithGoogle(auth: Auth): Promise<User> {
  const provider = new GoogleAuthProvider();
  const result = await signInWithPopup(auth, provider);
  return result.user;
}

/**
 * Upgrades an anonymous user to Google Sign-In via `linkWithPopup` so their saved games
 * and mistake exercises carry over seamlessly. If that Google account already exists,
 * switches cleanly to it.
 */
export async function linkOrSwitchAccount(auth: Auth): Promise<{
  user: User;
  action: "linked" | "switched" | "signed_in";
}> {
  const provider = new GoogleAuthProvider();
  const current = auth.currentUser;
  if (current && current.isAnonymous) {
    try {
      const linked = await linkWithPopup(current, provider);
      return { user: linked.user, action: "linked" };
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code;
      if (code === "auth/credential-already-in-use") {
        const credential = GoogleAuthProvider.credentialFromError(err as never);
        if (credential) {
          const switched = await signInWithCredential(auth, credential);
          return { user: switched.user, action: "switched" };
        }
        const switched = await signInWithPopup(auth, provider);
        return { user: switched.user, action: "switched" };
      }
      throw err;
    }
  }
  const signedIn = await signInWithPopup(auth, provider);
  return { user: signedIn.user, action: "signed_in" };
}

export async function signOutAccount(auth: Auth): Promise<void> {
  await signOut(auth);
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

class MemoryStorage implements StorageLike {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

function getDefaultStorage(): StorageLike {
  try {
    if (
      typeof window !== "undefined" &&
      typeof window.localStorage !== "undefined" &&
      typeof window.localStorage.getItem === "function" &&
      typeof window.localStorage.setItem === "function"
    ) {
      return window.localStorage;
    }
  } catch {
    // Restricted storage environment.
  }
  return new MemoryStorage();
}

function sanitizeFirestoreFields<T extends Record<string, unknown>>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      out[k] = v;
    }
  }
  return out as T;
}

export function exerciseToSyncedDoc(
  exercise: TrainingExercise,
  updatedAt = Date.now(),
): SyncedExerciseDoc {
  return {
    id: exercise.id,
    fen: exercise.fen,
    sideToMove: exercise.sideToMove,
    solutionUci: exercise.solutionUci,
    solutionSan: exercise.solutionSan,
    altSolutionsUci: [...exercise.altSolutionsUci],
    theme: exercise.theme,
    source: exercise.source,
    gameTitle: exercise.gameTitle,
    evalGainCp: exercise.evalGainCp,
    dueAt: exercise.dueAt,
    intervalIndex: exercise.intervalIndex,
    attempts: exercise.attempts,
    solved: exercise.solved,
    ...(exercise.lastResult && { lastResult: exercise.lastResult }),
    updatedAt,
  };
}

export interface GroundedSyncStoreOptions {
  db: Firestore | null;
  auth: Auth | null;
  platform?: PlatformKind;
  storage?: StorageLike;
  bookStore?: OpeningBookStore;
}

export interface SyncStoreInitResult {
  uid: string;
  mode: "firestore" | "local_storage";
  user: AuthUserSummary | null;
  /** Plain-English reason sign-in failed, or null when it worked or was not tried. */
  error: string | null;
}

/** Plain-English reason for a Firebase Auth failure, with the error code. */
export function describeAuthError(err: unknown): string {
  const code =
    err !== null && typeof err === "object" && "code" in err && typeof err.code === "string"
      ? err.code
      : null;
  switch (code) {
    case "auth/admin-restricted-operation":
    case "auth/operation-not-allowed":
      return `Anonymous sign-in is turned off in Firebase Authentication (${code}).`;
    case "auth/network-request-failed":
      return `Could not reach Firebase Authentication (${code}).`;
    case "auth/too-many-requests":
      return `Too many sign-in attempts from this device; try again later (${code}).`;
    case "auth/invalid-api-key":
    case "auth/api-key-not-valid.-please-pass-a-valid-api-key.":
      return `Firebase rejected this app's API key (${code}).`;
    case "auth/unauthorized-domain":
      return `This domain is not authorized for Firebase Authentication (${code}).`;
    case null: {
      const message = err instanceof Error ? err.message : String(err);
      return `Sign-in failed (${message}).`;
    }
    default:
      return `Sign-in failed (${code}).`;
  }
}

/** Firestore document fields: the record without its id, which is the document key. */
function documentFields<T extends { id: string }>(record: T): Omit<T, "id"> {
  const fields: Partial<T> = { ...record };
  delete fields.id;
  return fields as Omit<T, "id">;
}

/**
 * Cross-platform Firestore + Auth + Offline LocalStorage sync store.
 * Uses flat, Android-compatible document paths:
 * - `users/{uid}/games/{gameId}`
 * - `users/{uid}/exercises/{exerciseId}`
 * - `users/{uid}/opponents/{opponentId}`
 * - `users/{uid}/telemetry/latest`
 */
export class GroundedSyncStore {
  private readonly db: Firestore | null;
  private readonly auth: Auth | null;
  private readonly platform: PlatformKind;
  private readonly storage: StorageLike;
  private readonly bookStore: OpeningBookStore;
  /** Full books for the current uid, keyed by twin id; overlaid on every opponent read. */
  private fullBooks = new Map<string, FullOpeningBook>();
  private fullBooksUid: string | null = null;
  private fullBooksLoad: Promise<void> | null = null;
  private uid: string = "local-demo-user";
  private gamesListeners = new Set<(games: SyncedGameDoc[]) => void>();
  private exercisesListeners = new Set<(exercises: SyncedExerciseDoc[], complete: boolean) => void>();
  private opponentsListeners = new Set<(opponents: SyncedOpponentTwinDoc[]) => void>();
  private telemetryListeners = new Set<(telemetry: SyncedTelemetryDoc | null) => void>();

  constructor(options: GroundedSyncStoreOptions) {
    this.db = options.db;
    this.auth = options.auth;
    this.platform = options.platform ?? "web";
    this.storage = options.storage ?? getDefaultStorage();
    this.bookStore = options.bookStore ?? createDefaultOpeningBookStore();
  }

  private bookKey(twinId: string): string {
    return `${this.getUid()}/${twinId}`;
  }

  /** Loads this user's full books once per uid; a failed load leaves the synced copies in use. */
  private ensureFullBooks(): Promise<void> {
    const uid = this.getUid();
    if (this.fullBooksUid === uid && this.fullBooksLoad) return this.fullBooksLoad;
    this.fullBooksUid = uid;
    this.fullBooks = new Map();
    const prefix = `${uid}/`;
    this.fullBooksLoad = this.bookStore
      .getAll(prefix)
      .then((stored) => {
        if (this.fullBooksUid !== uid) return;
        for (const [key, book] of stored) {
          const twinId = key.slice(prefix.length);
          if (!this.fullBooks.has(twinId)) this.fullBooks.set(twinId, book);
        }
      })
      .catch((err: unknown) => {
        log.warn("Could not read the full opening books on this device; using the synced copies.", err);
      });
    return this.fullBooksLoad;
  }

  private withFullBook(docData: SyncedOpponentTwinDoc): SyncedOpponentTwinDoc {
    const full = this.fullBooks.get(docData.id);
    return full ? { ...docData, ...full } : docData;
  }

  private hasFullBookFor(docs: readonly SyncedOpponentTwinDoc[]): boolean {
    return docs.some((d) => this.fullBooks.has(d.id));
  }

  getMode(): "firestore" | "local_storage" {
    return this.db && this.auth ? "firestore" : "local_storage";
  }

  getUid(): string {
    return this.auth?.currentUser?.uid ?? this.uid;
  }

  /**
   * Signs in (anonymously when no account is remembered). On failure the store
   * keeps working from local storage and returns the reason, so the caller can
   * show it and call `init()` again later.
   */
  async init(): Promise<SyncStoreInitResult> {
    if (this.db && this.auth) {
      try {
        const user = await ensureSignedIn(this.auth);
        this.uid = user.uid;
        await this.ensureFullBooks();
        return {
          uid: user.uid,
          mode: "firestore",
          user: summarizeAuthUser(user),
          error: null,
        };
      } catch (err) {
        const reason = describeAuthError(err);
        log.warn(reason);
        await this.ensureFullBooks();
        return {
          uid: this.uid,
          mode: "local_storage",
          user: null,
          error: reason,
        };
      }
    }
    await this.ensureFullBooks();
    return {
      uid: this.uid,
      mode: "local_storage",
      user: null,
      error: null,
    };
  }

  private localKey(
    bucket: "games" | "exercises" | "opponents" | "telemetry" | "aiCache",
  ): string {
    return `${LOCAL_STORAGE_PREFIX}:${this.getUid()}:${bucket}`;
  }

  private readLocalMap<T>(
    bucket: "games" | "exercises" | "opponents" | "aiCache",
  ): Record<string, T> {
    try {
      const raw = this.storage.getItem(this.localKey(bucket));
      if (!raw) return {};
      const parsed = JSON.parse(raw) as Record<string, T>;
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  private writeLocalMap<T>(
    bucket: "games" | "exercises" | "opponents" | "aiCache",
    data: Record<string, T>,
  ): void {
    try {
      this.storage.setItem(this.localKey(bucket), JSON.stringify(data));
    } catch {
      // Ignore quota errors.
    }
  }

  private notifyLocalGames(): void {
    const games = Object.values(this.readLocalMap<SyncedGameDoc>("games")).sort(
      (a, b) => b.updatedAt - a.updatedAt,
    );
    for (const listener of this.gamesListeners) {
      listener(games);
    }
  }

  private notifyLocalExercises(): void {
    const exercises = Object.values(
      this.readLocalMap<SyncedExerciseDoc>("exercises"),
    ).sort((a, b) => a.dueAt - b.dueAt);
    for (const listener of this.exercisesListeners) {
      listener(exercises, true);
    }
  }

  private readLocalOpponents(): SyncedOpponentTwinDoc[] {
    return Object.values(
      this.readLocalMap<SyncedOpponentTwinDoc>("opponents"),
    ).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  private notifyLocalOpponents(): void {
    const opponents = this.readLocalOpponents().map((d) => this.withFullBook(d));
    for (const listener of this.opponentsListeners) {
      listener(opponents);
    }
  }

  private notifyLocalTelemetry(docData: SyncedTelemetryDoc | null): void {
    for (const listener of this.telemetryListeners) {
      listener(docData);
    }
  }

  async saveGame(
    game: Omit<SyncedGameDoc, "updatedAt" | "platform"> & {
      updatedAt?: number;
      platform?: PlatformKind;
    },
  ): Promise<SyncedGameDoc> {
    const record: SyncedGameDoc = {
      id: game.id,
      title: game.title,
      pgn: game.pgn,
      accuracyWhite: game.accuracyWhite,
      accuracyBlack: game.accuracyBlack,
      criticalCount: game.criticalCount,
      deepReviewSummary: game.deepReviewSummary,
      updatedAt: game.updatedAt ?? Date.now(),
      platform: game.platform ?? this.platform,
    };

    const local = this.readLocalMap<SyncedGameDoc>("games");
    local[record.id] = record;
    this.writeLocalMap("games", local);
    this.notifyLocalGames();

    if (this.db && this.auth?.currentUser) {
      const uid = this.auth.currentUser.uid;
      const ref = doc(this.db, "users", uid, "games", record.id);
      await setDoc(ref, sanitizeFirestoreFields(documentFields(record)), { merge: true });
    }
    return record;
  }

  async listGames(): Promise<SyncedGameDoc[]> {
    if (this.db && this.auth?.currentUser) {
      const uid = this.auth.currentUser.uid;
      const q = query(
        collection(this.db, "users", uid, "games"),
        orderBy("updatedAt", "desc"),
      );
      const snap = await getDocs(q);
      return snap.docs.map((d) => ({
        ...(d.data() as Omit<SyncedGameDoc, "id">),
        id: d.id,
      }));
    }
    return Object.values(this.readLocalMap<SyncedGameDoc>("games")).sort(
      (a, b) => b.updatedAt - a.updatedAt,
    );
  }

  subscribeGames(callback: (games: SyncedGameDoc[]) => void): () => void {
    if (this.db && this.auth?.currentUser) {
      const uid = this.auth.currentUser.uid;
      const q = query(
        collection(this.db, "users", uid, "games"),
        orderBy("updatedAt", "desc"),
      );
      return onSnapshot(
        q,
        (snap) => {
          const games: SyncedGameDoc[] = snap.docs.map((d) => ({
            ...(d.data() as Omit<SyncedGameDoc, "id">),
            id: d.id,
          }));
          callback(games);
        },
        () => {
          callback(
            Object.values(this.readLocalMap<SyncedGameDoc>("games")).sort(
              (a, b) => b.updatedAt - a.updatedAt,
            ),
          );
        },
      );
    }

    this.gamesListeners.add(callback);
    callback(
      Object.values(this.readLocalMap<SyncedGameDoc>("games")).sort(
        (a, b) => b.updatedAt - a.updatedAt,
      ),
    );
    return () => {
      this.gamesListeners.delete(callback);
    };
  }

  async saveExercise(
    exercise: TrainingExercise | SyncedExerciseDoc,
  ): Promise<SyncedExerciseDoc> {
    const record: SyncedExerciseDoc = {
      ...exerciseToSyncedDoc(exercise),
      updatedAt:
        "updatedAt" in exercise && typeof exercise.updatedAt === "number"
          ? exercise.updatedAt
          : Date.now(),
    };

    const local = this.readLocalMap<SyncedExerciseDoc>("exercises");
    local[record.id] = record;
    this.writeLocalMap("exercises", local);
    this.notifyLocalExercises();

    if (this.db && this.auth?.currentUser) {
      const uid = this.auth.currentUser.uid;
      const ref = doc(this.db, "users", uid, "exercises", record.id);
      await setDoc(ref, sanitizeFirestoreFields(documentFields(record)), { merge: true });
    }
    return record;
  }

  async saveExercises(
    exercises: Array<TrainingExercise | SyncedExerciseDoc>,
  ): Promise<SyncedExerciseDoc[]> {
    const now = Date.now();
    const records = exercises.map((ex) => ({
      ...exerciseToSyncedDoc(ex, now),
      updatedAt:
        "updatedAt" in ex && typeof ex.updatedAt === "number"
          ? ex.updatedAt
          : now,
    }));

    const local = this.readLocalMap<SyncedExerciseDoc>("exercises");
    for (const r of records) {
      local[r.id] = r;
    }
    this.writeLocalMap("exercises", local);
    this.notifyLocalExercises();

    if (this.db && this.auth?.currentUser && records.length > 0) {
      const uid = this.auth.currentUser.uid;
      const batch = writeBatch(this.db);
      for (const r of records) {
        const ref = doc(this.db, "users", uid, "exercises", r.id);
        batch.set(ref, sanitizeFirestoreFields(documentFields(r)), { merge: true });
      }
      await batch.commit();
    }
    return records;
  }

  async listExercises(): Promise<SyncedExerciseDoc[]> {
    if (this.db && this.auth?.currentUser) {
      const uid = this.auth.currentUser.uid;
      const snap = await getDocs(collection(this.db, "users", uid, "exercises"));
      return snap.docs
        .map((d) => ({
          ...(d.data() as Omit<SyncedExerciseDoc, "id">),
          id: d.id,
        }))
        .sort((a, b) => a.dueAt - b.dueAt);
    }
    return Object.values(
      this.readLocalMap<SyncedExerciseDoc>("exercises"),
    ).sort((a, b) => a.dueAt - b.dueAt);
  }

  /** A repeated review import must never replace the results of an existing drill. */
  async addNewExercises(exercises: TrainingExercise[]): Promise<SyncedExerciseDoc[]> {
    if (!exercises.length) return [];
    const uid = this.getUid();
    const local = this.readLocalMap<SyncedExerciseDoc>("exercises");
    const unique = new Map(exercises.filter((exercise) => !local[exercise.id]).map((e) => [e.id, e]));
    const records = Array.from(unique.values(), (exercise) => exerciseToSyncedDoc(exercise));
    if (!records.length) return [];
    const db = this.db;
    if (!db || !this.auth?.currentUser) return this.saveExercises(records);

    const refs = records.map((record) => doc(db, "users", uid, "exercises", record.id));
    const created = await runTransaction(db, async (transaction) => {
      // Read all documents before any writes. Firestore retries if another client changes one.
      const snapshots = await Promise.all(refs.map((ref) => transaction.get(ref)));
      return records.filter((record, index) => {
        if (snapshots[index]!.exists()) return false;
        transaction.set(refs[index]!, sanitizeFirestoreFields(documentFields(record)));
        return true;
      });
    });
    if (created.length && this.getUid() === uid) {
      const latest = this.readLocalMap<SyncedExerciseDoc>("exercises");
      for (const record of created) latest[record.id] ??= record;
      this.writeLocalMap("exercises", latest);
    }
    return created;
  }

  subscribeExercises(
    callback: (exercises: SyncedExerciseDoc[], complete: boolean) => void,
  ): () => void {
    if (this.db && this.auth?.currentUser) {
      const uid = this.auth.currentUser.uid;
      const colRef = collection(this.db, "users", uid, "exercises");
      let receivedHistory = false;
      return onSnapshot(
        colRef,
        { includeMetadataChanges: true },
        (snap) => {
          const exercises: SyncedExerciseDoc[] = snap.docs
            .map((d) => ({
              ...(d.data() as Omit<SyncedExerciseDoc, "id">),
              id: d.id,
            }))
            .sort((a, b) => a.dueAt - b.dueAt);
          // An optimistic update after the first server read belongs to this session.
          // Keep the learner's next first move eligible while that write is acknowledged.
          receivedHistory ||= !snap.metadata.fromCache && !snap.metadata.hasPendingWrites;
          callback(exercises, receivedHistory);
        },
        () => {
          callback(
            Object.values(
              this.readLocalMap<SyncedExerciseDoc>("exercises"),
            ).sort((a, b) => a.dueAt - b.dueAt),
            false,
          );
        },
      );
    }

    this.exercisesListeners.add(callback);
    callback(
      Object.values(this.readLocalMap<SyncedExerciseDoc>("exercises")).sort(
        (a, b) => a.dueAt - b.dueAt,
      ),
      true,
    );
    return () => {
      this.exercisesListeners.delete(callback);
    };
  }

  async syncTelemetry(
    summary: Pick<TelemetrySummary, "onDeviceCalls" | "inCloudCalls">,
  ): Promise<SyncedTelemetryDoc> {
    const record: SyncedTelemetryDoc = {
      totalOnDeviceCalls: summary.onDeviceCalls,
      totalCloudCalls: summary.inCloudCalls,
      lastPlatform: this.platform,
      updatedAt: Date.now(),
    };

    try {
      this.storage.setItem(this.localKey("telemetry"), JSON.stringify(record));
    } catch {
      // Ignore quota errors.
    }
    this.notifyLocalTelemetry(record);

    if (this.db && this.auth?.currentUser) {
      const uid = this.auth.currentUser.uid;
      const ref = doc(this.db, "users", uid, "telemetry", "latest");
      await setDoc(ref, record, { merge: true });
    }
    return record;
  }

  async getLatestTelemetry(): Promise<SyncedTelemetryDoc | null> {
    if (this.db && this.auth?.currentUser) {
      const uid = this.auth.currentUser.uid;
      const snap = await getDoc(doc(this.db, "users", uid, "telemetry", "latest"));
      if (snap.exists()) {
        return snap.data() as SyncedTelemetryDoc;
      }
      return null;
    }
    try {
      const raw = this.storage.getItem(this.localKey("telemetry"));
      return raw ? (JSON.parse(raw) as SyncedTelemetryDoc) : null;
    } catch {
      return null;
    }
  }

  subscribeTelemetry(
    callback: (telemetry: SyncedTelemetryDoc | null) => void,
  ): () => void {
    if (this.db && this.auth?.currentUser) {
      const uid = this.auth.currentUser.uid;
      const ref = doc(this.db, "users", uid, "telemetry", "latest");
      return onSnapshot(
        ref,
        (snap) => {
          callback(snap.exists() ? (snap.data() as SyncedTelemetryDoc) : null);
        },
        () => {
          void this.getLatestTelemetry().then(callback);
        },
      );
    }

    this.telemetryListeners.add(callback);
    void this.getLatestTelemetry().then(callback);
    return () => {
      this.telemetryListeners.delete(callback);
    };
  }

  /**
   * Saves one verified answer for later: in local storage (capped at
   * `LOCAL_AI_CACHE_LIMIT`, oldest dropped) and, when signed in, in Firestore
   * under `users/{uid}/aiCache/{feature--hash--model}`.
   */
  async saveAiAnswer(entry: CachedAiAnswer): Promise<void> {
    const docId = aiCacheDocId(entry.requestId, entry.modelId);
    const local = this.readLocalMap<CachedAiAnswer>("aiCache");
    local[docId] = entry;
    const kept = Object.entries(local)
      .sort(([, a], [, b]) => (b?.savedAt ?? 0) - (a?.savedAt ?? 0))
      .slice(0, LOCAL_AI_CACHE_LIMIT);
    this.writeLocalMap("aiCache", Object.fromEntries(kept));

    if (this.db && this.auth?.currentUser) {
      const uid = this.auth.currentUser.uid;
      await setDoc(doc(this.db, "users", uid, "aiCache", docId), entry);
    }
  }

  /**
   * This account's saved answers for one request: local storage, then
   * Firestore (only its offline cache when `localOnly`). Every stored record
   * is checked by `readCachedAiAnswer`; the newest answer per model is kept.
   * The Firestore read has its own limit: when it is slow or fails, the
   * answers in local storage are still returned.
   */
  async findAiAnswers(
    requestId: string,
    options: AiCacheLookupOptions,
  ): Promise<CachedAiAnswer[]> {
    const local = Object.entries(this.readLocalMap<unknown>("aiCache")).flatMap(([docId, raw]) => {
      const entry = readCachedAiAnswer(raw, requestId);
      return entry && aiCacheDocId(entry.requestId, entry.modelId) === docId ? [entry] : [];
    });
    let remote: CachedAiAnswer[] = [];
    try {
      remote = await withinLimit(
        this.readFirestoreAiAnswers(requestId, options),
        AI_CACHE_REMOTE_READ_LIMIT_MS,
        "Reading this account's saved answers from Firestore",
      );
    } catch (err) {
      log.warn("Could not read this account's saved answers from Firestore; using the ones on this device.", err);
    }
    return newestPerModel([...local, ...remote]);
  }

  /** This account's saved answers for one request in Firestore; none when not signed in. */
  readFirestoreAiAnswers(
    requestId: string,
    options: AiCacheLookupOptions,
  ): Promise<CachedAiAnswer[]> {
    if (!this.db || !this.auth?.currentUser) return Promise.resolve([]);
    const uid = this.auth.currentUser.uid;
    return readAiCacheQuery(
      query(collection(this.db, "users", uid, "aiCache"), where("requestId", "==", requestId)),
      requestId,
      options.localOnly,
    );
  }

  /**
   * The shared demo answers for one request, from `publicAiCache` (only
   * Firestore's offline cache when `localOnly`). Anyone may read them; only
   * the seeding account may write them (see firestore.rules).
   */
  async findPublicAiAnswers(
    requestId: string,
    options: AiCacheLookupOptions,
  ): Promise<CachedAiAnswer[]> {
    if (!this.db) return [];
    return newestPerModel(
      await readAiCacheQuery(
        query(collection(this.db, PUBLIC_AI_CACHE_COLLECTION), where("requestId", "==", requestId)),
        requestId,
        options.localOnly,
      ),
    );
  }

  /**
   * Saves a twin: the complete opening book goes to this device (IndexedDB), while
   * localStorage and Firestore get a copy trimmed to `SYNCED_BOOK_POSITIONS` positions.
   * Reads overlay the full book again, so play never falls back to the trimmed copy here.
   * Returns the synced (trimmed) record; throws `FullBookStorageError` after a successful
   * sync if only the device copy of the full book failed.
   */
  async saveOpponentTwin(
    twin: OpponentTwinProfile & {
      updatedAt?: number;
      platform?: PlatformKind;
    },
  ): Promise<SyncedOpponentTwinDoc> {
    await this.ensureFullBooks();
    const full: FullOpeningBook = {
      openingBookWhite: twin.openingBookWhite,
      openingBookBlack: twin.openingBookBlack,
    };
    this.fullBooks.set(twin.id, full);
    let deviceError: unknown = null;
    try {
      await this.bookStore.put(this.bookKey(twin.id), full);
    } catch (err) {
      deviceError = err;
    }

    const compact = trimOpeningBookForSync(twin, SYNCED_BOOK_POSITIONS);
    const record: SyncedOpponentTwinDoc = sanitizeFirestoreFields({
      ...compact,
      updatedAt: twin.updatedAt ?? Date.now(),
      platform: twin.platform ?? this.platform,
    });

    const local = this.readLocalMap<SyncedOpponentTwinDoc>("opponents");
    local[record.id] = record;
    this.writeLocalMap("opponents", local);
    this.notifyLocalOpponents();

    if (this.db && this.auth?.currentUser) {
      const uid = this.auth.currentUser.uid;
      const ref = doc(this.db, "users", uid, "opponents", record.id);
      await setDoc(ref, sanitizeFirestoreFields(documentFields(record)), { merge: true });
    }
    if (deviceError !== null) {
      throw new FullBookStorageError(deviceError);
    }
    return record;
  }

  async listOpponentTwins(): Promise<SyncedOpponentTwinDoc[]> {
    await this.ensureFullBooks();
    if (this.db && this.auth?.currentUser) {
      const uid = this.auth.currentUser.uid;
      const q = query(
        collection(this.db, "users", uid, "opponents"),
        orderBy("updatedAt", "desc"),
      );
      const snap = await getDocs(q);
      return snap.docs.map((d) =>
        this.withFullBook({
          ...(d.data() as Omit<SyncedOpponentTwinDoc, "id">),
          id: d.id,
        }),
      );
    }
    return this.readLocalOpponents().map((d) => this.withFullBook(d));
  }

  subscribeOpponentTwins(
    callback: (opponents: SyncedOpponentTwinDoc[]) => void,
  ): () => void {
    let active = true;
    let latest: SyncedOpponentTwinDoc[] = [];
    const emit = (docs: SyncedOpponentTwinDoc[]) => {
      latest = docs;
      callback(docs.map((d) => this.withFullBook(d)));
    };
    // Full books load asynchronously; re-emit once if they change what the listener saw.
    void this.ensureFullBooks().then(() => {
      if (active && this.hasFullBookFor(latest)) emit(latest);
    });

    if (this.db && this.auth?.currentUser) {
      const uid = this.auth.currentUser.uid;
      const q = query(
        collection(this.db, "users", uid, "opponents"),
        orderBy("updatedAt", "desc"),
      );
      const unsub = onSnapshot(
        q,
        (snap) => {
          emit(
            snap.docs.map((d) => ({
              ...(d.data() as Omit<SyncedOpponentTwinDoc, "id">),
              id: d.id,
            })),
          );
        },
        () => {
          emit(this.readLocalOpponents());
        },
      );
      return () => {
        active = false;
        unsub();
      };
    }

    const listener = (docs: SyncedOpponentTwinDoc[]) => {
      latest = docs;
      callback(docs);
    };
    this.opponentsListeners.add(listener);
    emit(this.readLocalOpponents());
    return () => {
      active = false;
      this.opponentsListeners.delete(listener);
    };
  }
}

/** Reads one saved-answer query, keeping only well-formed records whose document id matches them. */
async function readAiCacheQuery(
  aiQuery: Query,
  requestId: string,
  localOnly: boolean,
): Promise<CachedAiAnswer[]> {
  const snap: QuerySnapshot = localOnly ? await getDocsFromCache(aiQuery) : await getDocs(aiQuery);
  return snap.docs.flatMap((d) => {
    const entry = readCachedAiAnswer(d.data(), requestId);
    return entry && aiCacheDocId(entry.requestId, entry.modelId) === d.id ? [entry] : [];
  });
}

/** Each saved-answer layer gets this long, so a slow one does not hold back the other. */
export const AI_CACHE_LAYER_LIMIT_MS = 3_000;

/** This account's Firestore read stops earlier than its layer, so local answers still arrive in time. */
export const AI_CACHE_REMOTE_READ_LIMIT_MS = 2_500;

function withinLimit<T>(work: Promise<T>, limitMs: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((neverResolves, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took longer than ${limitMs} ms.`)), limitMs);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

/**
 * Saved answers backed by the sync store: this account's answers (local
 * storage and Firestore) first, then the shared demo answers. Each layer has
 * its own time limit; a layer that cannot be read in time is skipped and
 * logged, and the lookup fails only when both fail. The store is read
 * through a getter because the app replaces it once Firebase is ready.
 */
export class SyncStoreAiAnswerCache implements AiAnswerCache {
  private readonly getStore: () => GroundedSyncStore | null;
  private readonly layerLimitMs: number;

  constructor(getStore: () => GroundedSyncStore | null, layerLimitMs = AI_CACHE_LAYER_LIMIT_MS) {
    this.getStore = getStore;
    this.layerLimitMs = layerLimitMs;
  }

  async find(requestId: string, options: AiCacheLookupOptions): Promise<AiCacheHit[]> {
    const store = this.getStore();
    if (!store) return [];
    const [own, shared] = await Promise.allSettled([
      withinLimit(store.findAiAnswers(requestId, options), this.layerLimitMs, "Reading this account's saved answers"),
      withinLimit(store.findPublicAiAnswers(requestId, options), this.layerLimitMs, "Reading the shared demo answers"),
    ]);
    if (own.status === "rejected" && shared.status === "rejected") {
      throw own.reason instanceof Error ? own.reason : new Error(String(own.reason));
    }
    if (own.status === "rejected") log.warn("Could not read this account's saved answers.", own.reason);
    if (shared.status === "rejected") log.warn("Could not read the shared demo answers.", shared.reason);
    return orderCacheHits([
      ...(own.status === "fulfilled" ? own.value : []).map(
        (entry): AiCacheHit => ({ entry, layer: "user" }),
      ),
      ...(shared.status === "fulfilled" ? shared.value : []).map(
        (entry): AiCacheHit => ({ entry, layer: "public" }),
      ),
    ]);
  }

  async save(entry: CachedAiAnswer): Promise<void> {
    const store = this.getStore();
    if (store) await store.saveAiAnswer(entry);
  }
}
