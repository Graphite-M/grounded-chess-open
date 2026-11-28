import { Schema } from "firebase/ai";
import { beginnerMoveReason } from "./beginner-move-reason.js";
import { inGameKeyReason } from "./grounding.js";
import { colorName, mentionsTerm, sideToMoveOf, type KeyReason } from "./key-reason.js";
import type { ExplainInGameFeedbackInput, GroundedCheckResult } from "./types.js";

export const LIVE_TEACHING_SYSTEM_INSTRUCTION =
  "You are a chess teaching coach. Choose the most useful supplied teaching focus and approach for a beginner, using the position-specific verified reason and checked engine line. The app will show the verified reason before any practice prompt. Never infer a reason from the evaluation alone. Do not write an explanation. Return only the two selected values as JSON.";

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
  "Choose the most useful supplied teaching focus and one approach for a beginner, using the position-specific verified reason. The app shows that reason before any practice prompt. Return only their exact values as JSON. Do not write coaching text.";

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
  /** Position-specific explanation derived from the checked board and moves. */
  beginnerReason: string | null;
  focuses: LiveTeachingFocus[];
  approaches: LiveTeachingApproach[];
}

interface LiveTeachingFacts {
  reason: KeyReason | null;
  beginnerReason: string | null;
}

// A single request builds prompt, cache facts, fallback and render from the
// same immutable input. Reuse board analysis across those paths.
const liveTeachingFactsByInput = new WeakMap<ExplainInGameFeedbackInput, LiveTeachingFacts>();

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

function liveTeachingFacts(input: ExplainInGameFeedbackInput): LiveTeachingFacts {
  const cached = liveTeachingFactsByInput.get(input);
  if (cached) return cached;

  const reason = inGameKeyReason(input);
  const boardReason = beginnerMoveReason(input, reason);
  const facts = {
    reason,
    beginnerReason: boardReason === reason?.statement ? null : boardReason,
  };
  liveTeachingFactsByInput.set(input, facts);
  return facts;
}

