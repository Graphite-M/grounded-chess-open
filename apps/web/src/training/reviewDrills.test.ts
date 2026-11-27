import { describe, expect, it } from "vitest";
import { freshReviewDrills } from "./reviewDrills.js";

const firstFen = "8/8/8/8/8/8/4k3/4K3 w - - 0 1";
const samePositionDifferentClock = "8/8/8/8/8/8/4k3/4K3 w - - 10 4";
const newFen = "8/8/8/8/8/8/4k3/4K3 b - - 0 1";

describe("review drill additions", () => {
  it("does not re-save an existing review drill or reset its progress", () => {
    const existing = [
      {
        id: "same-id",
        fen: firstFen,
        attempts: 4,
        solved: 2,
        intervalIndex: 3,
        dueAt: 12345,
        lastResult: "wrong",
      },
    ];
    const extracted = [
      { id: "same-id", fen: firstFen },
      { id: "new-id", fen: newFen },
    ];

    expect(freshReviewDrills(extracted, existing)).toEqual([
      { id: "new-id", fen: newFen },
    ]);
    expect(existing[0]).toMatchObject({
      attempts: 4,
      solved: 2,
      intervalIndex: 3,
      dueAt: 12345,
      lastResult: "wrong",
    });
  });

  it("treats the same board under another id as an existing first-try position", () => {
    expect(
      freshReviewDrills(
        [{ id: "new-id", fen: samePositionDifferentClock }],
        [{ id: "old-id", fen: firstFen }],
      ),
    ).toEqual([]);
  });

  it("adds each new position once when extracted drills contain duplicates", () => {
    expect(
      freshReviewDrills(
        [
          { id: "first", fen: firstFen },
          { id: "duplicate", fen: samePositionDifferentClock },
          { id: "second", fen: newFen },
        ],
        [],
      ),
    ).toEqual([
      { id: "first", fen: firstFen },
      { id: "second", fen: newFen },
    ]);
  });
});
