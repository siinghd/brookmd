import init, { BrookParser, type InitInput } from "./wasm/brook_md_core.js";
import { configureParser } from "./configure-parser";
import type { FromWorker, ParserConfig, ToWorker } from "./types-core";
import { WorkerCore, type ParserLike } from "./worker-core";

/**
 * A {@link WorkerCore} on the real WASM parser, for every place it runs: the
 * worker file, the embedded worker and the page's own thread. One definition, so
 * the three cannot parse differently.
 *
 * `load` starts the WASM and opens the gate, reporting through `post` either way.
 */
export function createBrookCore(post: (msg: FromWorker) => void) {
  // Captured from init() so we can report WASM-side memory usage on each patch.
  let memory: WebAssembly.Memory | undefined;

  const core = new WorkerCore({
    // Create + configure a parser for a stream.
    makeParser(c: ParserConfig | undefined): ParserLike {
      const p = new BrookParser();
      configureParser(p, c);
      // Committed HTML retention is OFF by default here (the core defaults it ON
      // for the bindings' `allBlocks` readers). This side never calls
      // allBlocks(): every committed block leaves in the patch that commits it and
      // is never re-read, so retaining a second copy in WASM for the life of the
      // stream costs the whole rendered document for nobody.
      p.setRetainCommittedHtml(c?.retainCommittedHtml ?? false);
      // Wire delta mode (WIRE.md §11) is always on for OUR worker↔client pair:
      // active re-emits cross the WASM and postMessage boundaries as splices
      // instead of full html (O(n) total for a growing block), and applyPatch
      // on the main thread reconstructs before anything else sees the block.
      p.setWireDelta(true);
      return p;
    },
    post,
    memBytes: () => memory?.buffer.byteLength ?? 0,
    schedule: (fn) => queueMicrotask(fn),
  });

  async function load(wasm: () => InitInput | Promise<InitInput>): Promise<void> {
    // No parser yet — they are created per stream, on demand, only after
    // markReady() opens the gate.
    try {
      memory = (await init({ module_or_path: await wasm() })).memory;
      core.markReady();
    } catch (e: unknown) {
      // WASM failed to load/instantiate: nothing here can ever parse. Report it so
      // the pool rejects whenReady() (rather than hanging forever) and clients'
      // onError fires. streamId is irrelevant for a worker-level failure — the
      // pool routes a fatal error to every stream it hosts.
      post({ type: "error", streamId: -1, message: e instanceof Error ? e.message : String(e), fatal: true });
    }
  }

  return { core, load };
}

/** Run a core as THIS web worker. */
export function runWorker(wasm: () => InitInput): void {
  const ctx = self as unknown as {
    postMessage(msg: FromWorker): void;
    addEventListener(type: "message", listener: (ev: { data: ToWorker }) => void): void;
  };
  const { core, load } = createBrookCore((msg) => ctx.postMessage(msg));
  ctx.addEventListener("message", (ev) => core.handle(ev.data));
  void load(wasm);
}