export function liveTeachingOptions(input: ExplainInGameFeedbackInput): LiveTeachingOptions {
  const { reason, beginnerReason } = liveTeachingFacts(input);
  const conflictingChoice = reason?.kind === "allows_mate" && input.bestSan === input.playedSan;
  const focuses: LiveTeachingFocus[] = conflictingChoice ? [] : ["engine_choice"];
  if (reason || beginnerReason) focuses.push("key_reason");
  if (input.replySan) focuses.push("opponent_reply");

  return {
    player: colorName(sideToMoveOf(input.fenBefore)),
    played: input.playedSan,
    grade: conflictingChoice ? "allows checkmate" : GRADE_LABELS[input.classification],
    engineChoice: input.bestSan,
    opponentReply: input.replySan ?? null,
    keyReason: reason?.statement ?? null,
    beginnerReason,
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
    ...(options.beginnerReason ? [`Verified beginner explanation: ${options.beginnerReason}`] : []),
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
  const options = liveTeachingOptions(input);
  return {
    focus: options.keyReason || options.beginnerReason ? "key_reason" : "engine_choice",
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
  const { reason } = liveTeachingFacts(input);
  const checkedReason = reason?.kind === "engine_preference"
    ? options.beginnerReason ?? options.keyReason
    : options.keyReason ?? options.beginnerReason;
  let headline: string;
  let focusFact: string;

  switch (selection.focus) {
    case "key_reason":
      headline = "Understand the key reason";
      focusFact = checkedReason ?? `${options.played} was a ${options.grade}.`;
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
        ? options.keyReason ?? options.beginnerReason ?? `${options.played} matches the engine's preferred move.`
        : reason?.kind === "engine_preference"
          ? checkedReason ?? `The engine prefers ${options.engineChoice} to ${options.played}.`
          : `The engine prefers ${options.engineChoice} to ${options.played}.`;
      break;
  }

  let practice: string | null;
  switch (selection.approach) {
    case "reflect":
      practice = reflectionPrompt(options, reason, checkedReason);
      break;
    case "trace":
      practice = tracePrompt(options, reason);
      break;
    case "compare":
      practice = comparePrompt(options);
      break;
    case "replay":
      practice = options.engineChoice === options.played
        ? replayPrompt(options.played, options.opponentReply ?? "", reason)
        : `Take back ${options.played} and try ${options.engineChoice}, then check the board change described above.`;
      break;
  }

  // Lead with what the board proves for this move. Gemini chooses how to
  // teach it, while all displayed chess claims stay tied to verified facts.
  const explanation = [checkedReason, ...(focusFact === checkedReason ? [] : [focusFact]), practice]
    .filter((sentence, index, sentences) => Boolean(sentence) && sentences.indexOf(sentence) === index)
    .join(" ");
  return { headline, explanation, tacticalPlan: practice ?? "" };
}

function tracePrompt(options: LiveTeachingOptions, reason: KeyReason | null): string | null {
  const reply = options.opponentReply;
  if (!reply) return null;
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
      return `Replay ${options.engineChoice} and identify what it wins.`;
    case "misses_double_attack":
      return `Trace ${options.engineChoice} and name the two pieces it attacks.`;
    case "misses_mate":
      return `Trace ${options.engineChoice} and identify which king would be mated.`;
    default:
      return `Follow ${reply} after ${options.played}, then compare the position with the explanation above.`;
  }
}

function reflectionPrompt(
  options: LiveTeachingOptions,
  reason: KeyReason | null,
  checkedReason: string | null,
): string | null {
  if (reason?.involvesMate) {
    return "Which king is threatened in the checked line?";
  }
  if (reason?.lost) {
    return `Is your ${reason.lost.name} on ${reason.lost.square} protected?`;
  }
  if (reason?.kind === "allows_double_attack" || reason?.kind === "misses_double_attack") {
    return "Which two pieces are attacked by the fork?";
  }
  const evidence = (checkedReason ?? "").toLowerCase();
  if (evidence.includes("checkmate") || evidence.includes("mates")) {
    return "Which king is checkmated in the checked line?";
  }
  if (evidence.includes("promotes your pawn")) {
    return "What piece does the pawn become?";
  }
  if (evidence.includes("brings the rook") || evidence.includes("castle")) {
    return "Which two pieces change squares when you castle?";
  }
  if (evidence.includes("out of attack") || evidence.includes("safe from the attack") || evidence.includes("out of danger")) {
    return "Which attacked piece is safer after the move?";
  }
  if (evidence.includes("checks the king")) {
    return "How must the opponent answer the check?";
  }
  if (evidence.includes("takes your opponent")) {
    return "What did the capture win?";
  }
  const preferredMove = options.beginnerReason?.startsWith(
    `The engine prefers ${options.engineChoice} to ${options.played}.`,
  ) ? options.engineChoice : options.played;
  if (evidence.includes("attacks")) {
    return `What does ${preferredMove} attack?`;
  }
  if (evidence.includes("develops")) {
    return `What does ${preferredMove} develop and which squares does it attack?`;
  }
  if (options.opponentReply && reason) {
    return `After ${options.played}, what changes when the opponent replies ${options.opponentReply}?`;
  }
  return null;
}

function comparePrompt(options: LiveTeachingOptions): string {
  const evidence = (options.beginnerReason ?? options.keyReason ?? "").toLowerCase();
  if (evidence.includes("develops")) {
    return `Compare ${options.played} with ${options.engineChoice}: which move develops a piece?`;
  }
  if (evidence.includes("promotes your pawn")) {
    return `Compare ${options.played} with ${options.engineChoice}: which move promotes the pawn?`;
  }
  if (evidence.includes("brings the rook") || evidence.includes("castle")) {
    return `Compare ${options.played} with ${options.engineChoice}: which move castles?`;
  }
  if (evidence.includes("attacks")) {
    return `Compare ${options.played} with ${options.engineChoice}: which move creates the checked attack?`;
  }
  return `Compare ${options.played} with ${options.engineChoice} from the same position.`;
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
      : `Replay ${played} and compare the position before and after.`;
  }
  return `Replay ${played} and follow ${reply}. What changes on the board?`;
}
