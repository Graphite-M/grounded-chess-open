import type { GameReviewReport, MoveClassification } from "./types.js";

/**
 * Figure checks for the long cloud answers (the study plan and the scouting
 * report). The move check proves every move an answer names is real; these
 * checks do the same for its numbers and units: a count must belong to the
 * side it is given to, an accuracy or a pawn loss must be one the review
 * measured, and engine units (plies, centipawns) are not allowed at all.
 * Each check reads typed claims ("12 best moves", "77.3%", "6.5 pawns",
 * "move 6"), not every digit, so a date in a game title does not fail it.
 */

export type ReviewSideName = "White" | "Black";

/** One side's figures in a reviewed game. */
export interface SideReview {
  side: ReviewSideName;
  /** Moves this side made: half the plies, rounded up for White. */
  moves: number;
  accuracy: number;
  counts: Record<MoveClassification, number>;
}

/** Plain names of the move grades, as the Review tab shows them. */
export const PLAIN_GRADE_NAMES: Record<MoveClassification, { one: string; many: string }> = {
  best: { one: "best move", many: "best moves" },
  good: { one: "good move", many: "good moves" },
  inaccuracy: { one: "minor slip", many: "minor slips" },
  mistake: { one: "mistake", many: "mistakes" },
  blunder: { one: "big mistake", many: "big mistakes" },
};

function emptyCounts(): Record<MoveClassification, number> {
  return { best: 0, good: 0, inaccuracy: 0, mistake: 0, blunder: 0 };
}

/** Full moves in a game of `totalPlies` half-moves. */
export function fullMovesOf(totalPlies: number): number {
  return Math.ceil(Math.max(0, totalPlies) / 2);
}

/** White's and Black's figures, with grade counts taken from each side's own moves. */
export function sideReviews(report: GameReviewReport): [SideReview, SideReview] {
  const white = emptyCounts();
  const black = emptyCounts();
  for (const ply of report.plies) {
    (ply.color === "w" ? white : black)[ply.classification]++;
  }
  return [
    {
      side: "White",
      moves: Math.ceil(report.totalPlies / 2),
      accuracy: report.accuracyWhite,
      counts: white,
    },
    {
      side: "Black",
      moves: Math.floor(report.totalPlies / 2),
      accuracy: report.accuracyBlack,
      counts: black,
    },
  ];
}

/** Engine units an amateur should never see in a study plan. */
const ENGINE_UNIT_RE = /\b(?:\d+\s*-?\s*)?(?:plies|ply|centipawns?|cp)\b/gi;

/**
 * Plain units for a study plan: a centipawn figure becomes pawns ("649 cp"
 * becomes "6.5 pawns"), and "search depth N" is dropped. Plies are not
 * rewritten: "18 plies" is not "18 moves", so an answer that still says
 * plies fails `findEngineUnits` instead.
 */
export function plainStudyPlanText(text: string): string {
  return text
    .replace(/[−-]?\b(\d+(?:\.\d+)?)\s*(?:cp|centipawns?)\b/gi, (matched: string, rawNum: string) => {
      const pawns = Math.round((Number(rawNum) / 100) * 10) / 10;
      return pawns === 1 ? "1 pawn" : `${pawns.toFixed(1)} pawns`;
    })
    .replace(/,?\s*\b(?:search )?depth \d+\b/gi, "");
}

/** Engine units left in a text ("18 plies", "centipawn"), as written. */
export function findEngineUnits(text: string): string[] {
  return Array.from(text.matchAll(ENGINE_UNIT_RE), (m) => m[0].trim());
}

/** The side named last before `index` in the same sentence (a decimal point does not end one), or null. */
function sideBefore(text: string, index: number): ReviewSideName | null {
  const before = text.slice(0, index);
  let start = 0;
  for (const m of before.matchAll(/[!?;\n]|\.(?!\d)/g)) start = (m.index ?? 0) + 1;
  const sides = Array.from(before.slice(start).matchAll(/\b(White|Black)\b/g), (m) => m[1]);
  const last = sides[sides.length - 1];
  return last === "White" || last === "Black" ? last : null;
}

