import type { WorkerLike } from "./types-core";
import { warnOnce } from "./warn";

// What runs when the packaged worker file cannot start. Loaded on demand by
// resilient-worker.ts, so wherever dynamic imports are separate files (unbundled,
// or any bundler that splits code) a page whose worker loads never downloads it. A
// bundler set to emit a single file has to inline it, about 135 KB gzip: there
// is no worker file beside such a bundle, so this is what makes it render at all.

let blob: Promise<Blob> | null = null;

/** The worker and its WASM in one script. Built once, shared by every worker. */
function workerBlob(): Promise<Blob> {
  blob ??= (async () => {
    const { workerCode, wasmBase64 } = await import("./embedded");
    if (!workerCode) throw new Error("brookmd is running from source, which has no embedded worker");
    return new Blob([`var BROOK_WASM="${await wasmBase64()}";\n`, workerCode], { type: "text/javascript" });
  })().catch((e) => {
    // Try again next time. That helps where a repeated import() asks for a failed
    // file again; Chromium's own does not until the page is reloaded.
    blob = null;
    throw e;
  });
  return blob;
}

/** Start the embedded worker, or parse on this thread where there is no `Worker`.
 *  `cause` is why the packaged worker file did not start; null if it never tried. */
export async function startFallbackWorker(cause: string | null): Promise<WorkerLike> {
  if (typeof Worker === "undefined") {
    if (typeof process !== "undefined" && process.env.NODE_ENV !== "production") {
      warnOnce(
        "in-process",
        "brookmd: there is no Web Worker here, so markdown is parsed on this thread. That is fine in tests; " +
          "import createInProcessPool from brookmd/in-process to ask for it explicitly.",
      );
    }
    const { createInProcessWorker } = await import("./in-process-worker");
    return createInProcessWorker();
  }
  const url = URL.createObjectURL(await workerBlob());
  const release = () => URL.revokeObjectURL(url);
  let worker: Worker;
  try {
    worker = new Worker(url);
  } catch (e) {
    release();
    throw e;
  }
  // Only once the script has run or failed: revoking earlier can cancel the load.
  worker.addEventListener("message", release, { once: true });
  worker.addEventListener("error", release, { once: true });
  // Vite pre-bundles only in dev, and leaves `typeof process` in place on a page
  // that has no `process`. So the hint is its own proof of dev; the usual gate
  // alone would hide it from exactly the people it is for.
  const hint = viteHint();
  if (cause !== null && (hint !== "" || (typeof process !== "undefined" && process.env.NODE_ENV !== "production"))) {
    warnOnce(
      "worker-fallback",
      `brookmd: the worker file did not start (${cause || "it could not be loaded"}), so the copy embedded in ` +
        `the package is used. Output is the same; the page downloads about 130 KB more.${hint}`,
    );
  }
  return worker as unknown as WorkerLike;
}

/** The error to report when the embedded worker could not start either. */
export function explainFailure(cause: string | null, fallbackCause: string): string {
  // A blob: script cannot be missing, so an error without a message is the
  // browser refusing it, which it reports without saying why.
  const refused = fallbackCause === "" || /Content.Security.Policy|unsafe-eval|SecurityError/i.test(fallbackCause);
  return (
    (cause === null ? "" : `${cause || "the worker file could not be loaded"}; `) +
    `the copy embedded in the package failed${cause === null ? "" : " too"}: ${fallbackCause || "the browser refused it"}.` +
    (refused
      ? " If the page sets a Content-Security-Policy, it needs `script-src 'wasm-unsafe-eval'` and, for the" +
        " embedded worker, `worker-src blob:`. To run without any worker, use createInProcessPool from brookmd/in-process."
      : "") +
    viteHint()
  );
}

/** Vite's dependency pre-bundling moves brookmd away from its worker file. */
function viteHint(): string {
  // A stack trace is the one place that shows where this module was served from
  // without `import.meta.url`, which some bundlers replace with a build path.
  return /\/\.vite\//.test(new Error().stack ?? "")
    ? ' Vite pre-bundled brookmd: add `optimizeDeps: { exclude: ["brookmd"] }` to vite.config.'
    : "";
}
