import { gradeExerciseAttempt, STARTER_EXERCISES } from "@grounded-chess/chess-core";
import type { Auth } from "firebase/auth";
import type { Firestore } from "firebase/firestore";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GroundedSyncStore } from "../src/sync-store.js";

const firebase = vi.hoisted(() => ({
  onSnapshot: vi.fn(),
  runTransaction: vi.fn(),
}));
vi.mock("firebase/firestore", async (original) => ({
  ...await original<typeof import("firebase/firestore")>(),
  collection: () => ({}),
  doc: (_db: unknown, ...path: string[]) => path.at(-1),
  ...firebase,
}));

const first = STARTER_EXERCISES[0]!;
const second = STARTER_EXERCISES[1]!;
const progress = { ...first, attempts: 7, solved: 4, intervalIndex: 3, dueAt: 123456 };
const auth = { currentUser: { uid: "synthetic" } } as unknown as Auth;
const remote = () => new GroundedSyncStore({ db: {} as Firestore, auth });
const snap = (fromCache: boolean, hasPendingWrites: boolean, existing: boolean) => ({
  metadata: { fromCache, hasPendingWrites },
  docs: existing ? [{ id: first.id, data: () => progress }] : [],
});

beforeEach(() => vi.clearAllMocks());

describe("review imports and training history", () => {
  it("waits for server history after an empty cache and observes metadata-only changes", () => {
    const callback = vi.fn();
    remote().subscribeExercises(callback);
    const [, options, next, error] = firebase.onSnapshot.mock.calls[0]!;
    expect(options).toEqual({ includeMetadataChanges: true });
    next(snap(true, false, false));
    next(snap(true, false, true));
    next(snap(false, true, true));
    next(snap(false, false, true));
    expect(callback.mock.calls.map(([rows, complete]) => [rows.length, complete]))
      .toEqual([[0, false], [1, false], [1, false], [1, true]]);
    expect(callback.mock.lastCall?.[0][0]).toMatchObject(progress);
    error(new Error("Unavailable"));
    expect(callback.mock.lastCall?.[1]).toBe(false);
  });

  it("keeps a concurrently created remote drill and adds only the missing one", async () => {
    const get = vi.fn(async (id: string) => ({ exists: () => id === first.id }));
    const set = vi.fn();
    firebase.runTransaction.mockImplementation(async (_db, transaction) => transaction({ get, set }));
    const added = await remote().addNewExercises([first, second, second]);
    expect(added.map((item) => item.id)).toEqual([second.id]);
    expect(set).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledWith(second.id, expect.objectContaining({ attempts: second.attempts }));
  });

  it("keeps first-try tracking live while a previous answer saves, then resets on a new subscription", () => {
    const callback = vi.fn();
    const store = remote();
    store.subscribeExercises(callback);
    const next = firebase.onSnapshot.mock.calls[0]![2];
    next(snap(false, false, false));
    next(snap(false, true, true));
    next(snap(true, false, true));
    expect(callback.mock.calls.map(([, received]) => received)).toEqual([true, true, true]);
    store.subscribeExercises(callback);
    firebase.onSnapshot.mock.calls[1]![2](snap(true, false, false));
    expect(callback.mock.lastCall).toEqual([[], false]);
  });

  it("does not mark a failed cloud addition as locally saved", async () => {
    const storage = { getItem: () => null, setItem: vi.fn() };
    const store = new GroundedSyncStore({ db: {} as Firestore, auth, storage });
    firebase.runTransaction.mockRejectedValueOnce(new Error("Disconnected"));
    await expect(store.addNewExercises([first])).rejects.toThrow("Disconnected");
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it("keeps local-only practice and never resets an already attempted drill", async () => {
    const store = new GroundedSyncStore({ db: null, auth: null });
    const callback = vi.fn();
    store.subscribeExercises(callback);
    expect(callback).toHaveBeenCalledWith([], true);
    await store.saveExercise(progress);
    const added = await store.addNewExercises([first, second]);
    expect(added.map((item) => item.id)).toEqual([second.id]);
    expect((await store.listExercises()).find((item) => item.id === first.id)).toMatchObject(progress);
    expect(callback.mock.lastCall?.[1]).toBe(true);
  });

  it("advances a correct repetition after reload, including unambiguous older records", async () => {
    const store = new GroundedSyncStore({ db: null, auth: null });
    const once = gradeExerciseAttempt(first, first.solutionUci, 1000);
    await store.saveExercise(once.exercise);
    const [saved] = await store.listExercises();
    expect(saved!.lastResult).toBe("correct");
    expect(gradeExerciseAttempt(saved!, first.solutionUci, 2000).exercise.intervalIndex).toBe(1);
    const older = { ...saved!, lastResult: undefined };
    expect(gradeExerciseAttempt(older, first.solutionUci, 2000).exercise.intervalIndex).toBe(1);
    const unknown = { ...older, attempts: 3, solved: 1 };
    expect(gradeExerciseAttempt(unknown, first.solutionUci, 2000).exercise.intervalIndex).toBe(0);
  });
});