/** "99.4% for White", "7 best moves by Black", "77.3% (White)": the side named right after a figure. */
const SIDE_AFTER_RE =
  /^\s*(?:(?:accuracy|moves?|best moves?|good moves?|mistakes?|blunders?|big mistakes?|minor slips?)\s+)?(?:(?:for|by|from|of|with|in)\s+(?:the\s+)?|\(\s*)(White|Black)\b/i;

function sideAfter(text: string, end: number): ReviewSideName | null {
  const match = SIDE_AFTER_RE.exec(text.slice(end));
  if (!match) return null;
  return match[1].toLowerCase() === "white" ? "White" : "Black";
}

/**
 * The side a figure belongs to: the one named right after it ("99.4% for
 * White"), else the last one named before it in the same sentence ("White had
 * 77.3%"), else none.
 */
function sideOfFigure(text: string, start: number, end: number): ReviewSideName | null {
  return sideAfter(text, end) ?? sideBefore(text, start);
}

/** "77.3" or "77" match an accuracy of 77.3; "77.4" does not. */
function sameAccuracy(claimed: number, measured: number): boolean {
  return Math.abs(claimed - measured) < 0.051 || claimed === Math.round(measured);
}

/** Grade words a count may be attached to, mapped to the grades it may count. */
const GRADE_CLAIM_RE =
  /\b(\d+)\s+(big\s+mistakes?|blunders?|best(?:\s+moves?)?|good(?:\s+moves?)?|minor\s+slips?|inaccurac(?:y|ies)|mistakes?)\b(?!\s+(?:positions?|drills?)\b)/gi;

function gradesForWord(word: string): MoveClassification[][] {
  const w = word.toLowerCase().replace(/\s+/g, " ");
  if (w.startsWith("big mistake") || w.startsWith("blunder")) return [["blunder"]];
  if (w.startsWith("best")) return [["best"]];
  if (w.startsWith("good")) return [["good"]];
  if (w.startsWith("minor slip") || w.startsWith("inaccurac")) return [["inaccuracy"]];
  // "2 mistakes" may count mistakes alone, or mistakes and big mistakes together.
  return [["mistake"], ["mistake", "blunder"]];
}

function countOfGrades(counts: Record<MoveClassification, number>, grades: MoveClassification[]): number {
  return grades.reduce((sum, grade) => sum + counts[grade], 0);
}

/** A figure the answer states that the review does not support, in plain words. */
export interface FigureProblem {
  claim: string;
  why: string;
}

export interface StudyPlanFigureFacts {
  report: GameReviewReport;
  /** Pawn figures the prompt gives (each move's loss, rounded to 0.1). */
  pawnFigures: number[];
  /** Material points the key reasons state ("a loss of 3 points"). */
  pointFigures: number[];
  /** Positions Add to Training will create. */
  drills: number;
}

/**
 * Checks the figures of a study plan against the review: grade counts per
 * side (or in total when no side is named), accuracies, game length, move
 * numbers, pawn losses, material points and the drill count. Returns the
 * figures that do not match, with the reason.
 */
export function findStudyPlanFigureProblems(text: string, facts: StudyPlanFigureFacts): FigureProblem[] {
  const problems: FigureProblem[] = [];
  const [white, black] = sideReviews(facts.report);
  const bySide: Record<ReviewSideName, SideReview> = { White: white, Black: black };
  const fullMoves = fullMovesOf(facts.report.totalPlies);
  const total: Record<MoveClassification, number> = emptyCounts();
  for (const grade of Object.keys(total) as MoveClassification[]) {
    total[grade] = white.counts[grade] + black.counts[grade];
  }

  for (const m of text.matchAll(GRADE_CLAIM_RE)) {
    const claimed = Number(m[1]);
    const side = sideOfFigure(text, m.index ?? 0, (m.index ?? 0) + m[0].length);
    const options = gradesForWord(m[2]);
    const pools = side ? [bySide[side].counts] : [white.counts, black.counts, total];
    const fits = pools.some((pool) => options.some((grades) => countOfGrades(pool, grades) === claimed));
    if (!fits) {
      const expected = side
        ? `${side} had ${countOfGrades(bySide[side].counts, options[0])}`
        : `White had ${countOfGrades(white.counts, options[0])} and Black ${countOfGrades(black.counts, options[0])}`;
      problems.push({ claim: m[0], why: expected });
    }
  }

  for (const m of text.matchAll(/(\d+(?:\.\d+)?)\s*(?:%|percent\b|per cent\b)/gi)) {
    const claimed = Number(m[1]);
    const side = sideOfFigure(text, m.index ?? 0, (m.index ?? 0) + m[0].length);
    const measured = side ? [bySide[side].accuracy] : [white.accuracy, black.accuracy];
    if (!measured.some((acc) => sameAccuracy(claimed, acc))) {
      problems.push({
        claim: m[0].trim(),
        why: side
          ? `${side}'s accuracy was ${bySide[side].accuracy.toFixed(1)}%`
          : `accuracy was ${white.accuracy.toFixed(1)}% for White and ${black.accuracy.toFixed(1)}% for Black`,
      });
    }
  }

  // "9 moves", "a 9-move game": the game's length, or one side's number of moves.
  const lengths = new Set([fullMoves, white.moves, black.moves]);
  for (const m of text.matchAll(/\b(\d+)(?:\s+full)?[\s-]+moves?\b/gi)) {
    const claimed = Number(m[1]);
    if (!lengths.has(claimed)) {
      problems.push({ claim: m[0], why: `the game had ${fullMoves} moves` });
    }
  }

  // "move 6", "moves 6 and 7": a move number of this game.
  for (const m of text.matchAll(/\bmoves?\s+(\d+)\b/gi)) {
    const claimed = Number(m[1]);
    if (claimed < 1 || claimed > fullMoves) {
      problems.push({ claim: m[0], why: `the game had ${fullMoves} moves` });
    }
  }

  for (const m of text.matchAll(/\b(\d+(?:\.\d+)?)\s+pawns?\b/gi)) {
    const claimed = Number(m[1]);
    if (!facts.pawnFigures.some((pawns) => Math.abs(pawns - claimed) < 0.051)) {
      problems.push({ claim: m[0], why: "no move in this review lost that much" });
    }
  }

  for (const m of text.matchAll(/\b(\d+)\s+points?\b/gi)) {
    if (!facts.pointFigures.includes(Number(m[1]))) {
      problems.push({ claim: m[0], why: "the key reasons name no such material loss" });
    }
  }

  for (const m of text.matchAll(/\b(\d+)\s+(?:mistake\s+)?(?:positions?|drills?)\b/gi)) {
    if (Number(m[1]) !== facts.drills) {
      problems.push({ claim: m[0], why: `Add to Training creates ${facts.drills}` });
    }
  }

  return problems;
}

/** An opening the scouting prompt gives a score for, with the names an answer may call it by. */
export interface ScoutingOpeningFigure {
  /** Lower-case names an answer may use ("sicilian defense: najdorf", "sicilian defense", "najdorf"). */
  aliases: string[];
  /** The opening's score in percent (wins plus half the draws). */
  scorePct: number;
  /** The side the player used this opening for, or the side it is set for on an agent. */
  side?: ReviewSideName;
}

/** Style scores the scouting prompt gives on a 0–100 scale (not percentages). */
export interface ScoutingFigureFacts {
  styleScores: number[];
  /** Real percentages of games: castling rates and opening scores. Empty for a preset agent. */
  percentages: number[];
  /** Average length of a player's games, in full moves. Absent for a preset agent. */
  averageMoves?: number;
  /** Castling rates in percent, each bound to its own statistic; absent for a preset agent. */
  castling?: { kingside: number; queenside: number; uncastled: number };
  /** Opening scores, each bound to its opening; absent for a preset agent. */
  openings?: ScoutingOpeningFigure[];
}

/**
 * Rewrites a style score the model called a percentage ("aggression at 83
 * percent") into the scale it is on ("83 out of 100"), when that number is a
 * style score and not also a real percentage of games.
 */
export function plainScoutingText(text: string, facts: ScoutingFigureFacts): string {
  return text.replace(/\b(\d+)\s*(?:%|percent\b|per cent\b)/gi, (matched: string, rawNum: string) => {
    const value = Number(rawNum);
    return facts.styleScores.includes(value) && !facts.percentages.includes(value)
      ? `${value} out of 100`
      : matched;
  });
}

const KINGSIDE_RE = /\bking-?\s?side\b|\bshort\s+castl|\bcastl\w*\s+short\b/i;
const QUEENSIDE_RE = /\bqueen-?\s?side\b|\blong\s+castl|\bcastl\w*\s+long\b/i;
const UNCASTLED_RE =
  /\buncastled\b|\bnever\s+castl|\bwithout\s+castl|\b(?:does(?:n't| not)|do(?:n't| not)|rarely|never)\s+castles?\b|\bking\s+(?:stays|remains)\s+in\s+the\s+(?:center|centre)/i;
const CASTLING_RE = /\bcastl/i;
const SCORE_WORD_RE = /\b(?:wins?|won|winning|scor(?:e|es|ed|ing)|success)\b/i;
const DRAW_LOSS_WORD_RE = /\b(?:draws?|drawn|drawing|loss|losses|loses?|lost|losing)\b/i;

/** Pieces of a sentence a figure may belong to: split at sentence ends, commas, "and", "but", "while". */
const CLAUSE_BREAK_RE = /[;!?\n]|\.(?!\d)|,|\s+(?:and|but|while|whereas|or)\s+/gi;

interface Clause {
  text: string;
  /** The clause before this one when a comma separated them, or "". */
  previous: string;
}

function clauseAround(text: string, index: number): Clause {
  const clauses: Array<{ start: number; end: number; commaBefore: boolean }> = [];
  let start = 0;
  let commaBefore = false;
  for (const m of text.matchAll(CLAUSE_BREAK_RE)) {
    const at = m.index ?? 0;
    clauses.push({ start, end: at, commaBefore });
    start = at + m[0].length;
    commaBefore = m[0] === ",";
  }
  clauses.push({ start, end: text.length, commaBefore });
  const at = clauses.findIndex((c) => index >= c.start && index <= c.end);
  const found = clauses[at] ?? { start: 0, end: text.length, commaBefore: false };
  const before = at > 0 && found.commaBefore ? clauses[at - 1] : null;
  return {
    text: text.slice(found.start, found.end),
    previous: before ? text.slice(before.start, before.end) : "",
  };
}

function mentionsAlias(text: string, alias: string): boolean {
  const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/['’]/g, "['’]?");
  return new RegExp(`(?<![A-Za-z])${escaped}(?![A-Za-z])`, "i").test(text);
}

/** What a percentage in this clause is said to measure, with the values that would be true. */
interface FigureBinding {
  subject: string;
  allowed: number[];
}

function bindFigure(clause: string, facts: ScoutingFigureFacts): FigureBinding | null {
  const { castling, openings = [] } = facts;
  const bindings: FigureBinding[] = [];
  if (castling) {
    const kingside = KINGSIDE_RE.test(clause);
    const queenside = QUEENSIDE_RE.test(clause);
    const uncastled = UNCASTLED_RE.test(clause);
    if (kingside) bindings.push({ subject: "kingside castling", allowed: [castling.kingside] });
    if (queenside) bindings.push({ subject: "queenside castling", allowed: [castling.queenside] });
    if (uncastled) bindings.push({ subject: "games without castling", allowed: [castling.uncastled] });
    if (!kingside && !queenside && !uncastled && CASTLING_RE.test(clause)) {
      bindings.push({
        subject: "castling",
        allowed: [castling.kingside, castling.queenside, castling.uncastled, castling.kingside + castling.queenside],
      });
    }
  }
  const named = openings.filter((op) => op.aliases.some((alias) => mentionsAlias(clause, alias)));
  if (named.length > 0) {
    bindings.push({ subject: "that opening's score", allowed: named.map((op) => op.scorePct) });
  } else if (SCORE_WORD_RE.test(clause) && openings.length > 0 && bindings.length === 0) {
    bindings.push({ subject: "an opening's score", allowed: openings.map((op) => op.scorePct) });
  }
  if (bindings.length === 0 && openings.length > 0 && DRAW_LOSS_WORD_RE.test(clause)) {
    return { subject: "draw and loss rates", allowed: [] };
  }
  if (bindings.length === 0) return null;
  return {
    subject: bindings.map((b) => b.subject).join(" / "),
    allowed: bindings.flatMap((b) => b.allowed),
  };
}

function describeExpected(binding: FigureBinding): string {
  if (binding.allowed.length === 0) return `${binding.subject} are not measured`;
  const values = Array.from(new Set(binding.allowed)).map((value) => `${value}%`);
  return `${binding.subject} ${values.length === 1 ? "was" : "was one of"} ${values.join(", ")}`;
}

/**
 * Percentages and "out of 100" scores a scouting report states that the
 * imported statistics do not support. A percentage in a clause that says what
 * it measures (kingside or queenside castling, an opening's score) must be
 * that statistic's own value; one that says nothing must at least be a
 * measured percentage.
 */
export function findScoutingFigureProblems(text: string, facts: ScoutingFigureFacts): FigureProblem[] {
  const problems: FigureProblem[] = [];
  for (const m of text.matchAll(/\b(\d+(?:\.\d+)?)\s*(?:%|percent\b|per cent\b)/gi)) {
    const claimed = Math.round(Number(m[1]));
    const index = m.index ?? 0;
    const clause = clauseAround(text, index);
    const binding = bindFigure(clause.text, facts) ?? (clause.previous ? bindFigure(clause.previous, facts) : null);
    if (binding) {
      if (!binding.allowed.includes(claimed)) {
        problems.push({ claim: m[0].trim(), why: describeExpected(binding) });
      }
      continue;
    }
    if (!facts.percentages.includes(claimed)) {
      problems.push({
        claim: m[0].trim(),
        why: facts.percentages.length === 0 ? "this agent has no measured percentages" : "not a measured percentage",
      });
    }
  }
  for (const m of text.matchAll(/\b(\d+)\s+(?:out\s+)?of\s+100\b/gi)) {
    if (!facts.styleScores.includes(Number(m[1]))) {
      problems.push({ claim: m[0], why: "not one of the style scores" });
    }
  }
  if (facts.averageMoves !== undefined) {
    const averageLength = /\b(?:average(?:\s+game(?:\s+length)?)?|mean\s+game(?:\s+length)?|averag(?:e|es|ed|ing))\b[^.!?\n]{0,50}?\b(\d+(?:\.\d+)?)\s+(?:full\s+)?moves?\b/gi;
    for (const match of text.matchAll(averageLength)) {
      const claimed = Number(match[1]);
      const measured = facts.averageMoves;
      if (Math.abs(claimed - measured) >= 0.051 && claimed !== Math.round(measured)) {
        problems.push({
          claim: match[1],
          why: `average game length was ${measured.toFixed(1)} moves`,
        });
      }
    }
  }
  return problems;
}

const NAMED_OPENING_RE =
  /\b([A-Z][A-Za-z0-9'’.-]*(?:\s+(?:[A-Z][A-Za-z0-9'’.-]*|of|the)){0,5}\s+(?:[Dd]efen[cs]e|[Oo]pening|[Gg]ambit|[Aa]ttack|[Ss]ystem|[Vv]ariation|[Gg]ame))\b/g;

