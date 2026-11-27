import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { TelemetryEntry } from "@grounded-chess/hybrid-ai";
import { RouteLogEntry } from "./RouteLogEntry";

const BASE_ENTRY: TelemetryEntry = {
  id: "tel-1",
  timestamp: Date.UTC(2026, 10, 25, 12, 1, 33),
  task: "scouting_report",
  source: "in_cloud",
  modelSource: "in_cloud",
  rejected: false,
  modelId: "gemini-3.5-flash-lite",
  modelLabel: "gemini-3.5-flash-lite (cloud scouting)",
  savedAnswer: null,
  requestedMode: "prefer_in_cloud",
  latencyMs: 26068,
  online: true,
  groundedPassed: true,
};

function visibleText(markup: string): string {
  return markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

describe("Route log entry", () => {
  it("shows the fallback reason as visible text, not only as a tooltip", () => {
    const reason =
      "gemini-4-hydrogen is over its daily request quota (429). gemini-3.5-flash-lite answered instead.";
    const text = visibleText(
      renderToStaticMarkup(<RouteLogEntry entry={{ ...BASE_ENTRY, fallbackReason: reason }} />),
    );
    expect(text).toContain(reason);
    expect(text).toContain("gemini-3.5-flash-lite (cloud scouting)");
    expect(text).toContain("26068 ms");
  });

  it("shows why the offline coach answered", () => {
    const reason =
      "Cloud answer rejected: named a move not in the checked facts for this move (Qxf7). The offline coach answered.";
    const markup = renderToStaticMarkup(
      <RouteLogEntry
        entry={{
          ...BASE_ENTRY,
          task: "in_game_feedback",
          source: "deterministic_fallback",
          rejected: true,
          groundedPassed: false,
          fallbackReason: reason,
        }}
      />,
    );
    expect(visibleText(markup)).toContain(reason);
    expect(markup).toContain('aria-label="AI reply rejected"');
  });

  it("shows a saved answer's label and reason, without a model latency", () => {
    const reason =
      "gemini-3.5-flash-lite did not answer within 25 s. No checked answer came back, so a saved demo answer from gemini-3.5-flash-lite (25 Nov) is shown.";
    const markup = renderToStaticMarkup(
      <RouteLogEntry
        entry={{
          ...BASE_ENTRY,
          modelSource: null,
          modelLabel: "gemini-3.5-flash-lite (cloud scouting) · saved answer (25 Nov)",
          savedAnswer: { savedAt: BASE_ENTRY.timestamp, modelId: "gemini-3.5-flash-lite", layer: "public" },
          latencyMs: 25_400,
          fallbackReason: reason,
        }}
      />,
    );
    const text = visibleText(markup);
    expect(text).toContain("saved answer (25 Nov)");
    expect(text).toContain(reason);
    expect(text).not.toContain("25400 ms");
    // A scouting report's check also covers its figures.
    expect(markup).toContain('aria-label="Moves and figures checked"');
  });

  it("adds no reason line when the first choice answered", () => {
    const markup = renderToStaticMarkup(<RouteLogEntry entry={BASE_ENTRY} />);
    expect(markup).not.toMatch(/<p[\s>]/);
  });
});
