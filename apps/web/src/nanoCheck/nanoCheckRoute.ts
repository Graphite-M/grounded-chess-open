/** The Gemini Nano check page opens only for a URL with the `nano-check` query key (`?nano-check`). */
export function isNanoCheckRequested(search: string): boolean {
  return new URLSearchParams(search).has("nano-check");
}

/** The file name of the downloaded results, e.g. `nano-check-2026-11-28T10-30-00.json`. */
export function nanoCheckFileName(finishedAt: string): string {
  return `nano-check-${finishedAt.slice(0, 19).replace(/:/g, "-")}.json`;
}