function openingNameIsKnown(claim: string, facts: ScoutingFigureFacts): boolean {
  const baseClaim = claim.replace(/^[A-E]\d{2}\s+/, "").toLowerCase();
  const variants = [
    baseClaim,
    baseClaim.replace(/^(?:white|black)\s+(?:the\s+)?/i, ""),
  ];
  return variants.some((normalizedClaim) => {
    const shortClaim = normalizedClaim
      .replace(/\s+(?:defen[cs]e|opening|game|gambit|attack|variation|system)$/i, "")
      .trim();
    return (facts.openings ?? []).some((opening) =>
      opening.aliases.some((alias) => {
        const normalizedAlias = alias.toLowerCase();
        return normalizedAlias === normalizedClaim ||
          normalizedAlias === shortClaim ||
          normalizedAlias.startsWith(`${shortClaim} `) ||
          normalizedAlias.startsWith(`${shortClaim}:`);
      }),
    );
  });
}

interface TextSpan {
  start: number;
  end: number;
}

function sideMarkersInSpan(text: string, span: TextSpan): ReviewSideName[] {
  const context = text.slice(span.start, span.end);
  return Array.from(context.matchAll(/\b(?:as|for|from)\s+(White|Black)\b/gi), (match) =>
    match[1].toLowerCase() === "white" ? "White" : "Black",
  );
}

