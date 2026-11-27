import { Schema } from "firebase/ai";
import {
  countForcingMoves,
  describeAdvantage,
  isBuiltInAgent,
  measuredRating,
  shortOpeningName,
  strengthLevelName,
  stripEcoCode,
  type MoveConsequences,
} from "@grounded-chess/chess-core";
import {
  PIECE_POINT_VALUES,
  calmCoachText,
  colorName,
  findContradictions,
  findKeyReasonContradictions,
  findPlayedMoveProblems,
  findKeyReason,
  formatPawns,
  listPieces,
  missingReasonTerms,
  puzzlePieceInventory,
  unsupportedPuzzlePieces,
  otherColor,
  safeConsequences,
  sideToMoveOf,
  type ClaimCheckContext,
  type KeyReason,
  type PlayerColor,
} from "./key-reason.js";
import {
  findEngineUnits,
  findScoutingOpeningProblems,
  findScoutingFigureProblems,
  findStudyPlanFigureProblems,
  fullMovesOf,
  PLAIN_GRADE_NAMES,
  plainScoutingText,
  plainStudyPlanText,
  sideReviews,
  type ScoutingFigureFacts,
  type StudyPlanFigureFacts,
} from "./figure-check.js";
import type {
  CoachResponse,
  DeepGameReviewReport,
  EngineScore,
  ExplainCounterfactualInput,
  ExplainInGameFeedbackInput,
  ExplainMoveInput,
  ExplainPuzzleHintInput,
  GameReviewReport,
  GroundedCheckResult,
  GroundedFact,
  OpponentTwinProfile,
} from "./types.js";

export const COACH_SYSTEM_INSTRUCTION =
  "You are Grounded Chess Coach. Explain chess positions concisely using ONLY the verified engine facts, evaluation, and principal variation provided in the prompt. Never invent moves, threats, captures, or squares that are not in the verified facts or PV. Distinguish analyzed replies from forced lines. Output strict JSON matching the requested schema.";

export const COUNTERFACTUAL_SYSTEM_INSTRUCTION =
  "You are Grounded Chess Coach comparing two checked candidate moves for an adult club player. Use ONLY the scores, opponent replies and facts in the prompt, and never invent other moves or lines. When the prompt gives a key reason, state it: the piece and the square that is lost, or the mate. Calm and specific: 2 or 3 short sentences, advantages in pawns, no exclamation marks. Output strict JSON matching the requested schema.";

export const PUZZLE_HINT_SYSTEM_INSTRUCTION =
  "You are Grounded Chess Coach giving a Socratic training hint to an adult club player. Use ONLY the verified hint stage and board facts provided. Do NOT spoil the exact move unless stage 3 explicitly reveals it. Keep it calm, crisp and grounded, with no exclamation marks. Output strict JSON matching the requested schema.";

export const DEEP_REVIEW_SYSTEM_INSTRUCTION =
  "You are Grounded Chess Coach writing a post-game study plan for an adult club player from a checked engine review. Use ONLY the moves, counts and figures in the prompt, and give each count and accuracy to the side it belongs to. Plain English: game length in moves, losses in pawns; never write ply, plies, cp, centipawns or search depth. Name the costliest move and its key reason (the piece and square lost, or the mate), and make every study item concrete. Calm, no exclamation marks. Output strict JSON matching the requested schema.";

export const SCOUTING_REPORT_SYSTEM_INSTRUCTION =
  "Write a scouting report from prompt facts only. Built-in R9 levels are settings, not Elo ratings or measured strength; no human performance data exists for them. Invent no ratings, counts, rates, openings or moves. Imported-player style scores are out of 100, not percentages. Plain English. Output JSON to schema.";

export const IN_GAME_FEEDBACK_SYSTEM_INSTRUCTION =
  "You are Grounded Chess Coach. An adult club player has just moved in a game against an Opponent Twin. The prompt names the move just played: name that move first and explain it, never another move as if it had been played. In plain English, say what the move does or, when it was weaker, the key reason it was weaker and what was better, using ONLY the checked facts and moves in the prompt. When the prompt gives a key reason, state it: the piece and the square that is lost, or the mate. Be calm, specific and respectful: 2 or 3 short sentences, no exclamation marks, no praise for a weaker move, no baby talk, no \"we\" or \"let's\". Express advantages in pawns, never centipawns or search depth. Output strict JSON matching the requested schema.";

export const MOVE_COACH_SCHEMA = Schema.object({
  properties: {
    headline: Schema.string({
      description: "One crisp 5-10 word takeaway naming the move or core idea.",
    }),
    explanation: Schema.string({
      description:
        "2-3 concise sentences explaining why the move works using only verified facts.",
    }),
    tacticalPlan: Schema.string({
      description:
        "1-2 sentences describing the verified conditional follow-up plan from the PV.",
    }),
  },
});

export const MOVE_COACH_JSON_SCHEMA = {
  type: "object",
  properties: {
    headline: { type: "string" },
    explanation: { type: "string" },
    tacticalPlan: { type: "string" },
  },
  required: ["headline", "explanation", "tacticalPlan"],
  additionalProperties: false,
} as const;

/**
 * The Live Coach's request to Gemini Nano. Chrome's on-device model reads the
 * whole request again for every answer and writes slowly, so this request
 * carries only what the answer needs and asks for a short answer: a headline
 * of at most 8 words and at most 2 short sentences. The cloud keeps the long
 * prompt above. Firebase AI Logic's `OnDeviceParams` (SDK 3.1.0) holds only
 * `createOptions` and `promptOptions.responseConstraint`: there is no
 * on-device output token limit, so the length is capped by this prompt and by
 * a schema with the two fields the Live Coach shows.
 */
export const DEVICE_IN_GAME_FEEDBACK_SYSTEM_INSTRUCTION =
  "You are a calm chess coach. Use only the facts given and never invent moves. Reply as JSON with headline (at most 8 words) and explanation (at most 2 short sentences).";

/** Output budget of the on-device Live Coach answer: about 60 tokens of text plus the JSON keys. */
export const DEVICE_IN_GAME_FEEDBACK_MAX_OUTPUT_TOKENS = 100;

export const DEVICE_IN_GAME_FEEDBACK_JSON_SCHEMA = {
  type: "object",
  properties: {
    headline: { type: "string" },
    explanation: { type: "string" },
  },
  required: ["headline", "explanation"],
  additionalProperties: false,
} as const;

export const DEEP_REVIEW_SCHEMA = Schema.object({
  properties: {
    executiveSummary: Schema.string({
      description: "2-3 sentence grounded summary of the game flow and turning points.",
    }),
    topWeakness: Schema.string({
      description: "Primary recurring weakness observed in the verified critical moments.",
    }),
    strength: Schema.string({
      description: "Strongest phase or quality shown in the verified metrics.",
    }),
    studyPlan: Schema.array({
      description: "3-4 actionable, concise training items grounded in the game.",
      items: Schema.string(),
    }),
    drillFocus: Schema.string({
      description: "One focused tactical or positional theme to drill next.",
    }),
  },
});

export const DEEP_REVIEW_JSON_SCHEMA = {
  type: "object",
  properties: {
    executiveSummary: { type: "string" },
    topWeakness: { type: "string" },
    strength: { type: "string" },
    studyPlan: {
      type: "array",
      items: { type: "string" },
    },
    drillFocus: { type: "string" },
  },
  required: [
    "executiveSummary",
    "topWeakness",
    "strength",
    "studyPlan",
    "drillFocus",
  ],
  additionalProperties: false,
} as const;

export const SCOUTING_REPORT_SCHEMA = Schema.object({
  properties: {
    headline: Schema.string({ description: "6-12 words naming the style." }),
    styleSummary: Schema.string({ description: "1-2 sentences on style, trades, castling." }),
    keyOpenings: Schema.string({ description: "1-2 sentences on the listed openings." }),
    weaknessToTarget: Schema.string({ description: "1 sentence on a weakness the numbers show." }),
    gamePlan: Schema.array({ description: "3 short plan points.", items: Schema.string() }),
  },
});

export const SCOUTING_REPORT_JSON_SCHEMA = {
  type: "object",
  properties: {
    headline: { type: "string" },
    styleSummary: { type: "string" },
    keyOpenings: { type: "string" },
    weaknessToTarget: { type: "string" },
    gamePlan: {
      type: "array",
      items: { type: "string" },
    },
  },
  required: [
    "headline",
    "styleSummary",
    "keyOpenings",
    "weaknessToTarget",
    "gamePlan",
  ],
  additionalProperties: false,
} as const;

export function formatEngineScore(score: EngineScore): string {
  if (score.type === "mate") {
    return score.value >= 0 ? `M${score.value}` : `-M${Math.abs(score.value)}`;
  }
  const pawns = score.value / 100;
  return `${pawns >= 0 ? "+" : ""}${pawns.toFixed(2)}`;
}

/** Each checked fact as the prompt states it: "[category/verifiedBy] statement". */
function promptFactLines(facts: readonly GroundedFact[]): string[] {
  return facts.map((f) => `[${f.category}/${f.verifiedBy}] ${f.statement}`);
}

function formatFactLines(lines: readonly string[]): string {
  if (!lines.length) {
    return "- (No additional board facts extracted; rely strictly on best move, eval, and PV.)";
  }
  return lines.map((line) => `- ${line}`).join("\n");
}

/*
 * Prompt facts: everything a prompt tells the model, as plain JSON, and
 * nothing else (no ids, timestamps or platform). Each prompt is rendered from
 * its facts, and saved answers are keyed by a hash of the same facts, so the
 * key always covers exactly what the model was told.
 */

export interface MoveExplanationPromptFacts {
  fen: string;
  side: "White" | "Black";
  recommended: string;
  evaluation: string;
  pv: string;
  secondBest: string | null;
  facts: string[];
}

export function moveExplanationPromptFacts(input: ExplainMoveInput): MoveExplanationPromptFacts {
  return {
    fen: input.fen,
    side:
      input.sideToMove === "b"
        ? "Black"
        : input.sideToMove === "w"
          ? "White"
          : input.fen.split(" ")[1] === "b"
            ? "Black"
            : "White",
    recommended: input.bestMoveSan,
    evaluation: input.evalDisplay,
    pv: input.pvSan.length > 0 ? input.pvSan.join(" ") : input.bestMoveSan,
    secondBest: input.secondBestSan || null,
    facts: promptFactLines(input.facts),
  };
}

export function buildMoveExplanationPrompt(input: ExplainMoveInput): string {
  const facts = moveExplanationPromptFacts(input);
  const lines = [
    "Task: Explain the recommended chess move strictly from the verified facts below.",
    `FEN: ${facts.fen}`,
    `Side to move: ${facts.side}`,
    `Recommended move: ${facts.recommended}`,
    `Evaluation (White perspective): ${facts.evaluation}`,
    `Verified principal variation: ${facts.pv}`,
  ];
  if (facts.secondBest) {
    lines.push(`Second-best candidate: ${facts.secondBest}`);
  }
  lines.push("Verified facts:");
  lines.push(formatFactLines(facts.facts));
  lines.push(
    "Rules: Mention ONLY moves present in the verified principal variation or facts. Return JSON with keys: headline, explanation, tacticalPlan.",
  );
  return lines.join("\n");
}

interface PromptLine {
  san: string;
  score: string;
  pv: string;
}

export interface CounterfactualPromptFacts {
  fen: string;
  reference: PromptLine;
  alternative: PromptLine;
  difference: string;
  replies: PromptLine[];
  keyReason: string | null;
  facts: string[];
}

/**
 * The key reason the engine's move beats the compared one, required in the
 * answer when the compared move is clearly weaker (half a pawn or more, or a
 * mate is involved).
 */
export function counterfactualKeyReason(input: ExplainCounterfactualInput): KeyReason | null {
  const { report } = input;
  const reason = findKeyReason({
    fenBefore: report.fen,
    playedSan: report.alternativeMove.san,
    bestSan: report.referenceMove.san,
    replySan: report.opponentReplies[0]?.san,
    scoreBefore: report.referenceMove.score,
    scoreAfter: report.alternativeMove.score,
  });
  if (reason.kind === "mate_unstoppable") return reason;
  const mate =
    report.referenceMove.score.type === "mate" || report.alternativeMove.score.type === "mate";
  return report.cpLoss >= 50 || mate ? reason : null;
}

function counterfactualDifference(input: ExplainCounterfactualInput): string {
  const { report } = input;
  const ref = report.referenceMove;
  const alt = report.alternativeMove;
  if (ref.score.type === "mate" || alt.score.type === "mate") {
    return `with ${ref.san}, ${describeAdvantage(ref.score)}; with ${alt.san}, ${describeAdvantage(alt.score)}`;
  }
  const pawns = Math.abs(Math.round(report.cpLoss)) / 100;
  return pawns > 0 ? `${alt.san} is about ${formatPawns(pawns)} worse` : `${alt.san} is just as good`;
}

export function counterfactualPromptFacts(input: ExplainCounterfactualInput): CounterfactualPromptFacts {
  const { report } = input;
  const line = (san: string, score: EngineScore, pvSan: readonly string[]): PromptLine => ({
    san,
    score: formatEngineScore(score),
    pv: pvSan.join(" "),
  });
  const reason = counterfactualKeyReason(input);
  return {
    fen: report.fen,
    reference: line(report.referenceMove.san, report.referenceMove.score, report.referenceMove.pvSan),
    alternative: line(
      report.alternativeMove.san,
      report.alternativeMove.score,
      report.alternativeMove.pvSan,
    ),
    difference: counterfactualDifference(input),
    replies: report.opponentReplies.map((r) => line(r.san, r.score, r.pvSan)),
    keyReason: reason ? reason.statement : null,
    facts: promptFactLines(
      report.facts.map((f) => ({ ...f, statement: stripEngineJargonText(f.statement) })),
    ),
  };
}

