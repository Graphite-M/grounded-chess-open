import { shortlist } from "../../../apps/web/src/policy/shortlist.mjs";

// Reuse the released search and all its completed child scores. Production can
// still use shortlist alone without paying for additional depth-five searches.
export function compareLists(board, anchor, evaluateChild) {
  const screen = new Map();
  const checked = new Map();
  function record(move, depth, nodes) {
    const result = evaluateChild(move, depth, nodes);
    if (result?.kind === "cp" && result.depth === depth)
      (depth === 3 ? screen : checked).set(move, -result.value);
    return result;
  }
  const narrow = shortlist(board, anchor, record);
  if (!checked.has(anchor))
    return { narrow, sameTolerance: narrow, wide: narrow };
  const finalists = [...screen]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 10);
  // The original top five were already searched, including failed rechecks.
  for (const [move] of finalists.slice(5)) {
    if (move === anchor) continue;
    board.move(move);
    try {
      record(move, 5, 8000);
    } finally {
      board.undo();
    }
  }
  const ranked = [...checked].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  );
  function extend(previous, tolerance) {
    const result = [...previous];
    for (const [move, value] of ranked) {
      if (result.length >= 8 || value < ranked[0][1] - tolerance) break;
      if (!result.includes(move)) result.push(move);
    }
    return result;
  }
  const sameTolerance = extend(narrow, 25);
  return { narrow, sameTolerance, wide: extend(sameTolerance, 50) };
}
