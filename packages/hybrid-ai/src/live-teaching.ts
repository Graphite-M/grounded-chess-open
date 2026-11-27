import { Schema } from "firebase/ai";
import { inGameKeyReason } from "./grounding.js";
import { colorName, mentionsTerm, sideToMoveOf, type KeyReason } from "./key-reason.js";
import type { ExplainInGameFeedbackInput, GroundedCheckResult } from "./types.js";

export const LIVE_TEACHING_SYSTEM_INSTRUCTION =
  "You are a chess teaching coach. Choose one supplied teaching focus and one supplied approach for the player's current move. Do not write an explanation. Return only the two selected values as JSON.";

export const LIVE_TEACHING_SCHEMA = Schema.object({
  properties: {
    focus: Schema.string({ description: "One available teaching focus." }),
    approach: Schema.string({ description: "One available teaching approach." }),
  },
});

export const LIVE_TEACHING_JSON_SCHEMA = {
  type: "object",
  properties: {
    focus: { type: "string" },
    approach: { type: "string" },
  },
  required: ["focus", "approach"],
  additionalProperties: false,
} as const;

export const LIVE_TEACHING_DEVICE_INSTRUCTION =
  "Choose one supplied teaching focus and one approach. Return only their exact values as JSON. Do not write coaching text.";

export const LIVE_TEACHING_DEVICE_JSON_SCHEMA = LIVE_TEACHING_JSON_SCHEMA;

export type LiveTeachingFocus = "key_reason" | "opponent_reply" | "engine_choice";
export type LiveTeachingApproach = "reflect" | "trace" | "compare" | "replay";

export interface LiveTeachingSelection {
  focus: LiveTeachingFocus;
  approach: LiveTeachingApproach;
}

export interface LiveTeachingDecisionEvidence {
  selected: LiveTeachingSelection;
  deterministicDefault: LiveTeachingSelection;
  focusChanged: boolean;
  approachChanged: boolean;
}

export interface ParsedLiveTeachingSelection {
  payload: LiveTeachingSelection;
  missingFields: string[];
}

export interface LiveTeachingOptions {
  player: "White" | "Black";
  played: string;
  grade: string;
  engineChoice: string;
  opponentReply: string | null;
  keyReason: string | null;
  focuses: LiveTeachingFocus[];
  approaches: LiveTeachingApproach[];
}

const FOCUS_LABELS: Record<LiveTeachingFocus, string> = {
  key_reason: "the checked consequence of the move",
  opponent_reply: "the reply supplied in the engine line",
  engine_choice: "the engine's preferred move",
};

const APPROACH_LABELS: Record<LiveTeachingApproach, string> = {
  reflect: "ask the player to explain the checked reason in their own words",
  trace: "ask the player to follow the engine reply and test its consequence",
  compare: "ask the player to compare the played move and the engine choice",
  replay: "invite the player to try the engine choice and explain what changes",
};

const GRADE_LABELS: Record<ExplainInGameFeedbackInput["classification"], string> = {
  best: "best move",
  good: "good move",
  inaccuracy: "minor slip",
  mistake: "mistake",
  blunder: "big mistake",
};

function unique<T>(items: T[]): T[] {
  return Array.from(new Set(items));
}

export function liveTeachingOptions(input: ExplainInGameFeedbackInput): LiveTeachingOptions {
  const reason = inGameKeyReason(input);
  const conflictingChoice = reason?.kind === "allows_mate" && input.bestSan === input.playedSan;
  const focuses: LiveTeachingFocus[] = conflictingChoice ? [] : ["engine_choice"];
  if (reason) focuses.push("key_reason");
  if (input.replySan) focuses.push("opponent_reply");

  return {
    player: colorName(sideToMoveOf(input.fenBefore)),
    played: input.playedSan,
    grade: conflictingChoice ? "allows checkmate" : GRADE_LABELS[input.classification],
    engineChoice: input.bestSan,
    opponentReply: input.replySan ?? null,
    keyReason: reason?.statement ?? null,
    focuses: unique(focuses),
    approaches: [
      "reflect",
      ...(input.replySan ? (["trace"] as const) : []),
      ...(input.bestSan === input.playedSan ? [] : (["compare"] as const)),
      "replay",
    ],
  };
}

