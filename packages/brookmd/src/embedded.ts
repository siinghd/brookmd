// What the package can start from without fetching a file of its own: the worker
// as a string, and the WASM as base64 (a separate module, shared with
// brookmd/server). Loaded on demand only: see worker-fallback.ts.
//
// This is the SOURCE-TREE version. scripts/build.mjs replaces dist/embedded.js
// with generated strings, so here there is no worker and the WASM is read off disk.

/** The bundled worker as a classic script, or "" when running from source. */
export const workerCode: string = "";

/** The bytes of brook_md_core_bg.wasm, base64-encoded. */
export async function wasmBase64(): Promise<string> {
  // @ts-ignore — no @types/node in this package; node:fs/promises is a builtin.
  const { readFile } = await import("node:fs/promises");
  return readFile(new URL("./wasm/brook_md_core_bg.wasm", import.meta.url), "base64");
}
