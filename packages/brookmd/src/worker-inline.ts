import { decodeBase64 } from "./decode-base64";
import { runWorker } from "./worker-shell";

// The worker that carries its own WASM. scripts/build.mjs bundles this file into
// the `workerCode` string of dist/embedded.js, and worker-fallback.ts puts a
// `BROOK_WASM` declaration in front of it. It fetches nothing, because a worker
// started from a Blob has no location to resolve a file against.
declare const BROOK_WASM: string;

runWorker(() => decodeBase64(BROOK_WASM));