function standaloneSideQualifier(text: string): ReviewSideName | null {
  const match = text.match(
    /^\s*(?:(?:and|or|but|while|whereas)\s+)?(?:as|for|from)\s+(White|Black)\s*$/i,
  );
  if (!match) return null;
  return match[1].toLowerCase() === "white" ? "White" : "Black";
}

function commaSpans(text: string, start: number, end: number): TextSpan[] {
  const spans: TextSpan[] = [];
  let spanStart = start;
  for (let index = text.indexOf(",", start); index >= 0 && index < end; index = text.indexOf(",", index + 1)) {
    spans.push({ start: spanStart, end: index });
    spanStart = index + 1;
  }
  spans.push({ start: spanStart, end });
  return spans;
}

/** Split coordinated side clauses without breaking a list governed by one side marker. */
function sideTransitionSpans(text: string, span: TextSpan): TextSpan[] {
  const context = text.slice(span.start, span.end);
  const coordinators = /\b(?:and|or|but|while|whereas)\b/gi;
  for (const match of context.matchAll(coordinators)) {
    const splitAt = span.start + (match.index ?? 0);
    const leftHasSide = sideMarkersInSpan(text, { start: span.start, end: splitAt }).length > 0;
    const rightHasSide = sideMarkersInSpan(text, { start: splitAt + match[0].length, end: span.end }).length > 0;
    if (leftHasSide && rightHasSide) {
      return [
        ...sideTransitionSpans(text, { start: span.start, end: splitAt }),
        ...sideTransitionSpans(text, { start: splitAt + match[0].length, end: span.end }),
      ];
    }
  }
  return [span];
}

