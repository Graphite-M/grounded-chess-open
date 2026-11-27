import type { TrainingExercise } from "@grounded-chess/chess-core";
import { trainingPositionKey } from "./trainingEvidence";

type PositionRecord = Pick<TrainingExercise, "id" | "fen">;

/** Keep review re-adds idempotent, including the same board under another drill id. */
export function freshReviewDrills<T extends PositionRecord>(
  extracted: readonly T[],
  existing: readonly PositionRecord[],
): T[] {
  const existingIds = new Set(existing.map((exercise) => exercise.id));
  const existingPositions = new Set(
    existing.map((exercise) => trainingPositionKey(exercise.fen)),
  );
  const addedPositions = new Set<string>();

  return extracted.filter((exercise) => {
    const positionKey = trainingPositionKey(exercise.fen);
    if (existingIds.has(exercise.id) || existingPositions.has(positionKey) || addedPositions.has(positionKey)) {
      return false;
    }
    addedPositions.add(positionKey);
    return true;
  });
}
