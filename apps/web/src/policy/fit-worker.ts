import { getPolicy } from "./runtime";
import { fitTraits, type StyleRecord } from "./traits.mjs";
import type { PolicyRow } from "./model.mjs";

interface FitRequest {
  rows: PolicyRow[];
  styleRows: StyleRecord[];
  rating: number;
}

self.onmessage = async ({ data }: MessageEvent<FitRequest>) => {
  try {
    const model = await getPolicy();
    const vector = model.fit(data.rows);
    if (!vector) throw new Error("No fitting examples");
    let traits;
    try {
      traits = fitTraits(data.styleRows, vector, model, data.rating);
    } catch {
      // A legacy vector still personalizes play when the extra fit is unavailable.
    }
    self.postMessage({ vector, traits });
  } catch {
    self.postMessage({ error: "Player-style fitting unavailable" });
  }
};
