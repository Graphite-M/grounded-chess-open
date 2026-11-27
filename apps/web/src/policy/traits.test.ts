import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import { encodePosition, moveIndex, preferredMove } from "./encoding.mjs";
import { chooseWithStyle, decodeTraits, fitTraits } from "./traits.mjs";

const fen = new Chess().fen();
const row = encodePosition(fen, [], 1600);
const candidates = ["g1f3", "b1c3"];
const logits = new Float32Array(4096);

describe("local move preferences", () => {
  it("uses different recorded choices to rank the same R9 candidates", () => {
    const neutral = {
      unknown: [], fit: () => null, scores: () => logits,
      scoresBatch: (rows: unknown[]) => new Float32Array(4096 * rows.length),
    };
    for (const uci of candidates) {
      const fit = fitTraits([{ fen, uci, prev: [] }], [], neutral, 1600)!;
      const profile = decodeTraits(fit.coefficients);
      expect(fit.examples).toBe(1);
      expect(chooseWithStyle(candidates, logits, row, false, profile)).toBe(uci);
      expect(chooseWithStyle(["e2e4"], logits, row, false, profile)).toBe("e2e4");
    }
  });

  it("retains the previous selector for legacy and unreadable profiles", () => {
    const scores = logits.slice();
    scores[moveIndex("b1c3", false)] = 1;
    for (const saved of [undefined, "", "broken"]) {
      const profile = decodeTraits(saved);
      expect(profile).toBeNull();
      expect(chooseWithStyle(candidates, scores, row, false, profile))
        .toBe(preferredMove(candidates, scores, false));
    }
  });
});
