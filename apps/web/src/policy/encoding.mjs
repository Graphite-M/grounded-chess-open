const pieceTypes = "pnbrqk";

function square(name) {
  return name.charCodeAt(0) - 97 + 8 * (Number(name[1]) - 1);
}

export function moveIndex(uci, black) {
  const flip = black ? 56 : 0;
  return (square(uci) ^ flip) * 64 + (square(uci.slice(2)) ^ flip);
}

export function preferredMove(candidates, logits, black) {
  return candidates.reduce((best, move) =>
    logits[moveIndex(move, black)] > logits[moveIndex(best, black)] ? move : best);
}

export function isMiddlegame(fen) {
  const [placement, , , , , number] = fen.split(" ");
  return Number(number) >= 5 && placement.replace(/[^a-z]/gi, "").length > 8;
}

export function encodePosition(fen, recent, rating, otherRating = rating) {
  const [placement, side, rights, epSquare, , fullmove] = fen.split(" ");
  const black = side === "b";
  const flip = black ? 56 : 0;
  const board = Array(64).fill(0), history = Array(64).fill(0), ep = Array(64).fill(0);
  let i = 0;
  for (const row of placement.split("/")) {
    for (const c of row) {
      if (/[1-8]/.test(c)) { i += Number(c); continue; }
      const own = black ? c === c.toLowerCase() : c === c.toUpperCase();
      board[(i++ ^ 56) ^ flip] = pieceTypes.indexOf(c.toLowerCase()) + 1 + (own ? 0 : 6);
    }
  }
  for (const [index, move] of recent.slice(-2).reverse().entries()) {
    history[square(move) ^ flip] |= 1 << (2 * index);
    history[square(move.slice(2)) ^ flip] |= 2 << (2 * index);
  }
  // chess.js suppresses an uncapturable en passant square. The trainer recorded every double push.
  const last = recent.at(-1);
  if (epSquare !== "-") ep[40 + square(epSquare) % 8] = 1;
  else if (last && Math.abs(square(last) - square(last.slice(2))) === 16 &&
      board[square(last.slice(2)) ^ flip] === 7) ep[40 + square(last) % 8] = 1;
  const ply = (Number(fullmove) - 1) * 2 + (black ? 2 : 1);
  // Untimed local games have no remaining-clock observation.
  const context = [rating / 3000, otherRating / 3000, 0, 0, 0, 0, 0, ply / 100,
    ...Array.from(black ? "kqKQ" : "KQkq", c => Number(rights.includes(c)))];
  return { board, history, ep, context };
}

// Distribute a bounded fitting sample over the player's selected games and positions.
export function sampleEvenly(values, limit) {
  if (values.length <= limit) return values;
  return Array.from({ length: limit }, (_, i) => values[Math.floor((i + 0.5) * values.length / limit)]);
}