export function buildCounterfactualPrompt(
  input: ExplainCounterfactualInput,
): string {
  const facts = counterfactualPromptFacts(input);
  const repliesText =
    facts.replies.length > 0
      ? facts.replies
          .map((r, idx) => `${idx + 1}. Opponent reply ${r.san} (score ${r.score}): ${r.pv}`)
          .join("\n")
      : "- No opponent refutation line available.";

  return [
    `Task: In 2 or 3 short sentences, tell an adult club player why ${facts.reference.san} is better than ${facts.alternative.san}, using ONLY the checked data below.`,
    `FEN: ${facts.fen}`,
    `Engine's move: ${facts.reference.san} (score ${facts.reference.score}, White's view), line: ${facts.reference.pv}`,
    `Compared move: ${facts.alternative.san} (score ${facts.alternative.score}, White's view), line: ${facts.alternative.pv}`,
    `Difference: ${facts.difference}`,
    "Opponent's best replies to the compared move:",
    repliesText,
    ...(facts.keyReason
      ? [
          `Key reason (state it plainly, naming the piece and its square, or the mate): ${facts.keyReason}`,
        ]
      : []),
    "Checked facts:",
    formatFactLines(facts.facts),
    `Rules: ${facts.keyReason ? "Give the key reason in the headline or the first sentence. " : ""}Name only the moves above; express differences in pawns. Return JSON with keys: headline, explanation, tacticalPlan.`,
  ].join("\n");
}

export interface PuzzleHintPromptFacts {
  fen: string;
  side: "White" | "Black";
  theme: string;
  hintStage: 1 | 2 | 3;
  solution: string;
  hint: string;
  facts: string[];
}

export function puzzleHintPromptFacts(input: ExplainPuzzleHintInput): PuzzleHintPromptFacts {
  const { exercise, hintStage, deterministicHint, facts = [] } = input;
  return {
    fen: exercise.fen,
    side: exercise.sideToMove === "w" ? "White" : "Black",
    theme: exercise.theme,
    hintStage,
    solution: exercise.solutionSan,
    hint: deterministicHint,
    facts: promptFactLines(facts),
  };
}

export function buildPuzzleHintPrompt(input: ExplainPuzzleHintInput): string {
  const facts = puzzleHintPromptFacts(input);
  const spoilerRule =
    facts.hintStage < 3
      ? `CRITICAL: Do NOT reveal or name the exact solution move (${facts.solution}) or destination square. Guide the player with a Socratic nudge.`
      : `Stage 3 allows revealing the exact solution move (${facts.solution}) and briefly explaining why it works.`;

  return [
    "Task: Turn the verified training hint into a crisp Socratic coaching nudge.",
    `FEN: ${facts.fen}`,
    `Pieces in the starting position: ${puzzlePieceInventory(facts.fen)}.`,
    `Side to move: ${facts.side}`,
    `Tactical theme: ${facts.theme}`,
    `Hint stage: ${facts.hintStage} of 3`,
    `Verified deterministic hint: ${facts.hint}`,
    facts.facts.length > 0 ? `Verified board facts:\n${formatFactLines(facts.facts)}` : "",
    spoilerRule,
    "Rules: Never invent moves or squares. Return JSON with keys: headline, explanation, tacticalPlan.",
  ]
    .filter(Boolean)
    .join("\n");
}

/** One costly move of a reviewed game, as the study-plan prompt states it. */
export interface DeepReviewPromptMoment {
  moveNumber: number;
  side: "White" | "Black";
  played: string;
  grade: string;
  better: string;
  /** "about 6.5 pawns", or null when a mate is involved (the key reason says so). */
  loss: string | null;
  keyReason: string;
  line: string;
}

export interface DeepReviewPromptFacts {
  fullMoves: number;
  sides: Array<{
    side: "White" | "Black";
    moves: number;
    accuracy: string;
    counts: string;
  }>;
  moments: DeepReviewPromptMoment[];
  /** Positions Add to Training will create from this game. */
  drills: number;
}

/** Costly moves the study-plan prompt lists, most costly first. */
const STUDY_PLAN_MOMENTS = 4;

/** True when both scores around a move are in pawns (no mate involved). */
function lossInPawns(ply: GameReviewReport["plies"][number]): boolean {
  return ply.evalBefore.type === "cp" && ply.evalAfter.type === "cp";
}

/** "5 best moves, 2 good moves, 1 minor slip, 0 mistakes, 1 big mistake". */
function plainGradeCounts(counts: Record<keyof typeof PLAIN_GRADE_NAMES, number>): string {
  return (Object.keys(PLAIN_GRADE_NAMES) as Array<keyof typeof PLAIN_GRADE_NAMES>)
    .map((grade) => {
      const n = counts[grade];
      return `${n} ${n === 1 ? PLAIN_GRADE_NAMES[grade].one : PLAIN_GRADE_NAMES[grade].many}`;
    })
    .join(", ");
}

/** The moves a study plan is about: mistakes and big mistakes, or else the largest minor slip. */
function studyPlanMoments(report: GameReviewReport): GameReviewReport["plies"] {
  if (report.criticalMoments.length > 0) return report.criticalMoments.slice(0, STUDY_PLAN_MOMENTS);
  const slip = [...report.plies]
    .filter((ply) => ply.classification === "inaccuracy")
    .sort((a, b) => b.cpLoss - a.cpLoss)[0];
  return slip ? [slip] : [];
}

/** Positions "Add to Training" turns into drills (mistakes and big mistakes of a pawn or more, at most 6). */
export function drillCountOf(report: GameReviewReport): number {
  return Math.min(
    DRILL_MAX,
    report.plies.filter(
      (ply) =>
        (ply.classification === "blunder" || ply.classification === "mistake") &&
        ply.cpLoss >= DRILL_MIN_CP_LOSS,
    ).length,
  );
}

export function deepReviewPromptFacts(report: GameReviewReport): DeepReviewPromptFacts {
  return {
    fullMoves: fullMovesOf(report.totalPlies),
    sides: sideReviews(report).map((side) => ({
      side: side.side,
      moves: side.moves,
      accuracy: side.accuracy.toFixed(1),
      counts: plainGradeCounts(side.counts),
    })),
    moments: studyPlanMoments(report).map((m) => ({
      moveNumber: m.moveNumber,
      side: m.color === "w" ? "White" : "Black",
      played: m.san,
      grade: PLAIN_GRADE_NAMES[m.classification].one,
      better: m.bestSan,
      loss: lossInPawns(m) ? `about ${formatPawns(m.cpLoss / 100)}` : null,
      keyReason: plyKeyReason(m).statement,
      line: m.pvSan.slice(0, 4).join(" "),
    })),
    drills: drillCountOf(report),
  };
}

export function buildDeepReviewPrompt(report: GameReviewReport): string {
  const facts = deepReviewPromptFacts(report);
  const sides = facts.sides.map(
    (s) => `${s.side} (${countOf(s.moves, "move")}): accuracy ${s.accuracy}%; ${s.counts}.`,
  );
  const moments = facts.moments.map(
    (m) =>
      `- Move ${m.moveNumber}, ${m.side} played ${m.played} (${m.grade}); better was ${m.better}${m.loss ? `, ${m.loss} better` : ""}. Key reason: ${m.keyReason}${m.line ? ` Engine's line: ${m.line}.` : ""}`,
  );

  return [
    "Task: Write a post-game study plan for an adult club player from the checked review below.",
    `Game length: ${countOf(facts.fullMoves, "move")}.`,
    ...sides,
    "Costliest moves, most costly first:",
    ...(moments.length > 0 ? moments : ["- None: every move stayed within half a pawn of the engine's choice."]),
    `Positions Add to Training will create: ${facts.drills}.`,
    "Rules: Use only these moves and numbers, each for the side it belongs to. topWeakness names the costliest move and its key reason; each studyPlan item is one concrete step about this game. Return JSON with keys: executiveSummary, topWeakness, strength, studyPlan (array of 3-4 strings), drillFocus.",
  ].join("\n");
}

export interface CoachStructuredPayload {
  headline: string;
  explanation: string;
  tacticalPlan: string;
}

export interface DeepReviewStructuredPayload {
  executiveSummary: string;
  topWeakness: string;
  strength: string;
  studyPlan: string[];
  drillFocus: string;
}

export interface ScoutingReportStructuredPayload {
  headline: string;
  styleSummary: string;
  keyOpenings: string;
  weaknessToTarget: string;
  gamePlan: string[];
}

export function stripEngineJargonText(text: string): string {
  return text
    .replace(/\b(\d+(?:\.\d+)?)\s*(?:cp|centipawns?)\b/gi, (matchedText: string, rawNum: string) => {
      const pawns = Number(rawNum) / 100;
      return `${pawns.toFixed(1)} pawns`;
    })
    .replace(/\bplies\b/gi, "moves")
    .replace(/\bply\b/gi, "move")
    .replace(/,?\s*\b(?:search )?depth \d+\b/gi, "");
}

export function stripEngineJargon(
  payload: CoachStructuredPayload,
): CoachStructuredPayload {
  return {
    headline: stripEngineJargonText(payload.headline),
    explanation: stripEngineJargonText(payload.explanation),
    tacticalPlan: stripEngineJargonText(payload.tacticalPlan),
  };
}

/** Openings listed in a scouting prompt; the check still covers every imported game. */
export const SCOUTING_PROMPT_OPENINGS = 4;

/**
 * Everything a scouting prompt tells the model about a real player (an
 * imported twin or a historical pack), and nothing else: the name, the game
 * count, a measured rating or a strength level, the style figures and the
 * top openings with their first moves. The move check needs no more in the
 * prompt (it checks against every imported game and the opening book).
 */
export interface PlayerScoutingFacts {
  kind: "player";
  opponent: string;
  games: number;
  /** A measured rating, or a strength level that must not be stated as a rating. */
  measuredElo: number | null;
  strengthLevel: string | null;
  style: string;
  /** Style scores on a 0–100 scale where 50 is average (not percentages of games). */
  aggressionScore: number;
  tradesScore: number;
  sharpnessScore: number;
  kingsidePct: number;
  queensidePct: number;
  uncastledPct: number;
  averageMoves: string;
  openings: Array<{ side: "White" | "Black"; name: string; games: number; scorePct: number; moves: string }>;
}

/**
 * What a scouting prompt tells the model about a built-in R9 agent (Beginner,
 * Casual, Club, Strong). There is no player or game history behind it, and
 * the displayed level is an app setting, not measured playing strength.
 */
export interface AgentScoutingFacts {
  kind: "agent";
  opponent: string;
  level: string;
  openings: Array<{ side: "White" | "Black"; name: string; moves: string }>;
}

export type ScoutingPromptFacts = PlayerScoutingFacts | AgentScoutingFacts;

export function scoutingPromptFacts(twin: OpponentTwinProfile): ScoutingPromptFacts {
  const { style } = twin;
  if (isBuiltInAgent(twin)) {
    return {
      kind: "agent",
      opponent: twin.name,
      level: strengthLevelName(style.targetElo),
      // Plain names (no ECO codes), as the card shows them.
      openings: twin.topOpenings.slice(0, SCOUTING_PROMPT_OPENINGS).map((op) => ({
        side: op.color === "w" ? "White" : "Black",
        name: stripEcoCode(op.name),
        moves: op.moves,
      })),
    };
  }
  const rating = measuredRating(twin);
  const pct = (value: number) => Math.round(value * 100);
  return {
    kind: "player",
    opponent: twin.name,
    games: twin.gameCount,
    measuredElo: rating,
    strengthLevel: rating === null ? strengthLevelName(style.targetElo) : null,
    style: style.styleLabel,
    aggressionScore: pct(style.aggression),
    tradesScore: pct(style.tradeTendency),
    sharpnessScore: pct(style.tacticalSharpness),
    kingsidePct: pct(style.castlingBias.kingsideRate),
    queensidePct: pct(style.castlingBias.queensideRate),
    uncastledPct: pct(style.castlingBias.uncastledRate),
    averageMoves: style.averageGameLength.toFixed(1),
    openings: twin.topOpenings.slice(0, SCOUTING_PROMPT_OPENINGS).map((op) => ({
      side: op.color === "w" ? "White" : "Black",
      name: op.name,
      games: op.games,
      scorePct: pct(op.winRate),
      moves: op.moves,
    })),
  };
}

function gamesText(count: number): string {
  return `${count} ${count === 1 ? "game" : "games"}`;
}

/** A measured rating is cited as such; a strength setting is named as a level, never as a rating. */
function ratingPromptLine(facts: PlayerScoutingFacts): string {
  return facts.measuredElo !== null
    ? `Measured rating: ${facts.measuredElo} Elo (average of the player's rated games)`
    : `Strength level: ${facts.strengthLevel ?? "unknown"} (an engine setting, not a rating; state no rating)`;
}

function renderAgentScoutingPrompt(facts: AgentScoutingFacts): string {
  const openings =
    facts.openings.length > 0
      ? facts.openings.map((op) => `- ${op.side} ${op.name}${op.moves ? `: ${op.moves}` : ""}`)
      : ["- None set."];
  return [
    `Scout ${facts.opponent}: built-in R9 practice agent, no real player or game history behind it.`,
    `R9 level ${facts.level} is an app setting, not an Elo rating or measured playing strength.`,
    "Set openings:",
    ...openings,
    "Rules: no human rating, statistics, style or weakness for this agent. Explain only its R9 setting and listed openings; do not invent lines. JSON keys: headline, styleSummary, keyOpenings, weaknessToTarget, gamePlan (3 strings).",
  ].join("\n");
}

