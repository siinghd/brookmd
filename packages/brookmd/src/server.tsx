import initWasmAsync, { BrookParser, initSync } from "./wasm/brook_md_core.js";
import { configureParser } from "./configure-parser";
import { decodeBase64 } from "./decode-base64";
import { transformHtmlUrls } from "./html-urls";
import type { Block, ParserConfig } from "./types";
import type { UrlTransform } from "./types-core";
import { inWasmTurn } from "./wasm-turn";

// Here as well as in brookmd/react: that is a client module, so a Server
// Component importing from it gets a reference instead of the object.
export { chatDefaults } from "./presets";
export { createUrlPolicy } from "./url-policy";
export type { UrlPolicyOptions } from "./url-policy";

/**
 * Synchronous, worker-free server / static rendering for brookmd.
 *
 * This entry is **React-free** — it imports no framework, so a non-React build
 * step or a Vue/Svelte SSR app can `import { renderToString } from "brookmd/server"`
 * even when `react` is not installed. The browser path runs the Rust→WASM core
 * in a Web Worker, but the very same `BrookParser` is a plain synchronous class,
 * so on the server (Node, RSC, a build step) you can parse a finished markdown
 * string with no worker and no async ceremony:
 *
 * ```ts
 * import { initBrook, renderToString } from "brookmd/server";
 * await initBrook();                       // in each server entry; repeats are free
 * const html = renderToString(markdown);  // sync, no worker
 * ```
 *
 * For React server rendering (RSC, static generation, SSR) import
 * `BrookMarkdownStatic` from **`brookmd/server/react`** — a hookless, RSC-safe
 * component with the same `components` overrides (kept in a separate subpath so
 * this one stays React-free). It targets **render-once** contexts; the
 * streaming, interactive `<BrookMarkdown>` (client-side code highlighting,
 * Mermaid, live updates) is a separate component. If you SSR-then-hydrate, use
 * the *same* component on both sides.
 */

let ready = false;

/** Has the sync WASM core been initialized in this process? */
export function isBrookReady(): boolean {
  return ready;
}

/** Initialize the sync core from compiled WASM bytes (or a `WebAssembly.Module`).
 *  Idempotent. Use on runtimes without a filesystem (edge) or to control exactly
 *  when init happens; otherwise {@link initBrook} auto-loads the co-located WASM. */
export function initBrookSync(wasm: BufferSource | WebAssembly.Module): void {
  if (ready) return;
  initSync({ module: wasm });
  ready = true;
}

let initPromise: Promise<void> | null = null;

/** Neither a page nor a web worker, so there is no page origin to fetch from. */
function isServerRuntime(): boolean {
  return typeof window === "undefined" && !("WorkerGlobalScope" in globalThis);
}

/** The package's `.wasm` read off disk, or null when it is not reachable there
 *  and some other source has to be used. */
async function readColocatedWasm(): Promise<BufferSource | null> {
  try {
    // A server bundler rewrites this expression, and what comes back varies: a
    // site-relative URL-like object with no `protocol`, a throw, or a `file:` URL
    // for an asset it never put there. So read only the string form, and treat
    // any failure as "not on disk".
    const href = String(new URL("./wasm/brook_md_core_bg.wasm", import.meta.url));
    if (!href.startsWith("file:")) return null;
    // Node's fetch can't load file://. The literal `node:` specifier is
    // externalized by bundlers, so node:fs never reaches a web bundle (and this
    // line is file:-only, never reached in browsers).
    // @ts-ignore — no @types/node in this package; node:fs/promises is a builtin.
    const { readFile } = await import("node:fs/promises");
    return await readFile(new URL(href));
  } catch (err) {
    if (isServerRuntime()) return null;
    throw err;
  }
}

/** Initialize from the copy of the `.wasm` embedded in the package as base64. A
 *  dynamic import, so its bytes are only ever loaded by a server that needs them. */
async function initFromEmbedded(): Promise<void> {
  // @ts-ignore — written into dist/wasm by scripts/build.mjs; absent from src.
  const mod = (await import("./wasm/brook_md_core_inline.js")) as { default: string };
  initBrookSync(decodeBase64(mod.default));
}

/** Initialize the sync core. In Node it reads the package's co-located `.wasm`
 *  off disk; in a server bundle, where that file is not reachable, it uses a copy
 *  embedded in the package; on the web it fetches the bundler-resolved asset URL.
 *  Pass `{ wasm }` to supply bytes or a compiled module yourself (edge runtimes).
 *
 *  Idempotent, and free after the first call, so await it in every server entry
 *  that renders. Readiness belongs to this module, and a framework may bundle a
 *  startup file and a page separately, each with its own copy of it. */
