// Compact a v2 fit into the input of the shared player encoder.
export function descriptor(vector, coefficients) {
  const input = [...vector];
  // For each piece and origin/destination table, pool fitted preferences by rank and file.
  for (let start = 4096; start < 4096 + 2 * 384; start += 64) {
    const sums = Array(16).fill(0);
    for (let sq = 0; sq < 64; sq++) {
      const value = coefficients[start + sq] / (64 * 8);
      sums[sq & 7] += value;
      sums[8 + (sq >> 3)] += value;
    }
    input.push(...sums);
  }
  for (const value of coefficients.subarray(4096 + 2 * 384))
    input.push(value / 64);
  return input;
}

export function adaptedVector(vector, coefficients, model) {
  const input = descriptor(vector, coefficients).map((v, i) =>
    Math.max(-4, Math.min(4, (v - model.mean[i]) / model.std[i])),
  );
  const dense = (row, weights) =>
    weights.reduce((sum, w, i) => sum + row[i] * w, 0);
  const hidden = model.w1.map((weights, i) =>
    Math.tanh(dense(input, weights) + model.b1[i]),
  );
  return vector.map(
    (v, i) =>
      v + model.scale * Math.tanh(dense(hidden, model.w2[i]) + model.b2[i]),
  );
}
