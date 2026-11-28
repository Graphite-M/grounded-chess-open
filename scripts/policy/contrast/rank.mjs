// Raw inputs are quantized exactly as in the Colab export. At play time there
// is no peer profile or target move. Ties keep the earlier R9 candidate.
export function scorePacked(packed, weights) {
  const x = weights.mean.map((mu, i) =>
    Math.max(-5, Math.min(5, (packed[i + 1] / 256 - mu) / weights.std[i])),
  );
  const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
  const h = weights.hidden.map((row, i) =>
    Math.tanh(dot(row, x) + weights.bias[i]),
  );
  return (
    packed[0] / 256 +
    weights.scale * (dot(weights.linear, x) + dot(weights.out, h))
  );
}
export function pickPacked(moves, weights) {
  let index = 0,
    high = -Infinity;
  moves.forEach((m, i) => {
    const score = scorePacked(m, weights);
    if (score > high) {
      index = i;
      high = score;
    }
  });
  return index;
}