function openingSideInContext(text: string, start: number, end: number): ReviewSideName | null {
  // A single side marker can govern a sentence list ("A and B as White").
  // When both sides are named, bind each opening to its comma or coordinated
  // clause instead of treating the whole sentence as ambiguous.
  const left = Math.max(
    text.lastIndexOf(";", start - 1),
    text.lastIndexOf(".", start - 1),
    text.lastIndexOf("!", start - 1),
    text.lastIndexOf("?", start - 1),
    text.lastIndexOf("\n", start - 1),
  ) + 1;
  const rightCandidates = [";", ".", "!", "?", "\n"]
    .map((separator) => text.indexOf(separator, end))
    .filter((index) => index >= 0);
  const right = rightCandidates.length > 0 ? Math.min(...rightCandidates) : text.length;
  const sentence = { start: left, end: right };
  const sentenceSides = new Set(sideMarkersInSpan(text, sentence));
  if (sentenceSides.size === 1) return sentenceSides.values().next().value ?? null;
  if (sentenceSides.size === 0) return null;

  const segments = commaSpans(text, left, right);
  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index];
    const clause = sideTransitionSpans(text, segment).find(
      (span) => start >= span.start && end <= span.end,
    );
    if (!clause) continue;
    const clauseSides = new Set(sideMarkersInSpan(text, clause));
    if (clauseSides.size === 1) return clauseSides.values().next().value ?? null;
    if (clauseSides.size > 1) return null;
    const preceding = index > 0 ? segments[index - 1] : null;
    return preceding ? standaloneSideQualifier(text.slice(preceding.start, preceding.end)) : null;
  }
  return null;
}

