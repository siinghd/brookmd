// The standalone build's version of ./asset-urls: scripts/build.mjs swaps it in
// when it bundles standalone.ts. That bundle is one file with no worker script
// beside it, so it starts from the embedded worker without asking for one.
import { createResilientWorker } from "./resilient-worker";
import type { WorkerLike } from "./types-core";

export function createWorker(): WorkerLike {
  return createResilientWorker(null, () => import("./worker-fallback"));
}
