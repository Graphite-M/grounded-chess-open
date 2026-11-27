import { describe, expect, it } from "vitest";
import { CURATED_OFFLINE_TWINS, PRESET_AGENTS } from "@grounded-chess/chess-core";
import {
  buildScoutingReportPrompt,
  DEFAULT_CALL_DEADLINES_MS,
  SCOUTING_PROMPT_OPENINGS,
  SCOUTING_REPORT_MAX_OUTPUT_TOKENS,
  SCOUTING_REPORT_SCHEMA,
  SCOUTING_REPORT_SYSTEM_INSTRUCTION,
  scoutingPromptFacts,
  verifyScoutingReportGrounding,
} from "../src/index.js";
import { SAMPLE_SCOUTING_ANSWER, ratedClubTwin, scriptedCoach } from "./fixtures.js";

const BUILT_IN = [...PRESET_AGENTS, ...CURATED_OFFLINE_TWINS];

/** System instruction, prompt and response schema: everything a scouting request sends. */
function requestChars(prompt: string): number {
  return (
    SCOUTING_REPORT_SYSTEM_INSTRUCTION.length +
    prompt.length +
    JSON.stringify(SCOUTING_REPORT_SCHEMA).length
  );
}

describe("The scouting request is short", () => {
  it("sends at most about 1,750 characters for every preset and historical pack (2,389–2,528 before)", () => {
    for (const twin of BUILT_IN) {
      const prompt = buildScoutingReportPrompt(twin);
      expect(prompt.length, twin.id).toBeLessThanOrEqual(800);
      expect(requestChars(prompt), twin.id).toBeLessThanOrEqual(1_750);
    }
  });

  it("keeps what the model must explain and what the check needs", () => {
    const morphy = CURATED_OFFLINE_TWINS.find((t) => t.id === "curated-morphy-1858");
    expect(morphy).toBeDefined();
    if (!morphy) return;
    const prompt = buildScoutingReportPrompt(morphy);
    expect(prompt).toContain(`from ${morphy.gameCount} games`);
    expect(prompt).toContain("Strength level: Strong (an engine setting, not a rating");
    expect(prompt).toMatch(/Scores out of 100 \(50 = average\): aggression \d+, trades \d+, sharpness \d+\./);
    expect(prompt).not.toMatch(/aggression \d+%|sharpness \d+%/i);
    expect(prompt).toContain("- White C41 Philidor Defense (1 game, 100%): 1. e4 e5 2. Nf3 d6 3. d4 Bg4");
    expect(prompt).not.toContain("Elo");
    expect(scoutingPromptFacts(morphy).openings).toHaveLength(SCOUTING_PROMPT_OPENINGS);

    // Openings left out of the prompt are still checked against every imported game.
    const fifth = morphy.topOpenings[SCOUTING_PROMPT_OPENINGS];
    expect(fifth).toBeDefined();
    const check = verifyScoutingReportGrounding(
      {
        headline: "Morphy attacks",
        styleSummary: "Sharp.",
        keyOpenings: `He also played the ${fifth?.name ?? ""} with Bc4 and b4.`,
        weaknessToTarget: "Trades rarely.",
        gamePlan: ["Expect b4.", "Castle early.", "Trade queens."],
      },
      morphy,
    );
    expect(check.passed).toBe(true);
  });

  it("asks for 400 output tokens and gives each model 25 s", async () => {
    expect(JSON.parse(SAMPLE_SCOUTING_ANSWER) as object).toBeTruthy();
    // The configured response budget leaves room for a full structured report.
    expect(SAMPLE_SCOUTING_ANSWER.length).toBeLessThanOrEqual(SCOUTING_REPORT_MAX_OUTPUT_TOKENS * 2.5);
    expect(DEFAULT_CALL_DEADLINES_MS.scouting_report).toBe(25_000);

    const { coach, calls } = scriptedCoach([{ reply: SAMPLE_SCOUTING_ANSWER }]);
    await coach.generateScoutingReport(ratedClubTwin);
    // gemini-4-hydrogen adds its thinking room on top of the answer budget.
    expect(calls[0].inCloudParams?.generationConfig?.maxOutputTokens).toBe(400 + 3072);
  });
});
