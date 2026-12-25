import type { FromWorker, ToWorker, WorkerLike } from "./types-core";
import { decodeBase64 } from "./decode-base64";
import { createBrookCore } from "./worker-shell";

// One load for every in-process worker: they share one WASM instance, and a
// second init() racing the first would replace it under the first one's parsers.
let bytes: Promise<Uint8Array> | null = null;
let turn: Promise<void> = Promise.resolve();

function loadBytes(): Promise<Uint8Array> {
  bytes ??= import("./embedded")
    .then((m) => m.wasmBase64())
    .then(decodeBase64)
    .catch((e) => {
      bytes = null; // a failed chunk load may succeed next time
      throw e;
    });
  return bytes;
}

/**
 * The parser behind the `Worker` interface, on the CURRENT thread: for test
 * environments with no `Worker`, and for pages whose Content-Security-Policy
 * allows none. Same parser, same output; long documents cost main-thread time.
 *
 * Returns at once and buffers until the WASM (embedded in the package, so there is
 * nothing to fetch) is ready. Messages are always delivered asynchronously, as a
 * real worker would.
 */
export function createInProcessWorker(): WorkerLike {
  const listeners = new Set<(ev: { data: FromWorker }) => void>();
  let alive = true;
  let started = false;
  const { core, load } = createBrookCore((msg) => {
    for (const listener of [...listeners]) listener({ data: msg });
  });
  return {
    postMessage(msg: ToWorker) {
      queueMicrotask(() => {
        if (alive) core.handle(msg);
      });
    },
    addEventListener(type, listener) {
      // Nothing here can fail to load or to deserialize, so `error` and
      // `messageerror` never fire. A WASM failure is reported in-band.
      if (type !== "message" || !alive) return;
      listeners.add(listener);
      if (started) return;
      // Not before someone listens: with the WASM already loaded, `ready` could
      // otherwise be posted to nobody.
      started = true;
      turn = turn.then(() => (alive ? load(loadBytes) : undefined));
    },
    terminate() {
      alive = false;
      listeners.clear();
      core.disposeAll();
    },
  };
}
