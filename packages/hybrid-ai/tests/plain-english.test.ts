import { describe, expect, it } from "vitest";
import { CURATED_OFFLINE_TWINS, PRESET_AGENTS } from "@grounded-chess/chess-core";
import {
  CHROME_NANO_FLAGS_HINT,
  buildDeterministicScoutingFallback,
  verifyScoutingReportGrounding,
} from "../src/index.js";

describe("The offline scouting report is specific and plain", () => {
  const twins = [...PRESET_AGENTS, ...CURATED_OFFLINE_TWINS];

  it("uses real counts and short opening names, with no Elo jargon or fake percentages", () => {
    for (const twin of twins) {
      const report = buildDeterministicScoutingFallback(twin);
      const text = [report.headline, report.styleSummary, report.keyOpenings, report.weaknessToTarget, ...report.gamePlan].join(" ");
      expect(text, twin.id).not.toMatch(/\b\d{3,4}\s*Elo\b|% aggression|% trading|\b[A-E]\d{2}\b/);
      expect(text, twin.id).not.toMatch(/Stay disciplined|Maintain piece activity|stay sharp into the transition/);
      if (twin.source === "preset") {
        // A built-in agent has no games: no counts, style figures or castling rates.
        expect(text, twin.id).not.toMatch(/\d+ games?\b|castl|of 100|Lichess|\d+%/i);
        expect(report.styleSummary, twin.id).toMatch(/^A built-in R9 practice agent using the \w+ setting\. This is an app setting, not an Elo rating or a measured playing-strength estimate\.$/);
      } else {
        expect(report.styleSummary, twin.id).toMatch(/ of 100 for attacking moves and \d+ of 100 for piece trades, where 50 is average\.$/);
      }
      expect(verifyScoutingReportGrounding(report, twin), twin.id).toMatchObject({
        passed: true,
        flaggedMoves: [],
        contradictions: [],
      });
    }
  });

  it("names the opening where a player scores worst when one repeats", () => {
    const morphy = CURATED_OFFLINE_TWINS[0];
    const report = buildDeterministicScoutingFallback(morphy);
    const repeated = morphy.topOpenings.filter((op) => op.games >= 2);
    if (repeated.length > 0) {
      expect(report.weaknessToTarget).toMatch(/^Scores only \d+% with /);
    } else {
      expect(report.weaknessToTarget).toMatch(/No repeated opening with a weak score|uncastled/);
    }
  });
});

describe("The on-device hint matches Chrome's current docs", () => {
  it("says Chrome 148 needs no flag and warns about Dev and Canary builds", () => {
    expect(CHROME_NANO_FLAGS_HINT).toContain("Chrome 148 or later (no flag needed");
    expect(CHROME_NANO_FLAGS_HINT).not.toContain("chrome://flags");
    expect(CHROME_NANO_FLAGS_HINT).toContain("Chrome Dev and Canary builds may have on-device AI switched off");
    expect(CHROME_NANO_FLAGS_HINT).not.toMatch(/Nano 4/);
  });
});
