import * as tf from "@tensorflow/tfjs";
import { setThreadsCount, setWasmPaths } from "@tensorflow/tfjs-backend-wasm";
import baseWasm from "@tensorflow/tfjs-backend-wasm/dist/tfjs-backend-wasm.wasm?url";
import simdWasm from "@tensorflow/tfjs-backend-wasm/dist/tfjs-backend-wasm-simd.wasm?url";
import threadsWasm from "@tensorflow/tfjs-backend-wasm/dist/tfjs-backend-wasm-threaded-simd.wasm?url";
import { loadPolicy } from "./model.mjs";

async function initialize() {
  setThreadsCount(1);
  setWasmPaths({
    "tfjs-backend-wasm.wasm": baseWasm,
    "tfjs-backend-wasm-simd.wasm": simdWasm,
    "tfjs-backend-wasm-threaded-simd.wasm": threadsWasm,
  });
  if (!(await tf.setBackend("wasm"))) throw new Error("The local policy runtime is unavailable");
  const root = new URL(import.meta.env.BASE_URL + "policy/", self.location.origin);
  const [manifest, blob] = await Promise.all(["human-v1.json", "human-v1.bin"].map(f => fetch(new URL(f, root))));
  if (!manifest.ok || !blob.ok) throw new Error("The human move model could not be loaded");
  return loadPolicy(await manifest.json(), await blob.arrayBuffer());
}
let pending: ReturnType<typeof initialize> | undefined;
export const getPolicy = () => pending ??= initialize().catch(error => { pending = undefined; throw error; });