export function initBrook(opts?: { wasm?: BufferSource | WebAssembly.Module }): Promise<void> {
  if (ready) return Promise.resolve();
  if (opts?.wasm) {
    initBrookSync(opts.wasm);
    return Promise.resolve();
  }
  if (!initPromise) {
    initPromise = (async () => {
      const bytes = await readColocatedWasm();
      if (bytes) {
        initBrookSync(bytes);
      } else if (isServerRuntime()) {
        await initFromEmbedded();
      } else {
        // The literal must stay inside `new URL(…, import.meta.url)`: that is the
        // pattern bundlers recognize to emit the asset. In turn, because a page may
        // also be parsing in process (brookmd/in-process) on the same instance.
        await inWasmTurn(() =>
          initWasmAsync({ module_or_path: new URL("./wasm/brook_md_core_bg.wasm", import.meta.url) }),
        );
        ready = true;
      }
    })().catch((cause) => {
      // Drop the cached rejected promise so a transient failure (e.g. a flaky
      // .wasm fetch on the web path) can be retried by the next initBrook()
      // instead of poisoning every subsequent call until a process restart.
      initPromise = null;
      // Edge runtimes land here by different routes: some refuse to compile WASM
      // from bytes, and some look like a web worker but have no asset to fetch.
      // The raw error ("Invalid URL string.") names neither cause nor remedy.
      throw new Error(
        "brookmd/server: could not load the WASM on this runtime " +
          `(${cause instanceof Error ? cause.message : String(cause)}). ` +
          "Import the .wasm the way your platform documents and pass it: `initBrook({ wasm })`.",
        { cause },
      );
    });
  }
  return initPromise;
}

// Configure a one-shot parser exactly as the worker does, so server output is
// byte-identical to the streamed/browser output.
function makeParser(config?: ParserConfig): BrookParser {
  const p = new BrookParser();
  configureParser(p, config);
  // Pinned ON, unlike the worker: `parseToBlocks` (and `renderToString` through
  // it) assembles the document from `allBlocks()` at the end, so the parser must
  // still hold every committed block's HTML. A `retainCommittedHtml: false` in
  // config would empty the output, so it is deliberately not honored here.
  p.setRetainCommittedHtml(true);
  return p;
}

function requireReady(): void {
  if (!ready) {
    throw new Error(
      "brookmd/server: WASM not initialized. Call `await initBrook()` (or `initBrookSync(bytes)`) before rendering, " +
        "in this same server entry: a framework that bundles entries separately gives each its own copy of brookmd/server.",
    );
  }
}

/**
 * Parse a complete markdown string to its block array synchronously (committed +
 * any trailing block, in document order). Requires {@link initBrook} to have run.
 */
export function parseToBlocks(markdown: string, opts?: { config?: ParserConfig }): Block[] {
  requireReady();
  const p = makeParser(opts?.config);
  try {
    p.append(markdown);
    p.finalize();
    // allBlocks() returns a JSON string (see the Rust core); parse it once.
    return JSON.parse(p.allBlocks() as unknown as string) as Block[];
  } finally {
    p.free();
  }
}

/**
 * Render a complete markdown string to an HTML string synchronously — no worker,
 * no React. The per-block HTML joined into one document (XSS-safe with
 * `unsafeHtml` off). For component dispatch / a `<BrookMarkdown>`-matching React
 * tree, use `BrookMarkdownStatic` from `brookmd/server/react` with your
 * framework's server renderer instead.
 *
 * **Document assembly** (WIRE.md §12): a block's `html` never ends with a
 * newline — that terminator belongs to the document, not the block — so joining
 * blocks inserts one `\n` between them, `cr()`-style: only when the previous
 * block does not ALREADY end with one. A raw HTML block serializes its own
 * trailing newline, so an unconditional join would double it. The document ends
 * with a final newline. This is exactly what a reference CommonMark/GFM renderer
 * emits, and what the spec harnesses measure byte-for-byte against.
 *
 * `urlTransform` (since 0.32.0) rewrites or blocks URLs, as on `BrookMarkdownStatic`,
 * so `createUrlPolicy` works here too. Without it the string is the parser's own
 * output, and its images load from anywhere.
 *
 * If you assemble `Block.html` yourself (rather than calling this), use the same
 * rule.
 */
export function renderToString(
  markdown: string,
  opts?: { config?: ParserConfig; urlTransform?: UrlTransform },
): string {
  const urlTransform = opts?.urlTransform;
  let out = "";
  // Whether `out` ends with a newline (vacuously true while it is empty). Tracked
  // from each block instead of asked of `out`: V8 has to flatten a string being
  // built by `+=` before it can read the tail, so an `endsWith` per block is
  // quadratic in the document.
  let endsNl = true;
  for (const block of parseToBlocks(markdown, opts)) {
    const html = urlTransform ? transformHtmlUrls(block.html, urlTransform) : block.html;
    if (!endsNl) {
      out += "\n";
      endsNl = true;
    }
    if (html.length > 0) {
      out += html;
      endsNl = html.endsWith("\n");
    }
  }
  return endsNl ? out : out + "\n";
}
