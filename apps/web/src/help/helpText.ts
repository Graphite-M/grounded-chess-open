import {
  isBuiltInAgent,
  strengthLevelName,
  type EngineScore,
  type MoveClassification,
  type OpponentTwinProfile,
  type TwinMoveDecision,
} from "@grounded-chess/chess-core";
import {
  formatSavedAnswerDate,
  type AnswerCheckLabel,
  type AnswerSourceView,
  type GroundedCheckResult,
} from "@grounded-chess/hybrid-ai";

/*
 * One plain sentence for each term an amateur may not know, built from the
 * values on screen. Shown on demand by <HelpTip>; never as a subtitle.
 */

const GRADE_HELP: Record<MoveClassification, string> = {
  best: "Best: the engine's own first choice in this position.",
  good: "Good: within half a pawn of the engine's best move.",
  inaccuracy: "Minor slip: gives away between half a pawn and one pawn of advantage.",
  mistake: "Mistake: gives away between one and two pawns of advantage.",
  blunder: "Big mistake: gives away two pawns of advantage or more, or allows mate.",
};

export function gradeHelp(classification: MoveClassification, mateUnstoppable = false): string {
  return mateUnstoppable
    ? "Mate can't be stopped: every legal move here loses to a forced mate, so this move is not to blame."
    : GRADE_HELP[classification];
}

function pawnsInWords(pawns: number): string {
  // Rounded as the figure on screen is (toFixed), so "+0.8" never reads "about 0.9 pawns".
  const rounded = Number(pawns.toFixed(1));
  if (rounded === 1) return "one pawn";
  if (rounded === 0.5) return "half a pawn";
  return `${rounded.toFixed(1)} pawns`;
}

/** What the figure next to a graded move means, with the real move names. */
export function costHelp(cost: string, playedSan: string, bestSan: string, cpLoss: number): string {
  if (cost === "Allows mate") {
    return `Allows mate: after ${playedSan} the opponent can force checkmate; ${bestSan} avoided it.`;
  }
  if (cost === "Misses mate") {
    return `Misses mate: ${bestSan} led to a forced checkmate, and ${playedSan} lets it go.`;
  }
  if (cost === "Mate") {
    return `Mate: the difference between ${playedSan} and ${bestSan} is a checkmate, not a pawn count.`;
  }
  return `${cost} means ${playedSan} gave away about ${pawnsInWords(cpLoss / 100)} of advantage compared with ${bestSan}, counting position as well as material.`;
}

/** An engine score shown as "+0.8", "−1.5" or "Mate in 3". */
export function scoreHelp(score: EngineScore): string {
  if (score.type === "mate") {
    const moves = Math.abs(score.value);
    if (moves === 0) return "Checkmate: the game is over.";
    const side = score.value > 0 ? "White" : "Black";
    return `Mate in ${moves} means ${side} can force checkmate in ${moves} ${moves === 1 ? "move" : "moves"}, whatever the other side plays.`;
  }
  const pawns = score.value / 100;
  if (Math.abs(pawns) < 0.05) return "0.0 means the position is about equal.";
  const side = pawns > 0 ? "White" : "Black";
  const shown = `${pawns > 0 ? "+" : "−"}${Math.abs(pawns).toFixed(1)}`;
  return `${shown} means ${side} is ahead by about ${pawnsInWords(Math.abs(pawns))}, counting both material and position.`;
}

export function depthHelp(depth: number): string {
  return `Depth ${depth} is how far ahead the engine looked: about ${depth} moves by both sides together; deeper means more reliable.`;
}

export function openingBookHelp(san: string, count: number, total: number): string {
  return `The real player chose ${san} in ${count} of the ${total} imported ${total === 1 ? "game" : "games"} that reached this position, so the twin plays it too.`;
}

/** What a built-in R9 level means; it is a product setting, not a player rating. */
export function r9LevelHelp(levelName: string): string {
  return `${levelName} is the selected R9 level for this built-in practice agent; it is an app setting, not a player rating or measured playing strength.`;
}

/** A built-in agent's book move: a set main line, with no real player's games behind it. */
export function agentBookHelp(san: string): string {
  return `${san} is from this agent's set openings, a few main lines written for it; no real player's games stand behind them.`;
}

/** What a built-in agent is: an R9 practice setting, not a real player or measured rating. */
export function agentLevelHelp(twin: OpponentTwinProfile): string {
  return r9LevelHelp(strengthLevelName(twin.style.targetElo));
}

/** The agent's last move: from a set opening, R9 search, or a supported personal endgame table. */
export function decisionHelp(
  decision: TwinMoveDecision,
  twin: OpponentTwinProfile,
  san: string,
): string {
  if (decision.source === "opening_book") {
    if (isBuiltInAgent(twin)) return agentBookHelp(san);
    const count = decision.bookCount ?? 1;
    return openingBookHelp(san, count, decision.bookTotal ?? count);
  }
  if (decision.styleExamples && decision.policyCandidates) return `The player’s fitted move model preferred ${san} among ${decision.policyCandidates} moves checked by R9. It learned move preferences from ${decision.styleExamples} decisions in the selected games.`;
  if (decision.policyCandidates) return `The player’s fitted move model preferred ${san} among ${decision.policyCandidates} moves checked by R9.`;
  if (decision.r9Proof && decision.r9Profile === "Personal") {
    return `R9 selected ${san} from the imported Twin's supported endgame table.`;
  }
  return `R9 selected ${san} after searching this position locally.`;
}