/** Opening names and the sides attributed to a player must come from its profile. */
export function findScoutingOpeningProblems(text: string, facts: ScoutingFigureFacts): FigureProblem[] {
  const problems: FigureProblem[] = [];
  const sideMismatchClaims = new Set<string>();
  for (const match of text.matchAll(NAMED_OPENING_RE)) {
    const claim = match[1];
    if (!openingNameIsKnown(claim, facts)) {
      problems.push({ claim, why: "this opening is not in the player's recorded openings" });
    }
  }

  for (const opening of facts.openings ?? []) {
    for (const alias of opening.aliases) {
      const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/['’]/g, "['’]?");
      const expression = new RegExp(`(?<![A-Za-z])${escaped}(?![A-Za-z])`, "gi");
      for (const match of text.matchAll(expression)) {
        const claimedSide = openingSideInContext(text, match.index ?? 0, (match.index ?? 0) + match[0].length);
        const compatibleSideExists = (facts.openings ?? []).some((candidate) =>
          candidate.aliases.includes(alias) && candidate.side === claimedSide,
        );
        if (opening.side && claimedSide && !compatibleSideExists && opening.side !== claimedSide) {
          const key = `${match.index}:${match[0].toLowerCase()}:${opening.side}`;
          if (!sideMismatchClaims.has(key)) {
            sideMismatchClaims.add(key);
            problems.push({ claim: match[0], why: `${alias} was played as ${opening.side}` });
          }
        }
      }
    }
  }

  return problems;
}