export function renderScoutingReportPrompt(facts: ScoutingPromptFacts): string {
  if (facts.kind === "agent") return renderAgentScoutingPrompt(facts);
  const openings =
    facts.openings.length > 0
      ? facts.openings.map(
          (op) =>
            `- ${op.side} ${op.name} (${gamesText(op.games)}, ${op.scorePct}%)${op.moves ? `: ${op.moves}` : ""}`,
        )
      : ["- None recorded."];
  return [
    `Scout ${facts.opponent} from ${gamesText(facts.games)}.`,
    ratingPromptLine(facts),
    `Style: ${facts.style}. Scores out of 100 (50 = average): aggression ${facts.aggressionScore}, trades ${facts.tradesScore}, sharpness ${facts.sharpnessScore}.`,
    `Castling: kingside ${facts.kingsidePct}%, queenside ${facts.queensidePct}%, uncastled ${facts.uncastledPct}%. Average game: ${facts.averageMoves} moves.`,
    "Openings (side, name, games, score, first moves):",
    ...openings,
    "JSON keys: headline, styleSummary, keyOpenings, weaknessToTarget, gamePlan (3 strings).",
  ].join("\n");
}

export function buildScoutingReportPrompt(twin: OpponentTwinProfile): string {
  return renderScoutingReportPrompt(scoutingPromptFacts(twin));
}

/** Plain names for the move grades, as the Live Coach shows them. */
const GRADE_NAMES: Record<ExplainInGameFeedbackInput["classification"], string> = {
  best: "best move",
  good: "good move",
  inaccuracy: "minor slip",
  mistake: "mistake",
  blunder: "big mistake",
};

function isWeakerGrade(classification: ExplainInGameFeedbackInput["classification"]): boolean {
  return classification === "inaccuracy" || classification === "mistake" || classification === "blunder";
}

/**
 * The key reason the Live Coach must give: for a weaker move always (what is
 * lost, the mate it allows, or what the better move wins); for a good move only
 * when mate could not be stopped anyway.
 */
export function inGameKeyReason(
  input: Pick<
    ExplainInGameFeedbackInput,
    "fenBefore" | "playedSan" | "bestSan" | "replySan" | "scoreBefore" | "scoreAfter" | "classification"
  >,
): KeyReason | null {
  const reason = findKeyReason({
    fenBefore: input.fenBefore,
    playedSan: input.playedSan,
    bestSan: input.bestSan,
    replySan: input.replySan,
    scoreBefore: input.scoreBefore,
    scoreAfter: input.scoreAfter,
  });
  if (reason.kind === "mate_unstoppable" || reason.kind === "allows_mate") return reason;
  return isWeakerGrade(input.classification) ? reason : null;
}

/**
 * The engine's own one-sentence key reason for a move, as the card shows it
 * under a model's answer; null when the move has no key reason to give.
 */
export function inGameEngineLine(
  input: Parameters<typeof inGameKeyReason>[0],
): string | null {
  return inGameKeyReason(input)?.statement ?? null;
}

/** What the move cost, in words: pawns, or the mate it allows or misses. */
function inGameCost(input: ExplainInGameFeedbackInput, reason: KeyReason | null): string | null {
  if (reason?.kind === "mate_unstoppable") return "every move loses to mate here";
  if (reason?.kind === "allows_mate" || reason?.kind === "allows_forced_mate") return "it allows mate";
  if (reason?.kind === "misses_mate") return "it misses a checkmate";
  if (!isWeakerGrade(input.classification)) return null;
  const pawns = Math.max(0, input.pawnLoss);
  // Mate swings are encoded as 10 pawns or more; a pawn count means nothing there.
  if (pawns >= 9) return null;
  return `about ${formatPawns(pawns)} worse than ${input.bestSan}`;
}

export interface InGameFeedbackPromptFacts {
  opponent: string;
  opponentStyle: string;
  player: "White" | "Black";
  fen: string;
  played: string;
  grade: string;
  cost: string | null;
  better: string;
  reply: string | null;
  keyReason: string | null;
  facts: string[];
}

export function inGameFeedbackPromptFacts(input: ExplainInGameFeedbackInput): InGameFeedbackPromptFacts {
  const reason = inGameKeyReason(input);
  return {
    opponent: input.twinName,
    opponentStyle: input.twinStyleLabel,
    player: colorName(sideToMoveOf(input.fenBefore)),
    fen: input.fenBefore,
    played: input.playedSan,
    grade: GRADE_NAMES[input.classification],
    cost: inGameCost(input, reason),
    better: input.bestSan,
    reply: input.replySan ?? null,
    keyReason: reason ? reason.statement : null,
    facts: promptFactLines(
      input.facts.map((f) => ({ ...f, statement: stripEngineJargonText(f.statement) })),
    ),
  };
}

export function buildInGameFeedbackPrompt(
  input: ExplainInGameFeedbackInput,
): string {
  const facts = inGameFeedbackPromptFacts(input);
  const weaker = isWeakerGrade(input.classification);
  const lines = [
    `The move just played is ${facts.played}. Name ${facts.played} first, in the headline or the first sentence, and explain that move.`,
    weaker
      ? `Task: In 2 or 3 short sentences, tell an adult club player why their move was a ${facts.grade} and what was better.`
      : "Task: In 2 or 3 short sentences, tell an adult club player what their move does.",
    `Player: ${facts.player}. Opponent: ${facts.opponent} (${facts.opponentStyle}).`,
    `Position before the move (FEN): ${facts.fen}`,
    `Player's move: ${facts.played} (${facts.grade}${facts.cost ? `; ${facts.cost}` : ""})`,
  ];
  if (facts.reply) lines.push(`Opponent's best reply: ${facts.reply}`);
  lines.push(weaker ? `Better move: ${facts.better}` : `Engine's move: ${facts.better}`);
  if (facts.keyReason) {
    lines.push(
      `Key reason (state it plainly, naming the piece and its square, or the mate): ${facts.keyReason}`,
    );
  }
  lines.push(weaker ? "Checked facts about the better move:" : "Checked facts about the engine's move:");
  lines.push(formatFactLines(facts.facts));
  lines.push(
    `Rules: Explain ${facts.played}, the move played, not the better move. ${facts.keyReason ? "Give the key reason in the headline or the first sentence. " : ""}Name only the moves above. Calm and respectful: no exclamation marks, no praise for a weaker move. Return JSON with keys: headline, explanation, tacticalPlan.`,
  );
  return lines.join("\n");
}

/**
 * The Live Coach prompt for Gemini Nano: the played move with its grade, the
 * key reason, the better move and the opponent's best reply, and nothing else
 * (no position, no engine facts). A good move gets the first two engine facts
 * only when it is the engine's own move, because the facts describe that move.
 */
export function buildDeviceInGameFeedbackPrompt(input: ExplainInGameFeedbackInput): string {
  const facts = inGameFeedbackPromptFacts(input);
  const weaker = isWeakerGrade(input.classification);
  const lines = [
    `Move played: ${facts.played} (${facts.grade}${facts.cost ? `; ${facts.cost}` : ""}).`,
    weaker ? `Better move: ${facts.better}.` : `Engine's move: ${facts.better}.`,
  ];
  if (facts.reply) lines.push(`Opponent's best reply: ${facts.reply}.`);
  if (facts.keyReason) lines.push(`Key reason: ${facts.keyReason}`);
  if (!weaker && facts.played === facts.better) {
    lines.push(...facts.facts.slice(0, 2).map((fact) => fact.replace(/^\[[^\]]*\]\s*/, "")));
  }
  const moves = [facts.played, weaker ? facts.better : null, facts.reply]
    .filter((san): san is string => san !== null)
    .join(", ");
  lines.push(
    weaker
      ? `Start with ${facts.played}: say why it was weaker, state the key reason and name the better move ${facts.better}. No praise, no exclamation marks. Mention only these moves: ${moves}.`
      : `Start with ${facts.played} and say what it does. Mention only these moves: ${moves}.`,
  );
  return lines.join("\n");
}

/** The whole Live Coach request to Gemini Nano, as the model receives it. */
export interface DeviceInGameFeedbackRequest {
  systemInstruction: string;
  prompt: string;
  responseConstraint: typeof DEVICE_IN_GAME_FEEDBACK_JSON_SCHEMA;
  maxOutputTokens: number;
}

export function buildDeviceInGameFeedbackRequest(
  input: ExplainInGameFeedbackInput,
): DeviceInGameFeedbackRequest {
  return {
    systemInstruction: DEVICE_IN_GAME_FEEDBACK_SYSTEM_INSTRUCTION,
    prompt: buildDeviceInGameFeedbackPrompt(input),
    responseConstraint: DEVICE_IN_GAME_FEEDBACK_JSON_SCHEMA,
    maxOutputTokens: DEVICE_IN_GAME_FEEDBACK_MAX_OUTPUT_TOKENS,
  };
}

function extractJsonObjectString(rawText: string): string | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;
  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fencedMatch ? fencedMatch[1].trim() : trimmed;
  const firstBrace = candidate.indexOf("{");
  const lastBrace = candidate.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace <= firstBrace) {
    return null;
  }
  return candidate.slice(firstBrace, lastBrace + 1);
}

function cleanString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * A parsed model answer. `missingFields` lists the fields the model left out or
 * left empty; they hold the offline text only so the type stays complete. An
 * answer with missing fields is incomplete and is never shown as the model's.
 */
export interface ParsedModelAnswer<T> {
  payload: T;
  missingFields: string[];
}

function takeText(
  value: unknown,
  field: string,
  fallbackValue: string,
  missing: string[],
): string {
  const text = cleanString(value);
  if (text) return text;
  missing.push(field);
  return fallbackValue;
}

function takeList(
  value: unknown,
  field: string,
  fallbackValue: string[],
  limit: number,
  missing: string[],
): string[] {
  const items = Array.isArray(value)
    ? value.map((item) => cleanString(item)).filter(Boolean).slice(0, limit)
    : [];
  if (items.length > 0) return items;
  missing.push(field);
  return fallbackValue;
}

