import { describe, expect, it } from "vitest";
import { isNanoCheckRequested, nanoCheckFileName } from "./nanoCheckRoute";

describe("The Gemini Nano check route", () => {
  it("opens only for the nano-check query key", () => {
    expect(isNanoCheckRequested("?nano-check")).toBe(true);
    expect(isNanoCheckRequested("?foo=1&nano-check=1")).toBe(true);
    expect(isNanoCheckRequested("")).toBe(false);
    expect(isNanoCheckRequested("?nano")).toBe(false);
    expect(isNanoCheckRequested("?check=nano-check")).toBe(false);
  });

  it("names the results file after the finish time", () => {
    expect(nanoCheckFileName("2026-11-28T10:30:00.123Z")).toBe("nano-check-2026-11-28T10-30-00.json");
  });
});
