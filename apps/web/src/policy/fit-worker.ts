import { getPolicy } from "./runtime";
import type { PolicyRow } from "./model.mjs";

self.onmessage = async (event: MessageEvent<PolicyRow[]>) => {
  try { self.postMessage({ vector: (await getPolicy()).fit(event.data) }); }
  catch { self.postMessage({ error: "Player-style fitting unavailable" }); }
};