const STYLE_HELP: Record<string, string> = {
  "Sharp Attacker":
    "Sharp Attacker: checks, captures and pawn pushes into the other half of the board come well above average in this player's games.",
  "Tactical Gambiteer":
    "Tactical Gambiteer: this player's games turn sharp early, with checks, captures and gambit pawn moves in the first ten moves.",
  "Solid Positional":
    "Solid Positional: fewer checks, captures and early complications than an average player.",
  "Endgame Grinder":
    "Endgame Grinder: long games, often with piece trades, rather than early attacks.",
  "Balanced Club":
    "Balanced Club: close to average on attacking, piece trades and sharpness.",
};

/**
 * The style label on a twin's card, measured from the player's games. It
 * describes the player; moves outside the opening book do not follow it.
 */
export function styleHelp(twin: OpponentTwinProfile): string {
  const base =
    STYLE_HELP[twin.style.styleLabel] ??
    `${twin.style.styleLabel}: the style measured from this player's games.`;
  if (twin.movePolicy) {
    const ending = twin.r9Style?.moves ? " Its endgame profile can choose between equally fast mates." : "";
    return `${base} A separate profile learned from the games ranks R9’s middlegame candidates.${ending}`;
  }
  const usage = twin.r9Style && twin.r9Style.moves > 0
    ? "R9 uses this imported endgame style only in supported exact-table positions; its local search handles other positions."
    : "This describes the imported games; R9 uses local search outside the opening book.";
  return `${base.replace(/\.$/, "")}. ${usage}`;
}

/** The help for the trait pill next to an opponent's name (see `twinTraitLabel`). */
export function twinTraitHelp(twin: OpponentTwinProfile): string {
  return isBuiltInAgent(twin) ? agentLevelHelp(twin) : styleHelp(twin);
}

const STYLE_BAR_HELP: Record<string, string> = {
  Aggression:
    "how often this player checks, captures or pushes pawns into the other half of the board",
  Trades: "how often this player exchanges pieces (not pawns) in the first 20 moves",
  Sharpness: "how often this player's games turn tactical early and end decisively",
};

export function styleBarHelp(label: string, value: number): string {
  const what = STYLE_BAR_HELP[label] ?? "this measure";
  return `${label} ${value} of 100: ${what}; 50 is about average.`;
}

export function reviewAccuracyHelp(side: "White" | "Black", value: number): string {
  return `${value.toFixed(1)}% for ${side}: how close ${side}'s moves were to the engine's choices, where 100% means every move matched the engine.`;
}

export function trainingAccuracyHelp(accuracy: number, solved: number): string {
  return `${accuracy}% of your drill attempts were solved; ${solved} ${solved === 1 ? "drill" : "drills"} solved so far.`;
}

export const trainingFirstTryHelp =
  "First try counts unique positions on this device since tracking started. Only a first legal move made before opening a hint counts as unhinted; retries do not replace it. Older positions stay unknown.";

export const MOVES_CHECKED_HELP =
  "Moves checked: every move this answer names was checked against the engine's analysis and the board before it was shown.";

export const MOVES_AND_FIGURES_CHECKED_HELP =
  "Moves and figures checked: every move, count, accuracy, pawn figure and percentage this answer names was checked against the review or the imported games before it was shown. The advice in between is the model's own wording.";

export const ENGINE_FACTS_HELP =
  "Engine facts: the model chose a teaching focus and approach. The displayed lesson was assembled from the checked position, engine move and reply.";

export const REJECTED_HELP =
  "AI reply rejected: the model's answer named something the engine did not check, got a figure wrong or left out the key reason, so it was not shown.";

/** The help tip for an answer check label. */
export function checkLabelHelp(label: AnswerCheckLabel): string {
  switch (label) {
    case "AI reply rejected":
      return REJECTED_HELP;
    case "Moves and figures checked":
      return MOVES_AND_FIGURES_CHECKED_HELP;
    case "Engine facts":
      return ENGINE_FACTS_HELP;
    case "Moves checked":
    default:
      return MOVES_CHECKED_HELP;
  }
}

/** What a source label means, with the real model and date. */
export function sourceHelp(
  answer: AnswerSourceView & { groundedCheck?: Pick<GroundedCheckResult, "checkedFromFactSelection"> },
  now: number = Date.now(),
): string {
  if (answer.inferenceSource === "deterministic_fallback") {
    return "Offline coach (no AI): written by the app's own rules from the engine's checked facts; no AI model was used.";
  }
  const model =
    answer.inferenceSource === "on_device" ? "Gemini Nano on this device" : (answer.modelId ?? "a cloud Gemini model");
  if (answer.groundedCheck?.checkedFromFactSelection) {
    if (answer.savedAnswer) {
      const date = formatSavedAnswerDate(answer.savedAnswer.savedAt, now);
      return `This lesson uses the focus that ${model} selected for this position on ${date}.`;
    }
    return `${model} selected what to teach from the facts checked for this move.`;
  }
  if (answer.savedAnswer) {
    const date = formatSavedAnswerDate(answer.savedAnswer.savedAt, now);
    return `Saved answer: ${model} wrote and passed the check for this same request on ${date}; it is shown because no model answered now.`;
  }
  return answer.inferenceSource === "on_device"
    ? "On device: written by Gemini Nano on this computer, so the question never left it."
    : `Cloud: written by ${model} in Google's cloud through Firebase AI Logic.`;
}

export const REVIEW_GLYPH_HELP: Partial<Record<MoveClassification, string>> = {
  inaccuracy: "?! marks a minor slip: half a pawn to one pawn of advantage given away.",
  mistake: "? marks a mistake: one to two pawns of advantage given away.",
  blunder: "?? marks a big mistake: two pawns or more given away, or a mate allowed.",
};
