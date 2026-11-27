/** Vite (and so Vitest) loads a file's text with the `?raw` suffix. */
declare module "*?raw" {
  const text: string;
  export default text;
}
