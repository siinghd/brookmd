import { test, expect, beforeAll, afterAll } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";

// How `initBrook()` finds the WASM once a bundler has been over the package.
// `import.meta.url` is a file: URL when running from source, so each case
// bundles brookmd/server with a different one and runs it in a fresh Node
// process (readiness is module state, and the globals differ per case).

const wasmPath = join(import.meta.dir, "..", "src", "wasm", "brook_md_core_bg.wasm");
const haveWasm = existsSync(wasmPath);

let dir = "";
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "brook-init-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Bundle src/server.tsx as if served from `metaUrl`, with `embedded` standing
 *  in for the module scripts/build.mjs generates, then run `body` against it. */
async function run(name: string, metaUrl: string, prelude: string, embedded: string, body: string) {
  const out = await build({
    stdin: {
      contents: `import * as server from ${JSON.stringify(join(import.meta.dir, "..", "src", "server.tsx"))};\n${body}`,
      resolveDir: import.meta.dir,
      loader: "ts",
    },
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    define: { "import.meta.url": JSON.stringify(metaUrl) },
    banner: { js: prelude },
    plugins: [
      {
        name: "embedded-wasm",
        setup(b) {
          b.onResolve({ filter: /brook_md_core_inline\.js$/ }, () => ({ path: "inline", namespace: "embedded" }));
          b.onLoad({ filter: /.*/, namespace: "embedded" }, () => ({
            contents: `export default ${JSON.stringify(embedded)};`,
          }));
        },
      },
    ],
  });
  const file = join(dir, `${name}.mjs`);
  writeFileSync(file, out.outputFiles[0].text);
  const proc = Bun.spawn(["node", file], { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { code: await proc.exited, stdout: stdout.trim(), stderr };
}

const NO_NETWORK = `globalThis.fetch = () => { throw new Error("network access"); };`;
const RENDER = `await server.initBrook(); console.log(server.renderToString("**hi**").trim());`;
const wasmB64 = haveWasm ? readFileSync(wasmPath).toString("base64") : "";

test.skipIf(!haveWasm)("bundled server: a non-file: module URL uses the embedded WASM, with no network", async () => {
  const r = await run("http", "https://app.test/_next/server/page.js", NO_NETWORK, wasmB64, RENDER);
  expect([r.code, r.stdout, r.stderr]).toEqual([0, "<p><strong>hi</strong></p>", ""]);
});

test.skipIf(!haveWasm)("bundled server: a file: URL with no .wasm beside it falls back to the embedded copy", async () => {
  const r = await run("missing", "file:///nowhere/chunks/page.js", NO_NETWORK, wasmB64, RENDER);
  expect([r.code, r.stdout, r.stderr]).toEqual([0, "<p><strong>hi</strong></p>", ""]);
});

test.skipIf(!haveWasm)("bundled server: an unusable module URL (new URL throws) is survivable", async () => {
  const r = await run("relative", "/_next/static/chunks/page.js", NO_NETWORK, wasmB64, RENDER);
  expect([r.code, r.stdout, r.stderr]).toEqual([0, "<p><strong>hi</strong></p>", ""]);
});

test("a runtime that cannot use the embedded copy is told about initBrook({ wasm })", async () => {
  const r = await run(
    "refuses",
    "https://app.test/page.js",
    NO_NETWORK,
    "AAAA", // not WASM: stands in for a runtime that refuses to compile bytes
    `await server.initBrook().catch((e) => console.log(e.message)); console.log(server.isBrookReady());`,
  );
  expect(r.stdout).toContain("initBrook({ wasm })");
  expect(r.stdout.endsWith("false")).toBe(true);
});

test("a runtime that looks like a web worker but has no asset URL is told the same", async () => {
  // workerd (Cloudflare Workers) exposes WorkerGlobalScope and gives modules no
  // usable import.meta.url, so the failure comes from `new URL`, not the embed.
  const r = await run(
    "workerd",
    "",
    `globalThis.WorkerGlobalScope = class {};\n${NO_NETWORK}`,
    "",
    `await server.initBrook().catch((e) => console.log(e.message, "| cause:", e.cause instanceof Error)); console.log(server.isBrookReady());`,
  );
  expect(r.stdout).toContain("initBrook({ wasm })");
  expect(r.stdout).toContain("| cause: true");
  expect(r.stdout.endsWith("false")).toBe(true);
});

test.skipIf(!haveWasm)("in a page the asset URL is still fetched, and the embedded copy is not used", async () => {
  const prelude = `import { readFileSync } from "node:fs";
globalThis.window = globalThis;
globalThis.fetch = async (u) => {
  console.log(String(u));
  return new Response(readFileSync(${JSON.stringify(wasmPath)}), { headers: { "content-type": "application/wasm" } });
};`;
  const r = await run("page", "https://app.test/assets/app.js", prelude, "", RENDER);
  expect([r.code, r.stdout]).toEqual([
    0,
    "https://app.test/assets/wasm/brook_md_core_bg.wasm\n<p><strong>hi</strong></p>",
  ]);
});

test.skipIf(!haveWasm)("in a page, a slow initBrook() does not replace the WASM under an in-process pool", async () => {
  // One bundle, so both use one copy of the WASM glue, as they would in an app.
  const out = await build({
    stdin: {
      contents: `import { initBrook, renderToString } from "../src/server.tsx";
import { BrookClient } from "../src/client.ts";
import { createInProcessPool } from "../src/in-process.ts";
const slow = initBrook();
// Depending on what the parser finds in the wrong memory, it traps or loses text.
// recovery would hide the first.
const client = new BrookClient({ pool: createInProcessPool(), recovery: false });
const text = "# T\\n\\npara more\\n\\n- a\\n- b\\n\\nend";
globalThis.parsed = new Promise((r) => client.subscribe(r));
client.append(text.slice(0, 9));
await slow;
client.append(text.slice(9));
client.finalize();
await client.whenReady();
await new Promise((r) => setTimeout(r, 20));
console.log(client.getSnapshot().map((b) => b.html).join("").replace(/\\s*\\n\\s*/g, ""));
console.log(renderToString("**hi**").trim());`,
      resolveDir: import.meta.dir,
      loader: "ts",
    },
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    define: { "import.meta.url": JSON.stringify("https://app.test/assets/app.js") },
    banner: {
      js: `import { readFileSync } from "node:fs";
globalThis.window = globalThis;
globalThis.fetch = async () => {
  // Until the pool has parsed something. In turn it cannot have yet, so not forever.
  await Promise.race([globalThis.parsed, new Promise((r) => setTimeout(r, 1500))]);
  return new Response(readFileSync(${JSON.stringify(wasmPath)}), { headers: { "content-type": "application/wasm" } });
};`,
    },
    plugins: [
      {
        name: "embedded",
        setup(b) {
          b.onResolve({ filter: /\/embedded$|_inline\.js$/ }, () => ({ path: "embedded", namespace: "stub" }));
          b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
            contents: `export const workerCode = ""; export const wasmBase64 = async () => ${JSON.stringify(wasmB64)};`,
          }));
        },
      },
    ],
  });
  const file = join(dir, "race.mjs");
  writeFileSync(file, out.outputFiles[0].text);
  const proc = Bun.spawn(["node", file], { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  expect([stderr, ...stdout.trim().split("\n")]).toEqual([
    "",
    "<h1>T</h1><p>para more</p><ul><li>a</li><li>b</li></ul><p>end</p>",
    "<p><strong>hi</strong></p>",
  ]);
});
