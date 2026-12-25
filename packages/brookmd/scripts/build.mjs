// packages/brookmd/scripts/build.mjs
//
// Structure-preserving compiled-dist build for brookmd.
//
// Why this shape (NOT a single inlined bundle): brookmd's core design relies on
// the CONSUMER's bundler re-emitting the Web Worker + the .wasm asset from the
// web-standard `new Worker(new URL("./worker.js", import.meta.url))` and
// `new URL("./wasm/...wasm", import.meta.url)` references. So dist/ mirrors src/
// 1:1 as ESM .js + .d.ts, the worker stays a standalone dist/worker.js, and the
// wasm binary + glue + styles.css are copied verbatim. The published package is
// pre-compiled JS instead of raw .ts/.tsx (Socket "unusual packaging" fix) while
// keeping every downstream resolution identical to the raw-source behaviour.
//
// Two generated files are the exception, both for pages where that worker file
// cannot start: dist/embedded.js (the worker as a string, imported on demand) and
// dist/standalone.js (everything in one file, for a <script> tag). See step 7.
//
// Three steps plain tsc/esbuild SILENTLY OMIT — each a hard downstream break if
// skipped (see test/consumer-smoke):
//   1. rewrite the lone `./worker.ts` -> `./worker.js` URL literal in client.js
//   2. add explicit `.js` to every relative import/export specifier in .js + .d.ts
//      (Node native-ESM has no extension probing; nodenext type-resolution needs it)
//   3. copy src/wasm/* (incl. the 179 KB .wasm + the hand-written glue, which tsc
//      ignores because allowJs is off) and styles.css into dist
//
// Run: `node scripts/build.mjs` (paths anchored to this file). Requires esbuild
// (^0.28) + typescript (^5.6) — both hoisted in the bun workspace.

import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import {
  cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = path.join(pkgRoot, "src");
const distDir = path.join(pkgRoot, "dist");

// --------------------------------------------------------------------------
// 0. clean
rmSync(distDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });

// --------------------------------------------------------------------------
// 1. enumerate entries: every src/**/*.ts(x) EXCEPT *.d.ts and the wasm/ dir
//    (wasm/*.js is hand-written glue copied verbatim; it has no .ts entries).
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (path.relative(srcDir, full) === "wasm") continue; // copied as-is
      walk(full, out);
    } else if (/\.tsx?$/.test(name) && !/\.d\.ts$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}
const entryPoints = walk(srcDir);

// --------------------------------------------------------------------------
// 2. transpile per-file (NO bundle) -> dist, preserving structure via outbase.
//    bundle:false => esbuild does NOT resolve/inline imports, so frameworks
//    (react/vue/svelte/solid-js, react/jsx-runtime) and ./wasm/* + node:* stay
//    external for free, and worker.ts emits as its own standalone dist/worker.js.
await build({
  entryPoints,
  outbase: srcDir,
  outdir: distDir,
  bundle: false,
  format: "esm",
  platform: "neutral",
  target: "es2022",
  jsx: "automatic",        // react.tsx + renderers/*.tsx -> react/jsx-runtime (external)
  jsxImportSource: "react",
  loader: { ".ts": "ts", ".tsx": "tsx" },
  logLevel: "info",
});

// --------------------------------------------------------------------------
// 3. copy assets verbatim: wasm dir (glue + .wasm + .d.ts) and styles.css.
cpSync(path.join(srcDir, "wasm"), path.join(distDir, "wasm"), { recursive: true });
cpSync(path.join(srcDir, "styles.css"), path.join(distDir, "styles.css"));

// The same .wasm as a base64 module, for runtimes that can reach it neither on
// disk nor by URL (initBrook in a bundled server). Only ever imported dynamically.
const wasmB64 = readFileSync(path.join(distDir, "wasm/brook_md_core_bg.wasm")).toString("base64");
writeFileSync(path.join(distDir, "wasm/brook_md_core_inline.js"), `export default "${wasmB64}";\n`);
writeFileSync(
  path.join(distDir, "wasm/brook_md_core_inline.d.ts"),
  "/** The bytes of brook_md_core_bg.wasm, base64-encoded. */\ndeclare const wasm: string;\nexport default wasm;\n",
);

// --------------------------------------------------------------------------
// 4. emit .d.ts for every entry (incl .tsx) with tsc --emitDeclarationOnly.
//    Reuse the project tsconfig, flip emit on, silence style-only lints so a
//    dist build never blocks on noUnusedLocals/Parameters.
const tscBin = require.resolve("typescript/bin/tsc");
const tscArgs = [
  tscBin,
  "-p", path.join(pkgRoot, "tsconfig.json"),
  "--noEmit", "false",
  "--declaration",
  "--emitDeclarationOnly",
  "--rootDir", srcDir,
  "--outDir", distDir,
  "--noUnusedLocals", "false",
  "--noUnusedParameters", "false",
];
const tsc = spawnSync(process.execPath, tscArgs, { stdio: "inherit", cwd: pkgRoot });
if (tsc.status !== 0) {
  throw new Error(`tsc declaration emit failed (exit ${tsc.status})`);
}