function readJsonObject(rawText: string): Record<string, unknown> | null {
  const jsonStr = extractJsonObjectString(rawText);
  if (!jsonStr) return null;
  try {
    const parsed: unknown = JSON.parse(jsonStr);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function stripCodeFences(rawText: string): string {
  return rawText.replace(/```[\s\S]*?```/g, "").trim();
}

/**
 * Parses structured JSON coach output, falling back to plain-text parsing when
 * an on-device model returns prose instead of strict JSON.
 */
export function parseCoachStructuredOutput(
  rawText: string,
  fallback: CoachStructuredPayload,
): ParsedModelAnswer<CoachStructuredPayload> {
  const missing: string[] = [];
  const json = readJsonObject(rawText);
  if (json) {
    return {
      payload: {
        headline: takeText(json.headline, "headline", fallback.headline, missing),
        explanation: takeText(json.explanation, "explanation", fallback.explanation, missing),
        tacticalPlan: takeText(json.tacticalPlan, "tacticalPlan", fallback.tacticalPlan, missing),
      },
      missingFields: missing,
    };
  }

  const plain = stripCodeFences(rawText);
  const paragraphs = plain
    .split(/\n+/)
    .map((line) => line.replace(/^[-*#\s]+/, "").trim())
    .filter(Boolean);

  if (paragraphs.length <= 1) {
    const sentences = (paragraphs[0] ?? "")
      .split(/(?<=[.!?])\s+/)
      .map((sentence) => sentence.trim())
      .filter(Boolean);
    return {
      payload: {
        headline: takeText(sentences[0]?.slice(0, 96), "headline", fallback.headline, missing),
        explanation: takeText(paragraphs[0], "explanation", fallback.explanation, missing),
        tacticalPlan: takeText(
          sentences.slice(1).join(" "),
          "tacticalPlan",
          fallback.tacticalPlan,
          missing,
        ),
      },
      missingFields: missing,
    };
  }

  return {
    payload: {
      headline: takeText(paragraphs[0].slice(0, 96), "headline", fallback.headline, missing),
      explanation: takeText(paragraphs[1], "explanation", fallback.explanation, missing),
      tacticalPlan: takeText(
        paragraphs.slice(2).join(" "),
        "tacticalPlan",
        fallback.tacticalPlan,
        missing,
      ),
    },
    missingFields: missing,
  };
}

/**
 * Parses a Gemini Nano Live Coach answer, which has a headline and an
 * explanation and no follow-up plan (the Live Coach never shows one). The
 * plan stays empty: the offline coach's text is never added to a model answer.
 */
export function parseCompactCoachOutput(
  rawText: string,
  fallback: CoachStructuredPayload,
): ParsedModelAnswer<CoachStructuredPayload> {
  const parsed = parseCoachStructuredOutput(rawText, fallback);
  return {
    payload: { ...parsed.payload, tacticalPlan: "" },
    missingFields: parsed.missingFields.filter((field) => field !== "tacticalPlan"),
  };
}

const DEEP_REVIEW_FIELDS = [
  "executiveSummary",
  "topWeakness",
  "strength",
  "studyPlan",
  "drillFocus",
] as const;

/**
 * Parses deep game review JSON. Prose is kept as the summary, with every other
 * field reported missing.
 */
export function parseDeepReviewStructuredOutput(
  rawText: string,
  fallback: DeepReviewStructuredPayload,
): ParsedModelAnswer<DeepReviewStructuredPayload> {
  const missing: string[] = [];
  const json = readJsonObject(rawText);
  if (json) {
    return {
      payload: {
        executiveSummary: takeText(
          json.executiveSummary,
          "executiveSummary",
          fallback.executiveSummary,
          missing,
        ),
        topWeakness: takeText(json.topWeakness, "topWeakness", fallback.topWeakness, missing),
        strength: takeText(json.strength, "strength", fallback.strength, missing),
        studyPlan: takeList(json.studyPlan, "studyPlan", fallback.studyPlan, 6, missing),
        drillFocus: takeText(json.drillFocus, "drillFocus", fallback.drillFocus, missing),
      },
      missingFields: missing,
    };
  }

  const plain = stripCodeFences(rawText);
  if (!plain) {
    return { payload: fallback, missingFields: [...DEEP_REVIEW_FIELDS] };
  }
  return {
    payload: { ...fallback, executiveSummary: plain.slice(0, 500) },
    missingFields: DEEP_REVIEW_FIELDS.filter((field) => field !== "executiveSummary"),
  };
}

const SCOUTING_REPORT_FIELDS = [
  "headline",
  "styleSummary",
  "keyOpenings",
  "weaknessToTarget",
  "gamePlan",
] as const;

/**
 * Parses scouting report JSON. Prose is kept as the style summary, with every
 * other field reported missing.
 */
export function parseScoutingReportStructuredOutput(
  rawText: string,
  fallback: ScoutingReportStructuredPayload,
): ParsedModelAnswer<ScoutingReportStructuredPayload> {
  const missing: string[] = [];
  const json = readJsonObject(rawText);
  if (json) {
    return {
      payload: {
        headline: takeText(json.headline, "headline", fallback.headline, missing),
        styleSummary: takeText(json.styleSummary, "styleSummary", fallback.styleSummary, missing),
        keyOpenings: takeText(json.keyOpenings, "keyOpenings", fallback.keyOpenings, missing),
        weaknessToTarget: takeText(
          json.weaknessToTarget,
          "weaknessToTarget",
          fallback.weaknessToTarget,
          missing,
        ),
        gamePlan: takeList(json.gamePlan, "gamePlan", fallback.gamePlan, 5, missing),
      },
      missingFields: missing,
    };
  }

  const plain = stripCodeFences(rawText);
  if (!plain) {
    return { payload: fallback, missingFields: [...SCOUTING_REPORT_FIELDS] };
  }
  return {
    payload: { ...fallback, styleSummary: plain.slice(0, 420) },
    missingFields: SCOUTING_REPORT_FIELDS.filter((field) => field !== "styleSummary"),
  };
}

function normalizeSanToken(token: string): string {
  return token.replace(/[+#!?]+$/g, "").trim();
}

const SQUARE_CONTEXT_PREFIX =
  /\b(?:on|at|to|from|square|squares|file|rank|controls|control|defends|defend|attacks|attack|targets|target|occupies|weak|key|central|center|the|via|over|toward|towards|into)\s+$/i;

/**
 * Checks whether SAN chess move notations mentioned in an AI response are grounded
 * in the allowed/verified move set (best move, PV moves, legal moves, or critical-moment moves).
 */
export function verifyCoachOutputGrounding(
  text: string,
  allowedSans: string[],
): GroundedCheckResult {
  const normalizedAllowed = new Set<string>();
  const allowedDestSquares = new Set<string>();

  for (const san of allowedSans) {
    const norm = normalizeSanToken(san);
    if (!norm) continue;
    normalizedAllowed.add(norm);
    const dest = norm.match(/([a-h][1-8])(?:=[QRBN])?$/);
    if (dest) {
      allowedDestSquares.add(dest[1]);
    }
  }

  // Matches:
  // 1) Castling: O-O-O, O-O
  // 2) Piece moves: Nf3, Qxd5+, Rad1, R1e2#, B7xf5+
  // 3) Pawn captures: exd5, axb8=Q+
  // 4) Pawn promotions: e8=Q#
  // 5) Simple pawn pushes: e4, d5+ (checked carefully against square-mention prepositions)
  const sanRegex =
    /(?<![A-Za-z0-9_-])(O-O-O[+#]?|O-O[+#]?|[KQRBN][a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?|[a-h]x[a-h][1-8](?:=[QRBN])?[+#]?|[a-h][18]=[QRBN][+#]?|[a-h][2-7][+#]?)(?![A-Za-z0-9_-])/g;

  const flagged = new Set<string>();
  let match: RegExpExecArray | null;

  while ((match = sanRegex.exec(text)) !== null) {
    const rawToken = match[1];
    const norm = normalizeSanToken(rawToken);
    if (normalizedAllowed.has(norm)) {
      continue;
    }

    // For bare coordinate tokens like "e4" or "d5" (without +, #, x, or =), ignore when
    // clearly referring to a board square in prose ("on e4", "controls d5", "the f7 square").
    if (/^[a-h][2-7]$/.test(rawToken)) {
      const before = text.slice(Math.max(0, match.index - 24), match.index);
      const after = text.slice(match.index + rawToken.length, match.index + rawToken.length + 12);
      if (
        SQUARE_CONTEXT_PREFIX.test(before) ||
        /^\s*(?:square|pawn|bishop|knight|rook|queen|king|outpost)\b/i.test(after) ||
        allowedDestSquares.has(rawToken)
      ) {
        continue;
      }
    }

    flagged.add(rawToken);
  }

  return {
    passed: flagged.size === 0,
    flaggedMoves: Array.from(flagged),
  };
}

function humanizeScore(score: EngineScore): string {
  if (score.type === "mate") {
    const count = Math.abs(score.value);
    return count === 0 ? "Checkmate" : `Mate in ${count}`;
  }
  return formatEngineScore(score);
}

type Color = PlayerColor;

function capitalize(text: string): string {
  return text ? `${text[0].toUpperCase()}${text.slice(1)}` : text;
}

/** Mate distance for the mover, positive when the mover is the one mating. */
function moverMateIn(score: EngineScore | undefined, mover: Color): number | null {
  if (!score || score.type !== "mate" || score.value === 0) return null;
  const moverWins = (score.value > 0) === (mover === "w");
  return moverWins ? Math.abs(score.value) : null;
}

function scoreForMover(score: EngineScore, mover: Color): number {
  const sign = mover === "w" ? 1 : -1;
  if (score.type === "cp") return score.value * sign;
  const mateSign = score.value >= 0 ? 1 : -1;
  return mateSign * sign * (10_000 - Math.min(99, Math.abs(score.value)) * 10);
}

function parseEvalDisplay(display: string): EngineScore | null {
  const trimmed = display.trim().replace("−", "-");
  const mate = /^(-)?M(\d+)$/i.exec(trimmed);
  if (mate) {
    const value = Number(mate[2]);
    return { type: "mate", value: mate[1] ? -value : value };
  }
  const pawns = Number.parseFloat(trimmed);
  return Number.isFinite(pawns) ? { type: "cp", value: Math.round(pawns * 100) } : null;
}

const CENTER_SQUARES = new Set(["d4", "e4", "d5", "e5"]);

/** One sentence saying what the move physically does on the board. */
function describeMoveAction(move: MoveConsequences, owner: string, enemyOwner: string): string {
  if (move.castle) {
    return `It castles ${move.castle}: the king goes to ${move.to} and the rook comes toward the center.`;
  }
  if (move.promotion) {
    const capture = move.captured
      ? `, taking ${enemyOwner} ${move.captured.name} on ${move.captured.square},`
      : "";
    return `It pushes ${owner} pawn to ${move.to}${capture} and turns it into a ${move.promotion}.`;
  }
  if (move.captured) {
    const capturedName = move.enPassant ? "pawn (en passant)" : move.captured.name;
    return `It takes ${enemyOwner} ${capturedName} on ${move.captured.square} with ${owner} ${move.pieceName}.`;
  }
  return `It moves ${owner} ${move.pieceName} from ${move.from} to ${move.to}.`;
}

/** The threat or tactic the move creates, if any. */
function describeMoveThreat(move: MoveConsequences, enemyOwner: string, enemyName: string): string | null {
  if (move.givesMate) return "That is checkmate.";
  if (move.givesStalemate) return "That is stalemate, so the game ends in a draw.";
  if (move.attackedTargets.length >= 2) {
    return `It attacks ${listPieces(enemyOwner, move.attackedTargets)} at the same time${move.givesCheck ? ", with check" : ""}.`;
  }
  if (move.givesCheck) return `It gives check, so ${enemyName} must answer that first.`;
  const single = move.attackedTargets.find((t) => t.piece !== "k");
  if (single) return `It attacks ${enemyOwner} ${single.name} on ${single.square}.`;
  return null;
}

/** Immediate material result of the move, stated only when it is a clean gain. */
function describeMaterial(move: MoveConsequences): string | null {
  if (move.materialDelta <= 0) return null;
  if (move.captured && move.capturedWasDefended) {
    return `The ${move.captured.name} was protected, so expect a recapture.`;
  }
  const points = move.materialDelta;
  return `That gains ${points} ${points === 1 ? "point" : "points"} of material on the spot.`;
}

/** Quiet-move purpose: what it defends, what it rescues, or how it develops. */
function describeMovePurpose(move: MoveConsequences, owner: string): string[] {
  const out: string[] = [];
  if (move.escapedAttack) {
    out.push(`It moves ${owner} ${move.pieceName} out of the attack.`);
  }
  if (move.protectedPieces.length > 0) {
    out.push(`It protects ${listPieces(owner, move.protectedPieces)}.`);
  }
  if (out.length === 0 && !move.captured && !move.castle && !move.promotion) {
    const homeRank = move.color === "w" ? "1" : "8";
    if (move.piece === "p" && CENTER_SQUARES.has(move.to)) {
      out.push("It puts a pawn in the center.");
    } else if ((move.piece === "n" || move.piece === "b") && move.from[1] === homeRank) {
      out.push(`It brings the ${move.pieceName} into play.`);
    }
  }
  return out;
}

function headlineForBestMove(move: MoveConsequences, mateIn: number | null): string {
  const san = move.san;
  if (move.givesMate) return `${san} is checkmate`;
  if (mateIn !== null) return `${san} starts a forced mate in ${mateIn}`;
  if (move.attackedTargets.length >= 2) return `${san} attacks two pieces at once`;
  if (move.captured && !move.capturedWasDefended) {
    return `${san} wins the unprotected ${move.captured.name}`;
  }
  if (move.captured) return `${san} takes the ${move.captured.name} on ${move.captured.square}`;
  if (move.promotion) return `${san} makes a new ${move.promotion}`;
  if (move.givesCheck) return `${san} gives check`;
  if (move.castle) return `${san} castles the king ${move.castle}`;
  const single = move.attackedTargets.find((t) => t.piece !== "k");
  if (single) return `${san} attacks the ${single.name} on ${single.square}`;
  if (move.escapedAttack) return `${san} saves the attacked ${move.pieceName}`;
  const guarded = move.protectedPieces[0];
  if (guarded) return `${san} protects the ${guarded.name} on ${guarded.square}`;
  if (move.piece === "p" && CENTER_SQUARES.has(move.to)) return `${san} puts a pawn in the center`;
  const homeRank = move.color === "w" ? "1" : "8";
  if ((move.piece === "n" || move.piece === "b") && move.from[1] === homeRank) {
    return `${san} brings the ${move.pieceName} into play`;
  }
  return `${san} is the engine's first choice`;
}

/**
 * Offline explanation of the engine's best move, built only from chess.js facts
 * about that move and the engine's own scores and line.
 */
export function buildDeterministicMoveFallback(
  input: ExplainMoveInput,
): CoachStructuredPayload {
  const fenSide = input.fen.split(" ")[1] === "b" ? "b" : "w";
  const mover: Color = input.sideToMove ?? fenSide;
  const owner = `${colorName(mover)}'s`;
  const enemy = colorName(otherColor(mover));
  const enemyOwner = `${enemy}'s`;
  const bestScore = input.bestScore ?? parseEvalDisplay(input.evalDisplay) ?? undefined;
  const move = safeConsequences(input.fen, input.bestMoveUci ?? input.bestMoveSan);

  if (!move) {
    return {
      headline: `${input.bestMoveSan} is the engine's first choice`,
      explanation: bestScore
        ? `After it, ${describeAdvantage(bestScore)}.`
        : `${input.bestMoveSan} is the move the engine rates highest here.`,
      tacticalPlan: describeLineAndAlternative(input, mover, enemy),
    };
  }

  const sentences = move.givesMate
    ? [describeMoveAction(move, owner, enemyOwner), "That is checkmate."]
    : [
        describeMoveAction(move, owner, enemyOwner),
        describeMoveThreat(move, enemyOwner, enemy),
        ...describeMovePurpose(move, owner).filter(
          (line) => !headlineForBestMove(move, null).endsWith(line.replace(/^It /, "").replace(/\.$/, "")),
        ),
        describeMaterial(move),
        move.hangingAfter.length > 0
          ? `It leaves ${listPieces(owner, move.hangingAfter.slice(0, 1))} under attack, and the engine still rates it best.`
          : null,
        bestScore ? `After it, ${describeAdvantage(bestScore)}.` : null,
      ].filter((line): line is string => Boolean(line));

  return {
    headline: headlineForBestMove(move, moverMateIn(bestScore, mover)),
    explanation: sentences.join(" "),
    tacticalPlan: describeLineAndAlternative(input, mover, enemy),
  };
}

function describeLineAndAlternative(input: ExplainMoveInput, mover: Color, enemy: string): string {
  const parts: string[] = [];
  const [first, reply, followUp] = input.pvSan;
  if (first && reply && followUp) {
    parts.push(`If ${enemy} answers ${reply}, the engine's plan continues with ${followUp}.`);
  } else if (first && reply) {
    parts.push(`The engine expects ${enemy} to answer ${reply}.`);
  }
  if (input.secondBestSan && input.bestScore && input.secondBestScore) {
    const gapPawns =
      (scoreForMover(input.bestScore, mover) - scoreForMover(input.secondBestScore, mover)) / 100;
    if (input.bestScore.type === "mate" && input.secondBestScore.type !== "mate") {
      parts.push(`The next choice, ${input.secondBestSan}, does not force mate.`);
    } else if (gapPawns >= 0.5 && gapPawns < 50) {
      parts.push(`It is about ${formatPawns(gapPawns)} better than the next choice, ${input.secondBestSan}.`);
    } else if (gapPawns < 0.5) {
      parts.push(`${input.secondBestSan} is almost as good.`);
    }
  }
  return parts.length > 0 ? parts.join(" ") : `Play ${input.bestMoveSan}.`;
}

/** Why the opponent's best reply to `played` hurts, from chess.js facts about that reply. */
function describeReplyDamage(
  played: MoveConsequences,
  reply: MoveConsequences | null,
  opponentName: string,
  owner: string,
): { headline: string; sentence: string } | null {
  if (reply) {
    if (reply.givesMate) {
      return {
        headline: `${played.san} allows checkmate`,
        sentence: `After ${played.san}, ${opponentName} has ${reply.san}, which is checkmate.`,
      };
    }
    const replyCapture = reply.captured;
    const takerValue = PIECE_POINT_VALUES[reply.piece];
    if (replyCapture && replyCapture.piece !== "p") {
      if (!reply.capturedWasDefended) {
        return {
          headline: `${played.san} lets ${opponentName} take ${owner} ${replyCapture.name}`,
          sentence: `After ${played.san}, ${opponentName} can answer ${reply.san} and take ${owner} unprotected ${replyCapture.name} on ${replyCapture.square}.`,
        };
      }
      if (takerValue < replyCapture.value) {
        return {
          headline: `${played.san} lets ${opponentName} win ${owner} ${replyCapture.name}`,
          sentence: `After ${played.san}, ${opponentName} can answer ${reply.san}, taking ${owner} ${replyCapture.name} on ${replyCapture.square} with a ${reply.pieceName}.`,
        };
      }
    }
    if (reply.attackedTargets.length >= 2) {
      return {
        headline: `${played.san} allows a double attack`,
        sentence: `After ${played.san}, ${opponentName} can play ${reply.san}, attacking ${listPieces(owner, reply.attackedTargets)} at once.`,
      };
    }
    if (replyCapture && replyCapture.piece === "p" && !reply.capturedWasDefended) {
      return {
        headline: `${played.san} lets ${opponentName} win a pawn`,
        sentence: `After ${played.san}, ${opponentName} can answer ${reply.san} and take ${owner} unprotected pawn on ${replyCapture.square}.`,
      };
    }
    if (replyCapture) {
      return {
        headline: `${played.san} allows ${reply.san}`,
        sentence: `After ${played.san}, ${opponentName} can answer ${reply.san}, taking ${owner} ${replyCapture.name} on ${replyCapture.square}.`,
      };
    }
    if (reply.givesCheck) {
      return {
        headline: `${played.san} allows the check ${reply.san}`,
        sentence: `After ${played.san}, ${opponentName} can answer with the check ${reply.san}.`,
      };
    }
  }
  const hanging = played.hangingAfter[0];
  if (hanging) {
    return {
      headline: `${played.san} leaves ${owner} ${hanging.name} under attack`,
      sentence: `${played.san} leaves ${owner} ${hanging.name} on ${hanging.square} under attack.`,
    };
  }
  return null;
}

/** What the better move would have achieved, from chess.js facts about it. */
function describeMissedChance(
  played: string,
  best: MoveConsequences,
  enemyOwner: string,
): { headline: string; sentence: string } | null {
  if (best.givesMate) {
    return {
      headline: `${played} misses checkmate with ${best.san}`,
      sentence: `${best.san} was checkmate: ${describeMoveAction(best, "your", enemyOwner).replace(/^It /, "it ")}`,
    };
  }
  if (best.captured && best.captured.piece !== "p") {
    return {
      headline: `${played} misses ${best.san}`,
      sentence: `${best.san} took ${enemyOwner} ${best.captured.name} on ${best.captured.square}.`,
    };
  }
  if (best.attackedTargets.length >= 2) {
    return {
      headline: `${played} misses a double attack`,
      sentence: `${best.san} attacked ${listPieces(enemyOwner, best.attackedTargets)} at once.`,
    };
  }
  return null;
}

export function buildDeterministicCounterfactualFallback(
  input: ExplainCounterfactualInput,
): CoachStructuredPayload {
  const { report } = input;
  const mover: Color = sideToMoveOf(report.fen);
  const owner = `${colorName(mover)}'s`;
  const enemy = colorName(otherColor(mover));
  const enemyOwner = `${enemy}'s`;
  const refSan = report.referenceMove.san;
  const altSan = report.alternativeMove.san;
  const pawns = Math.abs(Math.round(report.cpLoss)) / 100;
  const refMove = safeConsequences(report.fen, report.referenceMove.uci);
  const altMove = safeConsequences(report.fen, report.alternativeMove.uci);
  const topReply = report.opponentReplies[0];
  const replyMove =
    altMove && topReply ? safeConsequences(altMove.fenAfter, topReply.uci) : null;

  const mateInvolved =
    report.referenceMove.score.type === "mate" ||
    report.alternativeMove.score.type === "mate" ||
    pawns >= 50;

  const reason = counterfactualKeyReason(input);
  const concrete = reason && reason.kind !== "engine_preference" ? reason : null;
  const damage =
    !concrete && altMove ? describeReplyDamage(altMove, replyMove, enemy, owner) : null;
  const refAction = refMove
    ? `${refSan} instead: ${describeMoveAction(refMove, owner, enemyOwner).replace(/^It /, "it ")}`
    : null;
  const refThreat = refMove ? describeMoveThreat(refMove, enemyOwner, enemy) : null;

  const sentences: string[] = [];
  if (concrete) sentences.push(concrete.statement);
  else if (damage) sentences.push(damage.sentence);
  if (mateInvolved) {
    sentences.push(
      `With ${refSan}, ${describeAdvantage(report.referenceMove.score)}; with ${altSan}, ${describeAdvantage(report.alternativeMove.score)}.`,
    );
  } else if (pawns > 0) {
    sentences.push(`${altSan} gives away about ${formatPawns(pawns)} compared with ${refSan}.`);
  } else {
    sentences.push(`${altSan} is just as good as ${refSan} here.`);
  }
  if (refAction) sentences.push(capitalize(refAction));
  if (refThreat && sentences.length < 3) sentences.push(refThreat);

  return {
    headline: concrete
      ? `${refSan} is better: ${concrete.headline}`
      : damage
        ? `${refSan} is better: ${damage.headline}`
        : pawns > 0 || mateInvolved
          ? `${refSan} is better than ${altSan}`
          : `${altSan} works as well as ${refSan}`,
    explanation: sentences.join(" "),
    tacticalPlan:
      report.referenceMove.pvSan.length > 1
        ? `The engine's line: ${report.referenceMove.pvSan.slice(0, 4).join(" ")}.`
        : `Play ${refSan}.`,
  };
}

/**
 * The Compare answer check: the move check, the key reason when the compared
 * move is clearly weaker, and no statement that contradicts the checked facts.
 */
export function verifyCounterfactualAnswer(
  payload: CoachStructuredPayload,
  input: ExplainCounterfactualInput,
): GroundedCheckResult {
  const { report } = input;
  const all = [payload.headline, payload.explanation, payload.tacticalPlan].join("\n");
  const moves = verifyCoachOutputGrounding(all, collectAllowedSansForCounterfactual(input));
  const reason = counterfactualKeyReason(input);
  const shown = `${payload.headline}\n${payload.explanation}`;
  const missingFacts =
    reason && missingReasonTerms(shown, reason).length > 0 ? [reason.subject] : [];
  const ref = safeConsequences(report.fen, report.referenceMove.uci);
  const alt = safeConsequences(report.fen, report.alternativeMove.uci);
  const reply =
    alt && report.opponentReplies[0]
      ? safeConsequences(alt.fenAfter, report.opponentReplies[0].uci)
      : null;
  const contradictions = findContradictions(all, {
    fens: [
      report.fen,
      ...positionsAlongLine(report.fen, report.referenceMove.pvSan),
      ...positionsAlongLine(report.fen, report.alternativeMove.pvSan),
      ...(alt
        ? report.opponentReplies.flatMap((r) => positionsAlongLine(alt.fenAfter, r.pvSan))
        : []),
    ],
    player: sideToMoveOf(report.fen),
    mateInFacts: mateIsChecked(
      reason,
      [
        report.referenceMove.score,
        report.alternativeMove.score,
        ...report.opponentReplies.map((r) => r.score),
      ],
      [ref, alt, reply],
      report.facts,
    ),
    weakMove: report.cpLoss >= 50 ? report.alternativeMove.san : null,
  });
  const allContradictions = [...contradictions, ...findKeyReasonContradictions(all, reason)];
  return {
    passed: moves.passed && missingFacts.length === 0 && allContradictions.length === 0,
    flaggedMoves: moves.flaggedMoves,
    missingFacts,
    contradictions: allContradictions,
  };
}

/** Positions reached along a whole line of moves, stopping at the first illegal one. */
function positionsAlongLine(fen: string, sans: readonly string[]): string[] {
  const out: string[] = [];
  let current = fen;
  for (const san of sans) {
    const move = safeConsequences(current, san);
    if (!move) break;
    out.push(move.fenAfter);
    current = move.fenAfter;
  }
  return out;
}

/**
 * The Free Board explanation check: the move check, and no statement that
 * contradicts the checked facts (a piece where none stands along the engine's
 * line, or a mate the engine did not find).
 */
export function moveExplanationClaimContext(input: ExplainMoveInput): ClaimCheckContext {
  const line = input.pvSan.length > 0 ? input.pvSan : [input.bestMoveSan];
  const best = safeConsequences(input.fen, input.bestMoveUci ?? input.bestMoveSan);
  return {
    fens: [input.fen, ...positionsAlongLine(input.fen, line)],
    player: input.sideToMove ?? sideToMoveOf(input.fen),
    mateInFacts: mateIsChecked(
      null,
      [input.bestScore, input.secondBestScore, parseEvalDisplay(input.evalDisplay) ?? undefined],
      [best],
      input.facts,
    ),
    weakMove: null,
  };
}

export function verifyMoveExplanationAnswer(
  payload: CoachStructuredPayload,
  input: ExplainMoveInput,
): GroundedCheckResult {
  const all = [payload.headline, payload.explanation, payload.tacticalPlan].join("\n");
  const moves = verifyCoachOutputGrounding(all, collectAllowedSansForMove(input));
  const contradictions = findContradictions(all, moveExplanationClaimContext(input));
  return {
    passed: moves.passed && contradictions.length === 0,
    flaggedMoves: moves.flaggedMoves,
    contradictions,
  };
}

export function buildDeterministicPuzzleHintFallback(
  input: ExplainPuzzleHintInput,
): CoachStructuredPayload {
  const { exercise, hintStage, deterministicHint } = input;
  const stageLabel =
    hintStage === 1
      ? `Theme nudge (${exercise.theme})`
      : hintStage === 2
        ? `Focus on the key piece (${exercise.theme})`
        : `Solution reveal: ${exercise.solutionSan}`;

  let tacticalPlan: string;
  if (hintStage < 3) {
    let forcing: { checks: number; captures: number } | null = null;
    try {
      forcing = countForcingMoves(exercise.fen);
    } catch {
      forcing = null;
    }
    tacticalPlan = forcing
      ? `You have ${forcing.checks} ${forcing.checks === 1 ? "check" : "checks"} and ${forcing.captures} ${forcing.captures === 1 ? "capture" : "captures"} to choose from here.`
      : "Look at every check and capture first.";
  } else {
    const solution = safeConsequences(exercise.fen, exercise.solutionUci);
    const owner = `${colorName(exercise.sideToMove)}'s`;
    const enemy = colorName(otherColor(exercise.sideToMove));
    tacticalPlan = solution
      ? [
          `${exercise.solutionSan}: ${describeMoveAction(solution, owner, `${enemy}'s`).replace(/^It /, "it ")}`,
          describeMoveThreat(solution, `${enemy}'s`, enemy),
        ]
          .filter(Boolean)
          .join(" ")
      : `Play ${exercise.solutionSan}.`;
  }

  return {
    headline: stageLabel,
    explanation: deterministicHint,
    tacticalPlan,
  };
}

/** "1 mistake", "2 mistakes", "0 big mistakes". */
export function countOf(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/** Positions "Add to Training" turns into drills: mistakes and big mistakes of a pawn or more, at most 6. */
const DRILL_MIN_CP_LOSS = 100;
const DRILL_MAX = 6;

/** What to practise, from the key reason behind the game's worst move. */
const DRILL_FOCUS: Record<KeyReason["kind"], string> = {
  mate_unstoppable: "Spotting mate threats a few moves earlier",
  allows_mate: "Checking the opponent's checks before every move",
  allows_forced_mate: "Checking the opponent's checks before every move",
  loses_piece: "Seeing which pieces a move leaves unprotected",
  allows_double_attack: "Spotting double attacks before they happen",
  loses_pawn: "Seeing which pawns a move leaves unprotected",
  leaves_piece_hanging: "Seeing which pieces a move leaves unprotected",
  misses_mate: "Looking for checkmate first",
  misses_piece: "Looking for free material first",
  misses_double_attack: "Looking for double attacks",
  engine_preference: "Comparing two candidate moves before choosing",
};

/** The concrete habit that would have prevented the game's worst move. */
function habitFor(reason: KeyReason, moveNumber: number, played: string): string {
  switch (reason.kind) {
    case "loses_piece":
    case "loses_pawn":
    case "leaves_piece_hanging":
      return `Before each move, check what it leaves unprotected: on move ${moveNumber}, ${played} did not.`;
    case "allows_mate":
    case "allows_forced_mate":
    case "mate_unstoppable":
      return `Before each move, list the opponent's checks: on move ${moveNumber}, ${played} allowed mate.`;
    case "allows_double_attack":
      return `Before each move, look for the opponent's double attacks: on move ${moveNumber}, ${played} allowed one.`;
    case "misses_mate":
    case "misses_piece":
    case "misses_double_attack":
      return `Look at checks and captures first: on move ${moveNumber}, ${played} missed one.`;
    default:
      return `On move ${moveNumber}, compare ${played} with the engine's move before choosing.`;
  }
}

function plyKeyReason(ply: GameReviewReport["plies"][number]): KeyReason {
  // The costliest move may be either side's, so the reason names sides by colour.
  return findKeyReason({
    fenBefore: ply.fenBefore,
    playedSan: ply.san,
    bestSan: ply.bestSan,
    replySan: ply.replySan,
    scoreBefore: ply.evalBefore,
    scoreAfter: ply.evalAfter,
    voice: "colors",
  });
}

/**
 * Offline study plan, built only from the review's real figures: each side's
 * accuracy and move counts (with correct singular and plural), the worst
 * move and the key reason behind it, and the drills Add to Training will
 * actually create.
 */
export function buildDeterministicDeepReviewFallback(
  report: GameReviewReport,
): DeepReviewStructuredPayload {
  const [white, black] = sideReviews(report);
  const fullMoves = fullMovesOf(report.totalPlies);
  const topMoment = report.criticalMoments[0];
  const topReason = topMoment ? plyKeyReason(topMoment) : null;
  const drills = drillCountOf(report);
  const worstSlip = topMoment
    ? null
    : [...report.plies]
        .filter((ply) => ply.classification === "inaccuracy")
        .sort((a, b) => b.cpLoss - a.cpLoss)[0];

  const errorsOf = (side: typeof white) =>
    `${countOf(side.counts.blunder, "big mistake")}, ${countOf(side.counts.mistake, "mistake")}, ${countOf(side.counts.inaccuracy, "minor slip")}`;
  const topSide = topMoment ? (topMoment.color === "w" ? white : black) : null;

  const topWeakness =
    topMoment && topReason && topSide
      ? `${topSide.side} made ${topSide.counts.blunder > 0 ? countOf(topSide.counts.blunder, "big mistake") : countOf(topSide.counts.mistake, "mistake")}; the costliest was move ${topMoment.moveNumber}, ${topMoment.san} instead of ${topMoment.bestSan}: ${topReason.statement}`
      : worstSlip
        ? `No mistakes; the largest minor slip was move ${worstSlip.moveNumber}, ${worstSlip.san}, where ${worstSlip.bestSan} was about ${formatPawns(worstSlip.cpLoss / 100)} better.`
        : "No mistakes and no minor slips: every move stayed within half a pawn of the engine's choice.";

  const close = (color: "w" | "b") =>
    report.plies.filter(
      (ply) => ply.color === color && (ply.classification === "best" || ply.classification === "good"),
    ).length;
  const stronger =
    white.accuracy >= black.accuracy
      ? { side: white, color: "w" as const }
      : { side: black, color: "b" as const };

  const studyPlan: string[] = [];
  if (topMoment) {
    studyPlan.push(
      `Replay move ${topMoment.moveNumber}: set up the position before ${topMoment.san} and find why ${topMoment.bestSan} was better.`,
    );
  } else if (worstSlip) {
    studyPlan.push(
      `Replay move ${worstSlip.moveNumber}: compare ${worstSlip.san} with ${worstSlip.bestSan}.`,
    );
  }
  studyPlan.push(
    drills > 0
      ? `Add the ${countOf(drills, "mistake position")} from this game to Training and solve ${drills === 1 ? "it" : "them"} until the right move comes at once.`
      : "Nothing from this game to drill: no move lost a pawn or more.",
  );
  if (topMoment && topReason) {
    studyPlan.push(habitFor(topReason, topMoment.moveNumber, topMoment.san));
  }

  return {
    executiveSummary: `${report.title} lasted ${countOf(fullMoves, "move")}. White: ${white.accuracy.toFixed(1)}% accuracy, ${errorsOf(white)}. Black: ${black.accuracy.toFixed(1)}% accuracy, ${errorsOf(black)}.`,
    topWeakness,
    strength: `${stronger.side.side} played ${close(stronger.color)} of ${countOf(stronger.side.moves, "move")} within half a pawn of the engine's choice (${stronger.side.accuracy.toFixed(1)}% accuracy).`,
    studyPlan,
    drillFocus: topReason ? DRILL_FOCUS[topReason.kind] : "Keeping the same care in the next game",
  };
}

/** Plain units in every field of a study plan (see `plainStudyPlanText`). */
export function plainDeepReviewAnswer(payload: DeepReviewStructuredPayload): DeepReviewStructuredPayload {
  return {
    executiveSummary: plainStudyPlanText(payload.executiveSummary),
    topWeakness: plainStudyPlanText(payload.topWeakness),
    strength: plainStudyPlanText(payload.strength),
    studyPlan: payload.studyPlan.map(plainStudyPlanText),
    drillFocus: plainStudyPlanText(payload.drillFocus),
  };
}

/** Every pawn figure and material point the study-plan facts give, for the figure check. */
export function studyPlanFigureFacts(report: GameReviewReport): StudyPlanFigureFacts {
  const pawnFigures = report.plies
    .filter(lossInPawns)
    .map((ply) => Math.round((Math.abs(ply.cpLoss) / 100) * 10) / 10);
  const pointFigures = new Set<number>();
  for (const ply of [...report.criticalMoments, ...report.plies.filter((p) => p.classification !== "best" && p.classification !== "good")]) {
    for (const m of plyKeyReason(ply).statement.matchAll(/\b(\d+)\s+points?\b/g)) {
      pointFigures.add(Number(m[1]));
    }
  }
  return { report, pawnFigures, pointFigures: [...pointFigures], drills: drillCountOf(report) };
}

/**
 * The study plan's check: every move it names is in this game or the
 * engine's review lines; every count, accuracy, game length, move number,
 * pawn loss and drill count matches the review (a count given to one side
 * must be that side's); and no engine units (plies, centipawns) are left.
 */
export function verifyDeepReviewAnswer(
  payload: DeepReviewStructuredPayload,
  report: GameReviewReport,
): GroundedCheckResult {
  const text = [
    payload.executiveSummary,
    payload.topWeakness,
    payload.strength,
    ...payload.studyPlan,
    payload.drillFocus,
  ].join("\n");
  const moves = verifyCoachOutputGrounding(text, collectAllowedSansForDeepReview(report));
  const units = findEngineUnits(text).map((unit) => `engine units (${unit})`);
  const figures = findStudyPlanFigureProblems(text, studyPlanFigureFacts(report)).map(
    (problem) => `${problem.claim} (${problem.why})`,
  );
  const tactics = findContradictions(text, studyPlanClaimContext(report));
  const focusProblems = deepReviewFocusProblems(payload.topWeakness, report);
  const captureProblems = findDeepReviewCaptureProblems(text, report);
  const contradictions = [...units, ...figures, ...tactics, ...focusProblems, ...captureProblems];
  return {
    passed: moves.passed && contradictions.length === 0,
    flaggedMoves: moves.flaggedMoves,
    contradictions,
    checkedFigures: true,
  };
}

function containsSan(text: string, san: string): boolean {
  const bareSan = normalizeSanToken(san);
  const escaped = bareSan.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, "i").test(text);
}

/** The primary weakness must name the same checked moment and its computed key reason. */
function deepReviewFocusProblems(topWeakness: string, report: GameReviewReport): string[] {
  const moment = studyPlanMoments(report)[0];
  if (!moment) return [];

  const problems: string[] = [];
  if (!containsSan(topWeakness, moment.san)) {
    problems.push(`top weakness does not name move ${moment.moveNumber} (${moment.san})`);
  }
  const missing = missingReasonTerms(topWeakness, plyKeyReason(moment));
  if (missing.length > 0) {
    problems.push(`top weakness leaves out the checked reason (${missing.join(", ")})`);
  }
  return problems;
}

interface ReviewCaptureEvent {
  moveNumber: number;
  moverColor: PlayerColor;
  moverPiece: MoveConsequences["piece"];
  moverSquare: string;
  capturedColor: PlayerColor;
  capturedPiece: NonNullable<MoveConsequences["captured"]>["piece"];
  capturedSquare: string;
}

const PIECE_TO_WORD: Record<MoveConsequences["piece"], string> = {
  k: "king",
  q: "queen",
  r: "rook",
  b: "bishop",
  n: "knight",
  p: "pawn",
};

const WORD_TO_PIECE = Object.fromEntries(
  Object.entries(PIECE_TO_WORD).map(([piece, word]) => [word, piece]),
) as Record<string, MoveConsequences["piece"]>;

function reviewCaptureEvents(report: GameReviewReport): ReviewCaptureEvent[] {
  const events: ReviewCaptureEvent[] = [];
  const add = (fen: string, san: string) => {
    const move = safeConsequences(fen, san);
    if (!move?.captured) return move?.fenAfter ?? null;
    const moveNumber = Number(fen.split(/\s+/)[5]);
    events.push({
      moveNumber: Number.isInteger(moveNumber) && moveNumber > 0 ? moveNumber : 0,
      moverColor: move.color,
      moverPiece: move.piece,
      moverSquare: move.from,
      capturedColor: otherColor(move.color),
      capturedPiece: move.captured.piece,
      capturedSquare: move.captured.square,
    });
    return move.fenAfter;
  };
  const addLine = (startFen: string, sans: readonly string[]) => {
    let fen = startFen;
    for (const san of sans) {
      const nextFen = add(fen, san);
      if (!nextFen) break;
      fen = nextFen;
    }
  };

  for (const ply of report.plies) {
    add(ply.fenBefore, ply.san);
    if (ply.replySan) add(ply.fenAfter, ply.replySan);
  }
  for (const moment of studyPlanMoments(report)) {
    addLine(moment.fenBefore, moment.pvSan.length > 0 ? moment.pvSan : [moment.bestSan]);
  }
  return events;
}

/** Captures with both pieces and squares named must occur in the game or a checked engine line. */
function findDeepReviewCaptureProblems(text: string, report: GameReviewReport): string[] {
  const captureClaim =
    /\b(white|black)(?:['’]s)?\s+(king|queen|rook|bishop|knight|pawn)\s+(?:on|at)\s+([a-h][1-8])\s+(?:captures?|captured|takes?|took|wins?|won)\s+(?:(white|black)(?:['’]s)?\s+)?(?:the\s+)?(king|queen|rook|bishop|knight|pawn)\s+(?:on|at)\s+([a-h][1-8])\b/gi;
  const claims: Array<{ match: RegExpMatchArray; moveNumber?: number }> = [];

  for (const sentence of text.split(/(?<=[.!?])\s+|\n+/)) {
    const moveNumber = /\b(?:after|on)\s+move\s+(\d+)\b/i.exec(sentence)?.[1];
    for (const match of sentence.matchAll(captureClaim)) {
      claims.push({ match, ...(moveNumber ? { moveNumber: Number(moveNumber) } : {}) });
    }
  }

  if (claims.length === 0) return [];
  const events = reviewCaptureEvents(report);
  const problems: string[] = [];
  for (const { match, moveNumber } of claims) {
    const moverColor = match[1].toLowerCase() === "white" ? "w" : "b";
    const capturedColor = match[4]
      ? match[4].toLowerCase() === "white" ? "w" : "b"
      : otherColor(moverColor);
    const expected = {
      moverColor,
      moverPiece: WORD_TO_PIECE[match[2].toLowerCase()],
      moverSquare: match[3].toLowerCase(),
      capturedColor,
      capturedPiece: WORD_TO_PIECE[match[5].toLowerCase()],
      capturedSquare: match[6].toLowerCase(),
    };
    const grounded = events.some((event) =>
      (moveNumber === undefined || event.moveNumber === moveNumber) &&
      event.moverColor === expected.moverColor &&
      event.moverPiece === expected.moverPiece &&
      event.moverSquare === expected.moverSquare &&
      event.capturedColor === expected.capturedColor &&
      event.capturedPiece === expected.capturedPiece &&
      event.capturedSquare === expected.capturedSquare,
    );
    if (!grounded) problems.push(`unverified capture (${match[0]})`);
  }
  return problems;
}

/**
 * What a study plan may say about the board: the positions of the reviewed
 * game (before and after every move) and along the engine's lines for the
 * moves that were not best. Pieces are named by colour, so no side is "you".
 */
export function studyPlanClaimContext(report: GameReviewReport): ClaimCheckContext {
  const fens = new Set<string>();
  let mate = false;
  for (const ply of report.plies) {
    fens.add(ply.fenBefore);
    fens.add(ply.fenAfter);
    if (ply.classification !== "best" && ply.classification !== "good") {
      for (const fen of positionsAlongLine(ply.fenBefore, ply.pvSan)) fens.add(fen);
      if (ply.replySan) {
        for (const fen of positionsAlongLine(ply.fenAfter, [ply.replySan])) fens.add(fen);
      }
    }
    mate ||=
      ply.evalBefore.type === "mate" ||
      ply.evalAfter.type === "mate" ||
      /#/.test(ply.san) ||
      ply.pvSan.some((san) => san.includes("#")) ||
      ply.facts.some((fact) => MATE_IN_FACT.test(fact.statement)) ||
      plyKeyReason(ply).involvesMate;
  }
  return { fens: [...fens], player: null, mateInFacts: mate, weakMove: null };
}

function addFactTokens(set: Set<string>, facts: GroundedFact[] | undefined): void {
  for (const fact of facts ?? []) {
    for (const tok of extractSanTokensFromText(fact.statement)) {
      set.add(tok);
    }
  }
}

/**
 * Moves the explain-move answer may name: the engine's best move, its line, the
 * second-best move and moves inside verified facts. The prompt allows nothing
 * else, so any other move in model text is treated as invented.
 */
export function collectAllowedSansForMove(input: ExplainMoveInput): string[] {
  const set = new Set<string>([input.bestMoveSan, ...input.pvSan]);
  if (input.secondBestSan) set.add(input.secondBestSan);
  addFactTokens(set, input.facts);
  return Array.from(set);
}

export function collectAllowedSansForCounterfactual(
  input: ExplainCounterfactualInput,
): string[] {
  const { report } = input;
  const set = new Set<string>([
    report.referenceMove.san,
    report.alternativeMove.san,
    ...report.referenceMove.pvSan,
    ...report.alternativeMove.pvSan,
  ]);
  for (const r of report.opponentReplies) {
    set.add(r.san);
    for (const m of r.pvSan) set.add(m);
  }
  addFactTokens(set, report.facts);
  return Array.from(set);
}

export function collectAllowedSansForPuzzleHint(input: ExplainPuzzleHintInput): string[] {
  const set = new Set<string>([input.exercise.solutionSan]);
  addFactTokens(set, input.facts);
  return Array.from(set);
}

export function verifyPuzzleHintAnswer(payload: CoachStructuredPayload, input: ExplainPuzzleHintInput): GroundedCheckResult {
  const { exercise } = input;
  const text = [payload.headline, payload.explanation, payload.tacticalPlan].join("\n");
  const moves = verifyCoachOutputGrounding(text, collectAllowedSansForPuzzleHint(input));
  const solution = safeConsequences(exercise.fen, exercise.solutionUci);
  const fens = solution ? [exercise.fen, solution.fenAfter] : [exercise.fen];
  const contradictions = [
    ...unsupportedPuzzlePieces(text, fens, exercise.sideToMove),
    ...findContradictions(text, { fens, player: exercise.sideToMove, weakMove: null,
      mateInFacts: mateIsChecked(null, [], [solution], input.facts ?? []) }),
  ];
  return { ...moves, passed: moves.passed && contradictions.length === 0, contradictions };
}

export function collectAllowedSansForDeepReview(
  report: GameReviewReport,
): string[] {
  const set = new Set<string>();
  for (const ply of report.plies) {
    set.add(ply.san);
    set.add(ply.bestSan);
    if (ply.replySan) set.add(ply.replySan);
    for (const m of ply.pvSan) set.add(m);
  }
  for (const m of report.criticalMoments) {
    set.add(m.san);
    set.add(m.bestSan);
    for (const pv of m.pvSan) set.add(pv);
  }
  return Array.from(set);
}

export function stripSpoilerFromHint(
  payload: CoachStructuredPayload,
  solutionSan: string,
  hintStage: 1 | 2 | 3,
): CoachStructuredPayload {
  if (hintStage >= 3 || !solutionSan) return payload;
  const bare = normalizeSanToken(solutionSan);
  const candidates = Array.from(new Set([solutionSan, bare].filter(Boolean))).sort(
    (a, b) => b.length - a.length,
  );
  const pattern = candidates
    .map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|");
  const re = new RegExp(`(?<![A-Za-z0-9])(?:${pattern})(?![A-Za-z0-9])`, "g");
  return {
    headline: payload.headline.replace(re, "the key move"),
    explanation: payload.explanation.replace(re, "the key move"),
    tacticalPlan: payload.tacticalPlan.replace(re, "the key move"),
  };
}

/** "62 of 100" for a 0-1 style score (a scale, not a percentage of games). */
function styleScore(value: number): string {
  return `${Math.round(Math.max(0, Math.min(1, value)) * 100)} of 100`;
}

function colorWord(color: "w" | "b"): "White" | "Black" {
  return color === "w" ? "White" : "Black";
}

/** Offline scouting report for a built-in R9 agent, based only on its level setting and set openings. */
function buildAgentScoutingFallback(twin: OpponentTwinProfile): ScoutingReportStructuredPayload {
  const level = strengthLevelName(twin.style.targetElo);
  const asSide = (color: "w" | "b") =>
    twin.topOpenings.filter((op) => op.color === color).map((op) => shortOpeningName(op.name));
  const white = asSide("w");
  const black = asSide("b");
  const sets = [
    white.length > 0 ? `${joinWords(white)} as White` : null,
    black.length > 0 ? `${joinWords(black)} as Black` : null,
  ].filter((part): part is string => part !== null);
  const first = twin.topOpenings[0];
  const second = twin.topOpenings.find((op) => first && op.color !== first.color);
  const gamePlan: string[] = [];
  for (const op of [first, second]) {
    if (op) {
      gamePlan.push(
        `Prepare for its ${shortOpeningName(op.name)} as ${colorWord(op.color)}${op.moves ? `: ${op.moves}` : ""}.`,
      );
    }
  }
  if (gamePlan.length === 0) gamePlan.push("There are no set opening lines to prepare.");
  if (gamePlan.length === 1) gamePlan.push("Look for forcing moves as the game develops.");
  gamePlan.push("Outside its set openings, R9 selects moves with local search.");
  return {
    headline: `${twin.name} — built-in R9 practice agent, ${level} setting`,
    styleSummary: `A built-in R9 practice agent using the ${level} setting. This is an app setting, not an Elo rating or a measured playing-strength estimate.`,
    keyOpenings: sets.length > 0 ? `Set openings: ${sets.join("; ")}.` : "It has no set openings.",
    weaknessToTarget: "No measured player weakness is available for this built-in agent.",
    gamePlan,
  };
}

/** "a, b and c". */
function joinWords(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * Offline scouting report, built only from the imported statistics: the
 * player's most played openings (short names, real game counts and scores),
 * the opening where they score worst, their castling habit and game length.
 */
export function buildDeterministicScoutingFallback(
  twin: OpponentTwinProfile,
): ScoutingReportStructuredPayload {
  if (isBuiltInAgent(twin)) return buildAgentScoutingFallback(twin);
  const { style } = twin;
  const shortName = twin.name.split(" — ")[0].trim() || twin.name;
  const rating = measuredRating(twin);
  const strengthNote =
    rating !== null
      ? ` (rated about ${rating})`
      : twin.source === "preset"
        ? ""
        : ` (${strengthLevelName(style.targetElo)} level)`;

  const castling = style.castlingBias;
  const castleSummary =
    castling.queensideRate >= 0.2
      ? `castles queenside in ${Math.round(castling.queensideRate * 100)}% of games`
      : castling.kingsideRate >= 0.5
        ? `castles kingside in ${Math.round(castling.kingsideRate * 100)}% of games`
        : `stays uncastled in ${Math.round(castling.uncastledRate * 100)}% of games`;

  const openingLine = (op: OpponentTwinProfile["topOpenings"][number]) =>
    `${shortOpeningName(op.name)} as ${colorWord(op.color)} (${op.games} ${op.games === 1 ? "game" : "games"}, ${Math.round(op.winRate * 100)}% score)`;
  const top = twin.topOpenings.slice(0, 2);
  const keyOpenings =
    top.length > 0
      ? `Most played: ${top.map(openingLine).join("; ")}.`
      : `No opening was played more than once in ${twin.gameCount} ${twin.gameCount === 1 ? "game" : "games"}.`;

  // The repeated opening where the player scores worst, when there is one.
  const weakest = twin.topOpenings
    .filter((op) => op.games >= 2)
    .sort((a, b) => a.winRate - b.winRate || b.games - a.games)[0];
  const weaknessToTarget = weakest
    ? `Scores only ${Math.round(weakest.winRate * 100)}% with ${shortOpeningName(weakest.name)} as ${colorWord(weakest.color)} (${weakest.games} games)${weakest.moves ? `, after ${weakest.moves}` : ""}.`
    : castling.uncastledRate >= 0.3
      ? `Stays uncastled in ${Math.round(castling.uncastledRate * 100)}% of games, so an early open centre can catch the king.`
      : `No repeated opening with a weak score in ${twin.gameCount} ${twin.gameCount === 1 ? "game" : "games"}; ${shortName} ${castleSummary}.`;

  const gamePlan: string[] = [];
  if (top[0]) {
    gamePlan.push(
      `Prepare for ${shortOpeningName(top[0].name)}${top[0].moves ? `: ${top[0].moves}` : ""}.`,
    );
  }
  if (weakest && weakest !== top[0]) {
    gamePlan.push(
      `Steer toward ${shortOpeningName(weakest.name)}, where ${shortName} scores ${Math.round(weakest.winRate * 100)}%.`,
    );
  }
  gamePlan.push(
    `Games average ${style.averageGameLength.toFixed(0)} moves and ${shortName} ${castleSummary}.`,
  );

  return {
    headline: `${shortName}${strengthNote} — ${style.styleLabel}`,
    styleSummary: `Across ${twin.gameCount} ${twin.gameCount === 1 ? "game" : "games"}, ${shortName} scores ${styleScore(style.aggression)} for attacking moves and ${styleScore(style.tradeTendency)} for piece trades, where 50 is average.`,
    keyOpenings,
    weaknessToTarget,
    gamePlan,
  };
}

/**
 * Offline in-game feedback for the move just played against an agent, built from
 * chess.js facts about the played move, the better move and the agent's best
 * reply, plus the engine's measured loss in pawns.
 */
export function buildDeterministicInGameFeedbackFallback(
  input: ExplainInGameFeedbackInput,
): CoachStructuredPayload {
  const opponent = input.twinName;
  const played = safeConsequences(input.fenBefore, input.playedSan);
  const best = safeConsequences(input.fenBefore, input.bestSan);
  const reply =
    played && input.replySan ? safeConsequences(played.fenAfter, input.replySan) : null;
  const pawnLoss = Math.max(0, input.pawnLoss);
  const sameMove = input.playedSan === input.bestSan;
  const reason = inGameKeyReason(input);
  const followUp = input.replySan
    ? `The engine expects ${opponent} to answer ${input.replySan}.`
    : `${opponent} is to move.`;

  if (reason?.kind === "mate_unstoppable" || (sameMove && reason?.kind === "allows_mate")) {
    return {
      headline: reason.headline,
      explanation: reason.statement,
      tacticalPlan: followUp,
    };
  }

  if (!reason) {
    const sentences: string[] = [];
    if (played) {
      sentences.push(describeMoveAction(played, "your", "their"));
      const threat = describeMoveThreat(played, "their", opponent);
      if (threat) sentences.push(threat);
      if (!played.givesMate) {
        sentences.push(...describeMovePurpose(played, "your"));
        const material = describeMaterial(played);
        if (material) sentences.push(material);
      }
    }
    if (!sameMove && best) {
      sentences.push(
        `${input.bestSan} was a little stronger: ${describeMoveAction(best, "your", "their").replace(/^It /, "it ")}`,
      );
    }
    return {
      headline: sameMove
        ? `${input.playedSan} was the best move`
        : `${input.playedSan} is a good move`,
      explanation:
        sentences.slice(0, 3).join(" ") ||
        `${input.playedSan} is ${sameMove ? "the engine's own choice" : "close to the engine's choice"}.`,
      tacticalPlan: followUp,
    };
  }

  // A weaker move: the key reason first, then the better move, then the cost.
  const owner = "your";
  const context =
    reason.kind === "engine_preference" && played
      ? describeReplyDamage(played, reply, opponent, owner)
      : null;
  const sentences: string[] = [];
  if (reason.kind !== "engine_preference") {
    sentences.push(reason.statement);
  } else if (context) {
    sentences.push(context.sentence);
  }
  if (reason.kind !== "misses_mate" && reason.kind !== "misses_piece") {
    if (best) {
      const bestThreat = describeMoveThreat(best, "their", opponent);
      const bestPurpose = describeMovePurpose(best, owner)[0];
      const why = bestThreat ?? bestPurpose ?? null;
      sentences.push(
        `Better was ${input.bestSan}: ${describeMoveAction(best, owner, "their").replace(/^It /, "it ")}${why ? ` ${why}` : ""}`,
      );
    } else {
      sentences.push(`Better was ${input.bestSan}.`);
    }
  }
  // The cost in pawns is on the card already; it is said only when there is room.
  const sentenceCount = sentences.join(" ").split(/(?<=[.!?])\s+/).length;
  if (!reason.involvesMate && pawnLoss >= 0.1 && pawnLoss < 9 && sentenceCount < 3) {
    sentences.push(`The engine rates the difference at about ${formatPawns(pawnLoss)}.`);
  }

  return {
    headline:
      reason.kind === "engine_preference"
        ? (context?.headline ?? reason.headline)
        : reason.headline,
    explanation: sentences.join(" "),
    tacticalPlan: `Take the move back and try ${input.bestSan}.`,
  };
}

/**
 * Positions an answer may describe: before the move, after it, after the reply,
 * after the better move, and along the engine's lines when they are known.
 */
function inGamePositions(input: ExplainInGameFeedbackInput): string[] {
  const played = safeConsequences(input.fenBefore, input.playedSan);
  const best = safeConsequences(input.fenBefore, input.bestSan);
  const reply =
    played && input.replySan ? safeConsequences(played.fenAfter, input.replySan) : null;
  return [
    input.fenBefore,
    played?.fenAfter,
    reply?.fenAfter,
    best?.fenAfter,
    ...positionsAlongLine(input.fenBefore, input.bestLineSan ?? []),
    ...(played ? positionsAlongLine(played.fenAfter, input.replyLineSan ?? []) : []),
  ].filter((fen): fen is string => typeof fen === "string");
}

const MATE_IN_FACT = /\b(?:check)?mat(?:e|es|ed|ing)\b/i;

/** Whether any checked fact behind this answer involves a checkmate. */
function mateIsChecked(
  reason: KeyReason | null,
  scores: ReadonlyArray<EngineScore | undefined>,
  moves: ReadonlyArray<MoveConsequences | null>,
  facts: readonly GroundedFact[],
): boolean {
  return (
    reason?.involvesMate === true ||
    scores.some((score) => score?.type === "mate") ||
    moves.some((move) => move?.givesMate === true) ||
    facts.some((fact) => MATE_IN_FACT.test(fact.statement))
  );
}

/**
 * The Live Coach's answer check. The answer must:
 * - name only checked moves (the move check every answer passes);
 * - give the key reason in the text the player sees (headline or explanation):
 *   the lost piece and its square, the mate, or what the better move wins;
 * - not contradict the checked facts: no piece on a square where no such piece
 *   stands, no mate the engine did not find, no praise for a weaker move.
 */
export function verifyInGameFeedbackAnswer(
  payload: CoachStructuredPayload,
  input: ExplainInGameFeedbackInput,
): GroundedCheckResult {
  const all = [payload.headline, payload.explanation, payload.tacticalPlan].join("\n");
  const moves = verifyCoachOutputGrounding(all, collectAllowedSansForInGameFeedback(input));
  const reason = inGameKeyReason(input);
  const shown = `${payload.headline}\n${payload.explanation}`;
  const missingFacts =
    reason && missingReasonTerms(shown, reason).length > 0 ? [reason.subject] : [];
  const played = safeConsequences(input.fenBefore, input.playedSan);
  const best = safeConsequences(input.fenBefore, input.bestSan);
  const reply =
    played && input.replySan ? safeConsequences(played.fenAfter, input.replySan) : null;
  const contradictions = findContradictions(all, {
    fens: inGamePositions(input),
    player: sideToMoveOf(input.fenBefore),
    mateInFacts: mateIsChecked(
      reason,
      [input.scoreBefore, input.scoreAfter],
      [played, best, reply],
      input.facts,
    ),
    weakMove: isWeakerGrade(input.classification) ? input.playedSan : null,
  });
  const playedMoveProblems = findPlayedMoveProblems(shown, {
    playedSan: input.playedSan,
    opponentSans: [input.replySan, ...(input.replyLineSan ?? [])].filter(
      (san): san is string => typeof san === "string",
    ),
    reason,
  });
  const allContradictions = [
    ...playedMoveProblems,
    ...contradictions,
    ...findKeyReasonContradictions(all, reason),
  ];
  return {
    passed: moves.passed && missingFacts.length === 0 && allContradictions.length === 0,
    flaggedMoves: moves.flaggedMoves,
    missingFacts,
    contradictions: allContradictions,
  };
}

/** Calm, adult wording for a coach answer (model or offline), engine jargon removed. */
export function calmCoachAnswer(
  payload: CoachStructuredPayload,
  maxSentences = 3,
): CoachStructuredPayload {
  const plain = stripEngineJargon(payload);
  return {
    headline: calmCoachText(plain.headline, 2).replace(/\.$/, ""),
    explanation: calmCoachText(plain.explanation, maxSentences),
    tacticalPlan: calmCoachText(plain.tacticalPlan, Math.max(2, maxSentences - 1)),
  };
}

/** Free Board explanations may run longer than the Live Coach's 2 or 3 sentences. */
export const FREE_BOARD_MAX_SENTENCES = 6;

function extractSanTokensFromText(text: string): string[] {
  const sanRegex =
    /(?<![A-Za-z0-9_-])(O-O-O[+#]?|O-O[+#]?|[KQRBN][a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?|[a-h]x[a-h][1-8](?:=[QRBN])?[+#]?|[a-h][18]=[QRBN][+#]?|[a-h][2-7][+#]?)(?![A-Za-z0-9_-])/g;
  const out: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = sanRegex.exec(text)) !== null) {
    out.push(match[1]);
  }
  return out;
}

export function collectAllowedSansForTwin(twin: OpponentTwinProfile): string[] {
  const set = new Set<string>();
  for (const op of twin.topOpenings) {
    for (const tok of extractSanTokensFromText(op.moves)) {
      set.add(tok);
    }
  }
  for (const edges of Object.values(twin.openingBookWhite)) {
    for (const edge of edges) set.add(edge.san);
  }
  for (const edges of Object.values(twin.openingBookBlack)) {
    for (const edge of edges) set.add(edge.san);
  }
  return Array.from(set);
}

export function collectAllowedSansForInGameFeedback(
  input: ExplainInGameFeedbackInput,
): string[] {
  const set = new Set<string>([input.playedSan, input.bestSan]);
  if (input.replySan) set.add(input.replySan);
  addFactTokens(set, input.facts);
  return Array.from(set);
}

export function verifyScoutingReportGrounding(
  payload: ScoutingReportStructuredPayload,
  twin: OpponentTwinProfile,
): GroundedCheckResult {
  const combined = [
    payload.headline,
    payload.styleSummary,
    payload.keyOpenings,
    payload.weaknessToTarget,
    ...payload.gamePlan,
  ].join("\n");

  const sanCheck = verifyCoachOutputGrounding(
    combined,
    collectAllowedSansForTwin(twin),
  );
  const flagged = new Set<string>(sanCheck.flaggedMoves);

  // Check for fabricated ratings: more than 50 off the measured rating, or any rating at all
  // when the twin only has a strength setting.
  const measured = measuredRating(twin);
  const eloRe = /\b(\d{3,4})\s*Elo\b/gi;
  let m: RegExpExecArray | null;
  while ((m = eloRe.exec(combined)) !== null) {
    const claimed = Number.parseInt(m[1], 10);
    if (measured === null || Math.abs(claimed - measured) > 50) {
      flagged.add(`Elo:${claimed}`);
    }
  }

  // Check for fabricated game counts. A built-in agent has no game history, so any count is invented.
  const allowedCounts = new Set<number>();
  if (!isBuiltInAgent(twin)) {
    allowedCounts.add(0).add(1).add(twin.gameCount);
    for (const op of twin.topOpenings) allowedCounts.add(op.games);
    for (const edges of Object.values(twin.openingBookWhite)) {
      for (const e of edges) allowedCounts.add(e.count);
    }
    for (const edges of Object.values(twin.openingBookBlack)) {
      for (const e of edges) allowedCounts.add(e.count);
    }
  }
  const gamesRe = /\b(\d+)\s+games?\b/gi;
  while ((m = gamesRe.exec(combined)) !== null) {
    const claimed = Number.parseInt(m[1], 10);
    if (!allowedCounts.has(claimed)) {
      flagged.add(`games:${claimed}`);
    }
  }

  const figureFacts = scoutingFigureFacts(twin);
  const contradictions = [
    ...findEngineUnits(combined).map((unit) => `engine units (${unit})`),
    ...findScoutingFigureProblems(combined, figureFacts).map(
      (problem) => `${problem.claim} (${problem.why})`,
    ),
    ...findScoutingOpeningProblems(combined, figureFacts).map(
      (problem) => `${problem.claim} (${problem.why})`,
    ),
  ];

  return {
    passed: flagged.size === 0 && contradictions.length === 0,
    flaggedMoves: Array.from(flagged),
    contradictions,
    checkedFigures: true,
  };
}

/**
 * The scouting figures a report may state: the three style scores (out of
 * 100) and the real percentages of games (castling rates, opening scores).
 */
export function scoutingFigureFacts(twin: OpponentTwinProfile): ScoutingFigureFacts {
  const facts = scoutingPromptFacts(twin);
  if (facts.kind === "agent") {
    return {
      styleScores: [],
      percentages: [],
      openings: facts.openings.map((opening) => ({
        aliases: openingAliases(opening.name),
        scorePct: 0,
        side: opening.side,
      })),
    };
  }
  const percentages = new Set<number>([facts.kingsidePct, facts.queensidePct, facts.uncastledPct]);
  for (const opening of twin.topOpenings) percentages.add(Math.round(opening.winRate * 100));
  return {
    styleScores: [facts.aggressionScore, facts.tradesScore, facts.sharpnessScore],
    percentages: [...percentages],
    averageMoves: Number(facts.averageMoves),
    castling: {
      kingside: facts.kingsidePct,
      queenside: facts.queensidePct,
      uncastled: facts.uncastledPct,
    },
    openings: twin.topOpenings.map((opening) => ({
      aliases: openingAliases(opening.name),
      scorePct: Math.round(opening.winRate * 100),
      side: opening.color === "w" ? "White" : "Black",
    })),
  };
}

/** Generic words an answer may drop from an opening's name ("the Sicilian", "the Ruy Lopez"). */
const OPENING_GENERIC_WORDS = /\s+(?:defen[cs]e|opening|game|gambit|attack|variation|system)$/i;

/** The names an answer may use for an opening: with and without its ECO code, its variation and its generic last word. */
function openingAliases(fullName: string): string[] {
  const plain = stripEcoCode(fullName);
  const aliases = new Set<string>();
  const add = (name: string) => {
    const trimmed = name.trim().toLowerCase();
    if (trimmed.length >= 4) aliases.add(trimmed);
  };
  for (const name of [fullName, plain]) add(name);
  for (const part of plain.split(":")) {
    add(part);
    add(part.replace(OPENING_GENERIC_WORDS, ""));
  }
  return [...aliases];
}

/** A scouting report with style scores on their own scale ("83 out of 100", not "83 percent"). */
export function plainScoutingAnswer(
  payload: ScoutingReportStructuredPayload,
  twin: OpponentTwinProfile,
): ScoutingReportStructuredPayload {
  const facts = scoutingFigureFacts(twin);
  const plain = (text: string) => plainScoutingText(text, facts);
  return {
    headline: plain(payload.headline),
    styleSummary: plain(payload.styleSummary),
    keyOpenings: plain(payload.keyOpenings),
    weaknessToTarget: plain(payload.weaknessToTarget),
    gamePlan: payload.gamePlan.map(plain),
  };
}

export type CoachFallbackBuilder = () => CoachResponse;
export type DeepReviewFallbackBuilder = () => DeepGameReviewReport;

const PARTIAL_FIELD_RE =
  /"(headline|explanation|tacticalPlan)"\s*:\s*"((?:[^"\\]|\\.)*)/g;

function unescapePartialJsonString(raw: string): string {
  const safe = raw.replace(/\\$/, "");
  try {
    return JSON.parse(`"${safe}"`) as string;
  } catch {
    return safe.replace(/\\n/g, " ").replace(/\\"/g, '"');
  }
}

/**
 * Reads whatever readable text a partially streamed coach answer already holds.
 * Works on partial JSON (`{"headline":"Nf3 dev`) and on plain prose.
 */
export function readablePartialCoachPayload(rawText: string): CoachStructuredPayload {
  const payload: CoachStructuredPayload = { headline: "", explanation: "", tacticalPlan: "" };
  let sawField = false;
  for (const match of rawText.matchAll(PARTIAL_FIELD_RE)) {
    sawField = true;
    const key = match[1] as keyof CoachStructuredPayload;
    payload[key] = unescapePartialJsonString(match[2]);
  }
  if (!sawField) {
    const trimmed = rawText.trim();
    if (trimmed && !trimmed.startsWith("{") && !trimmed.startsWith("`")) {
      payload.explanation = trimmed;
    }
  }
  return payload;
}

/**
 * Builds the text that may be shown while an answer is still streaming: the
 * readable part, with the last (possibly unfinished) word held back, and only
 * if every move it names passes the same move check as the final answer.
 * Returns null when the preview must not be shown.
 */
export function buildVerifiedStreamPreview(
  rawText: string,
  allowedSans: string[],
  postProcess?: (payload: CoachStructuredPayload) => CoachStructuredPayload,
  claimContext?: ClaimCheckContext,
): string | null {
  const partial = readablePartialCoachPayload(rawText);
  const processed = postProcess ? postProcess(partial) : partial;
  const joined = [processed.headline, processed.explanation, processed.tacticalPlan]
    .map((part) => part.trim())
    .filter(Boolean)
    .join("\n");
  const settled = joined.replace(/\S+$/, "").trimEnd();
  if (!settled) return "";
  if (!verifyCoachOutputGrounding(settled, allowedSans).passed) return null;
  // A preview must not say what the final check would reject (a piece where none
  // stands, an invented mate); the key reason may still be on its way.
  if (claimContext && findContradictions(settled, claimContext).length > 0) return null;
  return settled;
}
