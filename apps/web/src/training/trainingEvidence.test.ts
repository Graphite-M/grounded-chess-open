import { describe, expect, it } from "vitest";
import {
  hadPreexistingTrainingDataAtStartup,
  hasPreexistingTrainingData,
  initializeTrainingEvidence,
  markHistoricalTrainingPositions,
  registerFreshTrainingPosition,
  recordTrainingHint,
  recordTrainingMove,
  snapshotTrainingHistoryAtStartup,
  trainingPositionKey,
  type TrainingEvidenceStorage,
} from "./trainingEvidence.js";

function memoryStorage(
  initial: Record<string, string> = {},
): TrainingEvidenceStorage & Pick<Storage, "length" | "key"> {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    get length() {
      return values.size;
    },
    key: (index: number) => Array.from(values.keys())[index] ?? null,
  };
}

describe("persistent first-try evidence", () => {
  it("recognizes the real legacy sync key and keeps fresh-install starter moves measurable", () => {
    const starter = trainingPositionKey("8/8/8/8/8/8/4k3/4K3 w - - 0 1");
    const legacy = memoryStorage({ "grounded_chess_v1:local-demo-user:games": "[]" });
    expect(hasPreexistingTrainingData(legacy)).toBe(true);
    expect(hadPreexistingTrainingDataAtStartup(legacy)).toBe(true);
    initializeTrainingEvidence([starter], legacy);
    expect(recordTrainingMove(starter, true, legacy).unhintedFirstMoves).toBe(0);
    expect(hasPreexistingTrainingData(memoryStorage({ grounded_chess_v1_legacy_games: "[]" }))).toBe(true);

    const fresh = memoryStorage();
    expect(snapshotTrainingHistoryAtStartup(fresh)).toBe(false);
    fresh.setItem("grounded_chess_v1:local-demo-user:games", "[]");
    expect(hadPreexistingTrainingDataAtStartup(fresh)).toBe(false);
    initializeTrainingEvidence([], fresh);
    expect(recordTrainingMove(starter, true, fresh).unhintedFirstMoves).toBe(1);
  });

  it("uses a stable position identity without storing the FEN", () => {
    expect(trainingPositionKey("8/8/8/8/8/8/4k3/4K3 w - - 0 1"))
      .toBe(trainingPositionKey("8/8/8/8/8/8/4k3/4K3 w - - 12 9"));
    expect(trainingPositionKey("8/8/8/8/8/8/4k3/4K3 w - - 0 1"))
      .not.toBe(trainingPositionKey("8/8/8/8/8/8/4k3/4K3 b - - 0 1"));
  });

  it("keeps old positions unknown while a new drill remains measurable", () => {
    const storage = memoryStorage();
    const oldPosition = trainingPositionKey("8/8/8/8/8/8/4k3/4K3 w - - 0 1");
    const newPosition = trainingPositionKey("8/8/8/8/8/8/4k3/4K3 b - - 0 1");
    initializeTrainingEvidence([oldPosition], storage);
    const afterOldMove = recordTrainingMove(oldPosition, true, storage);
    const afterSeedMove = recordTrainingMove(newPosition, true, storage);
    expect(afterOldMove.unhintedFirstMoves).toBe(0);
    expect(afterSeedMove).toMatchObject({ uniqueFreshPositions: 1, unhintedCorrect: 1, unhintedFirstMoves: 1 });
  });

  it("keeps a just-created drill measurable even if baseline initialization happens afterward", () => {
    const storage = memoryStorage();
    const oldPosition = trainingPositionKey("8/8/8/8/8/8/4k3/4K3 w - - 0 1");
    const newPosition = trainingPositionKey("8/8/8/8/8/8/4k3/4K3 b - - 0 1");
    registerFreshTrainingPosition(newPosition, storage);
    initializeTrainingEvidence([oldPosition, newPosition], storage);

    expect(recordTrainingMove(oldPosition, true, storage).unhintedFirstMoves).toBe(0);
    expect(recordTrainingMove(newPosition, true, storage)).toMatchObject({
      uniqueFreshPositions: 1,
      unhintedCorrect: 1,
      unhintedFirstMoves: 1,
    });
  });

  it("preserves a wrong first move and records a later correct recovery across reloads", () => {
    const storage = memoryStorage();
    const key = trainingPositionKey("8/8/8/8/8/8/4k3/4K3 b - - 0 1");
    recordTrainingMove(key, false, storage);
    const afterReload = initializeTrainingEvidence([key], storage);
    expect(afterReload.unhintedFirstMoves).toBe(1);
    const recovered = recordTrainingMove(key, true, storage);
    expect(recovered).toMatchObject({ unhintedCorrect: 0, unhintedFirstMoves: 1, solvedAfterFirstMiss: 1 });
    const afterSecondReload = initializeTrainingEvidence([key], storage);
    expect(afterSecondReload).toMatchObject({ unhintedCorrect: 0, unhintedFirstMoves: 1, solvedAfterFirstMiss: 1 });
  });

  it("counts a hint before the first move separately from unhinted first tries", () => {
    const storage = memoryStorage();
    const key = trainingPositionKey("8/8/8/8/8/8/4k3/4K3 b - - 0 1");
    recordTrainingHint(key, storage);
    initializeTrainingEvidence([key], storage);
    const afterMove = recordTrainingMove(key, true, storage);
    expect(afterMove).toMatchObject({
      uniqueFreshPositions: 1,
      hintedBeforeFirstMove: 1,
      unhintedCorrect: 0,
      unhintedFirstMoves: 0,
    });
  });

  it("does not turn corrupt or unavailable storage into a fresh metric", () => {
    const corrupt: TrainingEvidenceStorage = {
      getItem: () => "not-json",
      setItem: () => { throw new Error("must not overwrite"); },
    };
    expect(initializeTrainingEvidence([], corrupt).available).toBe(false);
    expect(recordTrainingMove("anything", true, null).available).toBe(false);
  });

  it("marks a late arriving previously attempted drill as historical", () => {
    const storage = memoryStorage();
    const latePosition = trainingPositionKey("8/8/8/8/8/8/4k3/4K3 b - - 0 1");
    initializeTrainingEvidence([], storage);
    markHistoricalTrainingPositions([latePosition], storage);
    expect(recordTrainingMove(latePosition, true, storage).unhintedFirstMoves).toBe(0);
  });
});