// --------------------------------------------------------------------------
// 5. post-process: add explicit .js to relative import specifiers in .js + .d.ts,
//    and rewrite the worker URL string in client.js.
// Known real extensions we must NOT append .js to. Crucially this is an explicit
// allowlist, NOT "the basename contains a dot" — a relative module named e.g.
// "./types.v2" has a dotted basename but is NOT extensioned and DOES need ".js".
const KNOWN_EXT = /\.(js|mjs|cjs|css|wasm|json|node)$/;
function addJsExt(spec) {
  if (!/^\.\.?\//.test(spec)) return spec;            // bare/builtin: untouched
  const last = spec.split("/").pop();
  if (KNOWN_EXT.test(last)) return spec;              // already a real asset/module ext
  return spec + ".js";
}
function rewriteSpecifiers(code) {
  // a) `from "..."` (import ... from, export ... from, export * from)
  code = code.replace(
    /(\bfrom\s*)(["'])(\.\.?\/[^"']+)\2/g,
    (_m, kw, q, spec) => kw + q + addJsExt(spec) + q,
  );
  // b) side-effect `import "..."` and dynamic `import("...")`
  code = code.replace(
    /(\bimport\s*\(?\s*)(["'])(\.\.?\/[^"']+)\2/g,
    (_m, kw, q, spec) => kw + q + addJsExt(spec) + q,
  );
  return code;
}
function processTree(dir) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (path.relative(distDir, full) === "wasm") continue; // glue is verbatim
      processTree(full);
    } else if (/\.js$/.test(name) || /\.d\.ts$/.test(name)) {
      writeFileSync(full, rewriteSpecifiers(readFileSync(full, "utf8")));
    }
  }
}
processTree(distDir);

// worker URL rewrite (asset-urls.js only): ./worker.ts -> ./worker.js. The literal
// `new URL("./worker.ts", import.meta.url)` lives in asset-urls.ts (workerUrl());
// dev/Vite resolve ./worker.ts from src, but the dist must point at ./worker.js.
const assetUrlsPath = path.join(distDir, "asset-urls.js");
let assetUrls = readFileSync(assetUrlsPath, "utf8");
const workerRe = /(new URL\(\s*["'])\.\/worker\.ts(["'])/g;
const hits = (assetUrls.match(workerRe) || []).length;
if (hits !== 1) {
  throw new Error(`asset-urls.js: expected exactly 1 './worker.ts' URL, found ${hits}`);
}
assetUrls = assetUrls.replace(workerRe, "$1./worker.js$2");
writeFileSync(assetUrlsPath, assetUrls);

// --------------------------------------------------------------------------
// 6. assert the dist contract.
function assert(cond, msg) { if (!cond) throw new Error("build assert: " + msg); }
const read = (p) => readFileSync(path.join(distDir, p), "utf8");
assert(statSync(path.join(distDir, "worker.js")).isFile(), "dist/worker.js missing");
assert(statSync(path.join(distDir, "wasm/brook_md_core_bg.wasm")).isFile(), "wasm binary missing");
assert(statSync(path.join(distDir, "wasm/brook_md_core.js")).isFile(), "wasm glue missing");
assert(statSync(path.join(distDir, "styles.css")).isFile(), "styles.css missing");
assert(statSync(path.join(distDir, "index.d.ts")).isFile(), "index.d.ts missing");
assert(statSync(path.join(distDir, "client.d.ts")).isFile(), "client.d.ts missing");
assert(
  read("asset-urls.js").includes('new URL("./worker.js"') ||
  read("asset-urls.js").includes("new URL('./worker.js'"),
  "worker URL not rewritten to ./worker.js in asset-urls.js",
);
assert(!/new URL\(\s*["']\.\/worker\.ts/.test(read("asset-urls.js")), "stale ./worker.ts in asset-urls.js");
assert(read("worker.js").includes("./wasm/brook_md_core_bg.wasm"), "worker wasm ref lost");

// The React Native asset-URL shim. Metro resolves asset-urls.native.js for RN
// bundles; it MUST exist and MUST contain no `import.meta` (Hermes rejects that
// syntax at bytecode-compile time even in dead code — the whole point of the
// shim). client.js must import ./asset-urls EXTENSIONLESS so Metro's platform
// resolution fires (an explicit `.js` resolves straight to asset-urls.js).
assert(statSync(path.join(distDir, "asset-urls.native.js")).isFile(), "dist/asset-urls.native.js missing");
assert(!read("asset-urls.native.js").includes("import.meta"), "asset-urls.native.js must not contain import.meta");
assert(/\bfrom\s*["']\.\/asset-urls\.js["']/.test(read("client.js")),
  "client.js must import ./asset-urls.js (Metro redirects it to asset-urls.native.js via the package's react-native field)");
// The Metro redirect that swaps asset-urls.js -> asset-urls.native.js for RN.
// Without it, RN bundles keep import.meta (Hermes rejects it). Web/Node ignore the
// react-native field, so they load the real asset-urls.js.
const pkgJson = JSON.parse(read("../package.json"));
assert(
  pkgJson["react-native"]?.["./dist/asset-urls.js"] === "./dist/asset-urls.native.js",
  'package.json "react-native" must map "./dist/asset-urls.js" -> "./dist/asset-urls.native.js"',
);
// no extensionless relative specifier should survive in the entry barrel:
assert(!/\bfrom\s*["']\.\/(client|react|hi|html-to-react)["']/.test(read("index.js")),
  "index.js still has an extensionless relative import");

// brookmd/server is the documented React-FREE entry — a non-React consumer must
// be able to import renderToString/parseToBlocks/initBrook without react installed.
// An eager `react` import here (directly, or transitively via ./react.js /
// ./html-to-react.js) would break that, so fail the build if one reappears. The
// React server component lives in dist/server-react.js (brookmd/server/react).
assert(statSync(path.join(distDir, "server.js")).isFile(), "dist/server.js missing");
assert(statSync(path.join(distDir, "server-react.js")).isFile(), "dist/server-react.js missing");
const serverJs = read("server.js");
assert(!/\bfrom\s*["']react(\/|["'])/.test(serverJs), "dist/server.js imports react (must stay React-free)");
assert(!/\bfrom\s*["']\.\/(react|html-to-react)\.js["']/.test(serverJs),
  "dist/server.js imports ./react or ./html-to-react (pulls react transitively — must stay React-free)");
assert(/\bfrom\s*["']react["']/.test(read("server-react.js")), "dist/server-react.js should import react");

// brookmd/react is a client module (hooks, a class error boundary); without the
// directive as its FIRST statement a framework loads it into the server graph.
for (const file of ["react.js", "enhance-react.js"]) {
  assert(/^["']use client["'];/.test(read(file)), `dist/${file} must start with "use client"`);
}

// brookmd/enhance serves every framework, and bundles no typesetter.
assert(!/\b(from|import)\b\s*\(?\s*["']/.test(read("enhance.js")), "dist/enhance.js must import nothing");

assert(/^["']use client["'];/.test(read("stream-react.js")), 'dist/stream-react.js must start with "use client"');

// The event-stream decoder is only for apps that receive one: client.js must load it
// on demand, and it must bring nothing but the warning helper along.
assert(/\bimport\(\s*["']\.\/sse\.js["']\s*\)/.test(read("client.js")), "client.js must import ./sse.js dynamically");
assert(!/\bfrom\s*["']\.\/(sse|stream)\.js["']/.test(read("client.js") + read("index.js") + read("react.js")),
  "a main entry statically imports the event-stream decoder");

// brookmd/server/react must load under React's `react-server` condition, whose
// build has no hooks and no Component. Importing one of those fails at module
// load even if it is never called, so walk everything the entry reaches.
{
  const seen = new Set();
  const queue = ["server-react.js"];
  while (queue.length > 0) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    assert(file !== "react.js", "dist/server-react.js reaches the client module react.js");
    const code = read(file);
    assert(!/^\s*["']use client["']/.test(code), `dist/server-react.js reaches a client module: ${file}`);
    for (const [, names] of code.matchAll(/\bimport\s+([^;]*?)\s*from\s*["']react["']/g)) {
      const bad = names.match(/\b(use[A-Z]\w*|(?:Pure)?Component|createContext)\b|\*/);
      assert(!bad, `${file} (reached from server-react.js) imports ${bad?.[0]} from react`);
    }
    for (const [, spec] of code.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.\.?\/[^"']+\.js)["']/g)) {
      queue.push(path.posix.normalize(path.posix.join(path.posix.dirname(file), spec)));
    }
  }
}

// FAIL-LOUD coverage for the regex-vs-parser gaps (the post-process is the only
// thing standing between source and a broken Node-ESM dist). Re-scan the FINAL
// dist and throw on anything the rewriter could have silently missed:
//   (1) a quoted relative specifier left without a known extension, and
//   (2) a relative dynamic import() with a template/computed arg we cannot fix.
function scanTree(dir, visit) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (path.relative(distDir, full) === "wasm") continue; // verbatim glue
      scanTree(full, visit);
    } else if (/\.js$/.test(name) || /\.d\.ts$/.test(name)) {
      visit(full, readFileSync(full, "utf8"));
    }
  }
}
const specRe = /(?:\bfrom\s*|\bimport\s*\(?\s*)(["'])(\.\.?\/[^"']+)\1/g;
const staticInlineRe = /\bfrom\s*["'][^"']*brook_md_core_inline\.js["']|\bimport\s*["'][^"']*brook_md_core_inline\.js["']/;
const templateImportRe = /\bimport\s*\(\s*`[^`]*\.\.?\//; // relative path inside a template literal
scanTree(distDir, (file, code) => {
  let m;
  while ((m = specRe.exec(code))) {
    const spec = m[2];
    const last = spec.split("/").pop();
    assert(KNOWN_EXT.test(last),
      `extensionless relative specifier ${JSON.stringify(spec)} in ${path.relative(distDir, file)}`);
  }
  assert(!staticInlineRe.test(code),
    `${path.relative(distDir, file)} statically imports the embedded WASM (must stay a dynamic import)`);
  assert(!templateImportRe.test(code),
    `unfixable relative template-literal dynamic import in ${path.relative(distDir, file)} (add an explicit ./x.js literal)`);
});

// --------------------------------------------------------------------------
// 7. the self-contained variants. Last, so the regex passes and scans above never
//    see bundled code inside a string.
const bundle = async (options) =>
  (await build({ bundle: true, write: false, target: "es2022", logLevel: "warning", ...options })).outputFiles[0].text;

// The worker as a classic script. Whitespace and comments go; names stay readable.
const workerCode = await bundle({
  entryPoints: [path.join(srcDir, "worker-inline.ts")],
  format: "iife",
  minifyWhitespace: true,
  minifySyntax: true,
  legalComments: "none",
  // A classic script may not contain import.meta. The glue only uses it to find a
  // .wasm it was not given, and this worker always gives it one.
  define: { "import.meta.url": '""' },
});
assert(!/\bimport\b/.test(workerCode), "the embedded worker still imports something");
writeFileSync(
  path.join(distDir, "embedded.js"),
  `// Generated by scripts/build.mjs from src/worker-inline.ts. Loaded on demand only.
export const workerCode = ${JSON.stringify(workerCode)};
export const wasmBase64 = () => import("./wasm/brook_md_core_inline.js").then((m) => m.default);
`,
);
// Only an input to the string above.
for (const file of ["worker-inline.js", "worker-inline.d.ts"]) rmSync(path.join(distDir, file));

const standalone = await bundle({
  entryPoints: [path.join(distDir, "standalone.js")],
  format: "esm",
  minify: true,
  legalComments: "none",
  // No bundler and no `process` on such a page, so settle the dev-only branches here.
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [
    {
      name: "standalone-asset-urls",
      setup(b) {
        b.onResolve({ filter: /\/asset-urls\.js$/ }, () => ({ path: path.join(distDir, "asset-urls.standalone.js") }));
      },
    },
  ],
});
assert(!/new URL\(\s*["']\.\/worker/.test(standalone), "dist/standalone.js still asks for a separate worker file");
assert(!/\b(?:import|from)\s*\(?\s*["']/.test(standalone), "dist/standalone.js is not self-contained");
writeFileSync(path.join(distDir, "standalone.js"), standalone);
// Only an input to the bundle above.
for (const file of ["asset-urls.standalone.js", "asset-urls.standalone.d.ts"]) rmSync(path.join(distDir, file));

// Everything embedded must stay behind a dynamic import in the normal entries: a
// bundled app downloads it only when its worker file cannot start.
{
  const seen = new Set();
  const queue = ["index.js", "react.js", "element.js", "vue.js", "svelte.js", "solid.js"];
  while (queue.length > 0) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const [, spec] of read(file).matchAll(/(?:\bfrom\s*|\bimport\s*)["'](\.\.?\/[^"']+\.js)["']/g)) {
      queue.push(path.posix.normalize(path.posix.join(path.posix.dirname(file), spec)));
    }
  }
  for (const lazy of ["reveal.js", "worker-fallback.js", "in-process-worker.js", "embedded.js", "wasm/brook_md_core.js"]) {
    assert(!seen.has(lazy), `a main entry statically imports ${lazy}`);
  }
  // Nor may the fallback reach Node builtins (brookmd/server does): webpack refuses
  // a `node:` import in a browser build even behind a dynamic import.
  for (const file of ["worker-fallback.js", "in-process-worker.js", "worker-shell.js", "embedded.js", "asset-urls.js", "resilient-worker.js"]) {
    assert(!/["'](?:node:|\.\/server)/.test(read(file)), `${file} would pull Node builtins into browser bundles`);
  }
}
console.log("brookmd dist build OK ->", distDir);