export function buildLiveTeachingPrompt(input: ExplainInGameFeedbackInput): string {
  const options = liveTeachingOptions(input);
  const facts = [
    `Player: ${options.player}.`,
    `Move played: ${options.played} (${options.grade}).`,
    ...(options.focuses.includes("engine_choice") ? [`Engine choice: ${options.engineChoice}.`] : []),
    ...(options.keyReason ? [`Checked key reason: ${options.keyReason}`] : []),
    ...(options.opponentReply
      ? [`Engine line's reply to the move played: ${options.opponentReply}.`]
      : []),
  ];
  return [
    "Choose the most useful teaching focus for this move, then choose an approach.",
    ...facts,
    `Available focuses: ${options.focuses.map((focus) => `${focus} (${FOCUS_LABELS[focus]})`).join("; ")}.`,
    `Available approaches: ${options.approaches.map((approach) => `${approach} (${APPROACH_LABELS[approach]})`).join("; ")}.`,
    "Choose exactly one available focus and one available approach. Return JSON with keys focus and approach. Do not add explanations or other fields.",
  ].join("\n");
}

export function liveTeachingCacheFacts(input: ExplainInGameFeedbackInput): {
  input: LiveTeachingOptions;
  prompt: string;
} {
  return { input: liveTeachingOptions(input), prompt: buildLiveTeachingPrompt(input) };
}

function readObject(rawText: string): Record<string, unknown> | null {
  const text = rawText.trim();
  const fenced = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const candidate = fenced ? fenced[1].trim() : text;
  if (!candidate.startsWith("{") || !candidate.endsWith("}")) return null;
  try {
    const parsed: unknown = JSON.parse(candidate);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const object = parsed as Record<string, unknown>;
    const fields = Object.keys(object).sort();
    return fields.length === 2 && fields[0] === "approach" && fields[1] === "focus"
      ? object
      : null;
  } catch {
    return null;
  }
}

export function parseLiveTeachingSelection(
  rawText: string,
  fallback: LiveTeachingSelection,
): ParsedLiveTeachingSelection {
  const parsed = readObject(rawText);
  const focus = typeof parsed?.focus === "string" ? parsed.focus : "";
  const approach = typeof parsed?.approach === "string" ? parsed.approach : "";
  const missingFields: string[] = [];
  if (!parsed) missingFields.push("focus and approach in the required JSON format");
  else {
    if (!focus) missingFields.push("focus");
    if (!approach) missingFields.push("approach");
  }
  return {
    payload: {
      focus: focus as LiveTeachingFocus,
      approach: approach as LiveTeachingApproach,
    },
    missingFields: missingFields.length > 0 ? missingFields : [],
  };
}

export function defaultLiveTeachingSelection(
  input: ExplainInGameFeedbackInput,
): LiveTeachingSelection {
  return {
    focus: inGameKeyReason(input) ? "key_reason" : "engine_choice",
    approach: "replay",
  };
}

export function verifyLiveTeachingSelection(
  selection: LiveTeachingSelection,
  input: ExplainInGameFeedbackInput,
): GroundedCheckResult {
  const options = liveTeachingOptions(input);
  const allowed = options.focuses.includes(selection.focus) && options.approaches.includes(selection.approach);
  return {
    passed: allowed,
    flaggedMoves: [],
    missingFacts: [],
    contradictions: allowed ? [] : ["selected a teaching option not available for this position"],
    checkedFromFactSelection: true,
  };
}

export function liveTeachingDecisionEvidence(
  selection: LiveTeachingSelection,
  input: ExplainInGameFeedbackInput,
): LiveTeachingDecisionEvidence {
  const deterministicDefault = defaultLiveTeachingSelection(input);
  return {
    selected: selection,
    deterministicDefault,
    focusChanged: selection.focus !== deterministicDefault.focus,
    approachChanged: selection.approach !== deterministicDefault.approach,
  };
}

