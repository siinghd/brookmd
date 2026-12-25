// Inspect a downstream Vite build's output and prove brookmd's worker + wasm
// graph survived as SEPARATE, non-inlined artifacts. Pass the output dir as argv[2]
// (run.sh points it at web/dist-brook, the real consumer build of brook-entry.ts
// against the BUILT brookmd dist).
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

const dist = process.argv[2];
if (!dist) { console.error("usage: node assert-vite-output.mjs <vite-output-dir>"); process.exit(2); }

async function walk(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p)));
    else out.push(p);
  }
  return out;
}

const files = await walk(dist);
const js = files.filter((f) => f.endsWith(".js"));
const wasm = files.filter((f) => f.endsWith(".wasm"));
const contents = new Map();
for (const f of js) contents.set(f, await readFile(f, "utf8"));

let failed = false;
const fail = (m) => { failed = true; console.error("FAIL:", m); };
const ok = (m) => console.log("ok  -", m);
const base = (f) => path.basename(f);

// 1) a real .wasm asset was emitted.
wasm.length >= 1 ? ok(`wasm asset emitted: ${wasm.map(base).join(", ")}`)
                 : fail("no .wasm file in output (it was inlined or dropped)");

// 2) wasm is NOT base64-inlined into any chunk a page loads. The package carries a
//    copy for pages where the worker file cannot start; it must stay in a chunk of
//    its own, reached only through dynamic imports.
const importedBy = (name) => [...contents].filter(([, s]) => new RegExp(`from\\s*["']\\./${name}|\\bimport\\s*["']\\./${name}`).test(s));
const lazyOnly = (f) => importedBy(base(f).replaceAll(".", "\\.")).length === 0 && base(f) !== "brookmd.js";
let inlined = false;
for (const s of contents.values())
  if (s.includes("application/wasm;base64") || s.includes("data:application/wasm")) inlined = true;
const embedded = [...contents.keys()].filter((f) => contents.get(f).includes("AGFzbQ")); // "\0asm" in base64
if (embedded.length > 1 || !embedded.every(lazyOnly)) inlined = true;
inlined ? fail("wasm was base64-inlined into a JS chunk") : ok(`wasm not base64-inlined (embedded copy on demand: ${embedded.map(base).join(", ") || "none"})`);

// 3) >=2 JS chunks: the worker is its own module graph, split from the entry.
js.length >= 2 ? ok(`${js.length} JS chunks emitted`) : fail(`expected >=2 JS chunks, got ${js.length}`);

// 4) a dedicated worker/wasm-glue chunk exists (carries wasm-bindgen markers).
const glue = [...contents].filter(([, s]) => s.includes("__wbindgen") || s.includes("brook_md_core_bg"));
glue.length >= 1 ? ok(`wasm-bindgen glue chunk: ${glue.map(([f]) => base(f)).join(", ")}`)
                 : fail("no chunk references the wasm-bindgen glue — worker graph missing");

// 5) the entry spawns a real Worker from a URL. The Blob worker exists only in the
//    on-demand fallback chunk: were it the default, every page would download the
//    base64 copy instead of streaming the .wasm.
let spawns = false, blob = false;
for (const [f, s] of contents) {
  if (/new\s+Worker\s*\(\s*new\s+URL\s*\(/.test(s)) spawns = true;
  if (s.includes("createObjectURL") && /new\s+Worker/.test(s) && !lazyOnly(f)) blob = true;
}
spawns ? ok("code spawns new Worker(new URL(...))") : fail("no `new Worker(new URL(` in output");
blob ? fail("worker inlined as Blob/createObjectURL outside the on-demand fallback")
     : ok("worker spawned from a URL; Blob worker only in the on-demand fallback");

if (failed) { console.error("\nconsumer dist assertions FAILED"); process.exit(1); }
console.log("\nALL consumer Vite-output assertions passed (separate worker chunk + non-inlined wasm)");
