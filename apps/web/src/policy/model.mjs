// Same frozen, six-block transformer and from/to head as the Colab checkpoint.
// Runtime owns the tensors; this module also runs unchanged in the held-out evaluator.
import * as tf from "@tensorflow/tfjs";

export function loadPolicy(shapes, bytes) {
  const weights = {};
  let offset = 0;
  for (const [key, shape] of Object.entries(shapes)) {
    const length = shape.reduce((a, b) => a * b, 1);
    weights[key] = tf.tensor(new Float32Array(bytes, offset, length), shape);
    offset += length * 4;
  }
  if (offset !== bytes.byteLength) throw new Error("Incomplete policy weights");

  const gelu = x => x.mul(0.5).mul(tf.erf(x.mul(Math.SQRT1_2)).add(1));
  function linear(x, name) {
    const w = weights[name + ".weight"];
    return x.reshape([-1, w.shape[0]]).matMul(w).add(weights[name + ".bias"])
      .reshape([...x.shape.slice(0, -1), w.shape[1]]);
  }
  function norm(x, name) {
    const centered = x.sub(x.mean(-1, true));
    return centered.mul(tf.rsqrt(centered.square().mean(-1, true).add(1e-5)))
      .mul(weights[name + ".weight"]).add(weights[name + ".bias"]);
  }
  function forward(rows, vector, returnHeads = false) {
    const n = rows.length;
    const numbers = (key, type) => tf.tensor2d(rows.map(r => r[key]), undefined, type);
    let x = tf.gather(weights["piece_embedding.weight"], numbers("board", "int32"))
      .add(weights["square_embedding.weight"])
      .add(tf.gather(weights["history_embedding.weight"], numbers("history", "int32")))
      .add(tf.gather(weights["ep_embedding.weight"], numbers("ep", "int32")));
    const context = linear(gelu(linear(numbers("context", "float32"), "context_mlp.0")), "context_mlp.2");
    x = x.add(context.add(linear(vector.reshape([1, 64]), "player_projection")).expandDims(1));
    for (let i = 0; i < 6; i++) {
      const b = "blocks." + i;
      const parts = tf.split(linear(norm(x, b + ".norm1"), b + ".qkv"), 3, -1);
      const [q, k, v] = parts.map(p => p.reshape([n, 64, 4, 40]).transpose([0, 2, 1, 3]).reshape([-1, 64, 40]));
      const attention = tf.softmax(tf.matMul(q, k, false, true).mul(1 / Math.sqrt(40)));
      const attended = attention.matMul(v).reshape([n, 4, 64, 40]).transpose([0, 2, 1, 3]).reshape([n, 64, 160]);
      x = x.add(linear(attended, b + ".proj"));
      x = x.add(linear(gelu(linear(norm(x, b + ".norm2"), b + ".fc1")), b + ".fc2"));
    }
    x = norm(x, "final_norm");
    const query = linear(x, "query"), key = linear(x, "key");
    if (returnHeads) return [query, key];
    return tf.matMul(query, key, false, true).mul(1 / 8).reshape([n, 4096]);
  }
  const unknown = Array.from(weights.unknown.dataSync());
  return {
    unknown,
    moveHeadBatch(rows) {
      return tf.tidy(() => forward(rows, tf.tensor1d(unknown), true)
        .map(tensor => Float32Array.from(tensor.dataSync())));
    },
    scoresBatch(rows, vector) {
      return tf.tidy(() => Float32Array.from(forward(rows, tf.tensor1d(vector)).dataSync()));
    },
    scores(row, vector) {
      return tf.tidy(() => Float32Array.from(forward([row], tf.tensor1d(vector)).dataSync()));
    },
    fit(rows) {
      if (!rows.length) return null;
      // Fit only the new player's native 64-dimensional conditioning vector.
      const variable = tf.tidy(() => tf.variable(tf.tensor1d(unknown)));
      const optimizer = tf.train.adam(0.1);
      try {
        for (let epoch = 0; epoch < 2; epoch++) {
          for (let start = 0; start < rows.length; start += 4) {
            const batch = rows.slice(start, start + 4);
            tf.tidy(() => optimizer.minimize(() => {
              const logits = forward(batch, variable);
              const labels = tf.oneHot(tf.tensor1d(batch.map(r => r.label), "int32"), 4096);
              return tf.logSoftmax(logits).mul(labels).sum(1).mean().neg();
            }, false, [variable]));
          }
        }
        const vector = Array.from(variable.dataSync());
        if (!vector.every(Number.isFinite)) throw new Error("Invalid player vector");
        return vector;
      } finally {
        optimizer.dispose();
        variable.dispose();
      }
    },
  };
}