export function renderLiveTeachingSelection(
  selection: LiveTeachingSelection,
  input: ExplainInGameFeedbackInput,
): { headline: string; explanation: string; tacticalPlan: string } {
  const options = liveTeachingOptions(input);
  const reason = inGameKeyReason(input);
  let headline: string;
  let focusFact: string;

  switch (selection.focus) {
    case "key_reason":
      headline = "Understand the key reason";
      focusFact = options.keyReason ?? `${options.played} was a ${options.grade}.`;
      break;
    case "opponent_reply":
      headline = "Read the opponent's reply";
      focusFact = reason && options.opponentReply && mentionsTerm(reason.statement, options.opponentReply.replace(/[+#?!]+$/, ""))
        ? reason.statement
        : options.opponentReply
        ? `After ${options.played}, the line continues with ${options.opponentReply}.`
        : `The engine graded ${options.played} as a ${options.grade}.`;
      break;
    case "engine_choice":
      headline = "Compare the engine's choice";
      focusFact = options.engineChoice === options.played
        ? `${options.played} matches the engine's preferred move.`
        : `The engine prefers ${options.engineChoice} to ${options.played}.`;
      break;
  }

  let practice: string;
  switch (selection.approach) {
    case "reflect":
      practice = options.keyReason
        ? `What changed on the board after ${options.played}?`
        : `In your own words, explain why you chose ${options.played}.`;
      break;
    case "trace":
      practice = tracePrompt(options.opponentReply ?? "", options.engineChoice, reason);
      break;
    case "compare":
      practice = `Compare ${options.played} with ${options.engineChoice} from the same position. What changes?`;
      break;
    case "replay":
      practice = options.engineChoice === options.played
        ? replayPrompt(options.played, options.opponentReply ?? "", reason)
        : options.keyReason
          ? `Take back ${options.played} and try ${options.engineChoice}, then compare the result on the board.`
          : `Take back ${options.played} and try ${options.engineChoice}, then compare the two choices.`;
      break;
  }

  const checkedReason = options.keyReason;
  const explanation = [
    checkedReason,
    ...(focusFact === checkedReason ? [] : [focusFact]),
    practice,
  ]
    .filter((sentence): sentence is string => Boolean(sentence))
    .join(" ");
  return { headline, explanation, tacticalPlan: practice };
}

function tracePrompt(reply: string, engineChoice: string, reason: KeyReason | null): string {
  if (!reply) return "Follow the checked line and say what changes.";
  switch (reason?.kind) {
    case "loses_piece":
    case "loses_pawn":
    case "leaves_piece_hanging":
      return `Trace ${reply} and count what each side keeps.`;
    case "allows_double_attack":
      return `Trace ${reply} and name both pieces it attacks.`;
    case "allows_mate":
      return `Trace ${reply} and identify which king is mated.`;
    case "allows_forced_mate":
      return `Trace ${reply} and identify which king faces a forced mate.`;
    case "mate_unstoppable":
      return reason.decisiveMove
        ? `Trace ${reply} and identify which king is mated.`
        : `Trace ${reply} and check which king still faces a forced mate.`;
    case "misses_piece":
      return `Replay ${engineChoice} and identify what it wins.`;
    case "misses_double_attack":
      return `Trace ${engineChoice} and name the two pieces it attacks.`;
    case "misses_mate":
      return `Trace ${engineChoice} and identify which king would be mated.`;
    default:
      return `Trace ${reply} and say what changes in the position.`;
  }
}

function replayPrompt(played: string, reply: string, reason: KeyReason | null): string {
  if (reason?.kind === "mate_unstoppable") {
    return reply
      ? `Replay ${played} and follow ${reply} to see why mate cannot be stopped.`
      : `Replay ${played} and follow the checked line to see why mate cannot be stopped.`;
  }
  if (!reply) {
    return reason
      ? `Replay ${played} and explain what changed on the board.`
      : `Replay ${played} and explain why you chose it.`;
  }
  return `Replay ${played} and follow ${reply}. What changes on the board?`;
}
