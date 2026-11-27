// Compare child positions at the same completed depth, always from the mover's perspective.
// First screen all legal replies, then recheck the finalists. Preserve the full search's
// best move if the reference cannot be scored, or if either search reports forced mate.
export function shortlist(board, anchor, evaluateChild) {
  const moves = board.moves({ verbose: true }).map(m => m.lan);
  if (!moves.includes(anchor) || moves.length < 2) return [anchor];
  function score(move, depth, nodes) {
    board.move(move);
    try {
      if (board.isGameOver()) return null;
      const result = evaluateChild(move, depth, nodes);
      return result?.kind === "cp" && result.depth === depth ? -result.value : null;
    } finally { board.undo(); }
  }
  const screen = moves.map(move => ({ move, value: score(move, 3, 2000) }))
    .filter(x => x.value !== null).sort((a,b) => b.value - a.value || a.move.localeCompare(b.move));
  const finalists = [...new Set([anchor, ...screen.slice(0, 5).map(x => x.move)])];
  const scored = finalists.map(move => ({ move, value: score(move, 5, 8000) }));
  if (scored[0].value === null) return [anchor];
  const ranked = scored.filter(x => x.value !== null).sort((a,b) => b.value - a.value);
  const floor = ranked[0].value - 25;
  // The deeper full-search anchor is always safe to retain. Alternatives must clear
  // both the rechecked anchor and the strongest rechecked candidate within 25 cp.
  return [anchor, ...ranked.filter(x => x.move !== anchor && x.value >= floor).slice(0, 3).map(x => x.move)];
}

export function childEvaluator(command, position) {
  return (move, depth, nodes) => {
    command("ucinewgame");
    command(position + (position.includes(" moves ") ? " " : " moves ") + move);
    const lines = command("go depth " + depth + " nodes " + nodes);
    for (const line of lines.slice().reverse()) {
      if (/\b(?:lowerbound|upperbound)\b/.test(line)) continue;
      const m = /^info depth (\d+) .*?score (cp|mate) (-?\d+)/.exec(line);
      if (m) return { depth: Number(m[1]), kind: m[2], value: Number(m[3]) };
    }
    return null;
  };
}
