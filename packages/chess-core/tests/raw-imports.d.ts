/** Vite (and therefore Vitest) loads checked-in fixture text with the `?raw` suffix. */
declare module "*?raw" {
  const text: string;
  export default text;
}
