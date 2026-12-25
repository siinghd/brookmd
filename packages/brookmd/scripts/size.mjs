// packages/brookmd/scripts/size.mjs
//
// What each entry costs a page, and a budget so that growth is a decision.
//
//   node scripts/size.mjs           measure dist/ and fail if anything grew by more
//                                   than TOLERANCE over size-budget.json, or if an
//                                   entry or the README table is missing from it
//   node scripts/size.mjs --write   accept the current sizes: rewrite the budget and
//                                   the table in README.md
//
// Run it after `node scripts/build.mjs`. An entry is bundled the way an app would do
// it (minified, production, the framework left out). Its size is what loads up
// front; what it can import later is listed on rows of its own.

import { build } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, gzipSync } from "node:zlib";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUDGET = path.join(root, "size-budget.json");
const README = path.join(root, "README.md");
/** Compilers and zlib versions differ a little between machines. */
const TOLERANCE = 0.03;
/** …and a few bytes on a tiny entry are not a regression. */
const SLACK_BYTES = 64;

const measure = (bytes) => ({ gzip: gzipSync(bytes, { level: 9 }).length, brotli: brotliCompressSync(bytes).length });

/** The bytes a page loads before it runs `file`: its chunk and every static import. */
async function upFront(file) {
  const { outputFiles, metafile } = await build({
    entryPoints: [path.join(root, "dist", file)],
    bundle: true,
    splitting: true,
    minify: true,
    write: false,
    metafile: true,
    format: "esm",
    target: "es2022",
    outdir: path.join(root, ".size"),
    absWorkingDir: root,
    define: { "process.env.NODE_ENV": '"production"' },
    external: ["react", "react/*", "vue", "svelte", "svelte/*", "solid-js", "solid-js/*", "node:*"],
    logLevel: "warning",
  });
  const contents = new Map(outputFiles.map((f) => [path.relative(root, f.path), f.contents]));
  const seen = new Set();
  const visit = (name) => {
    if (seen.has(name)) return;
    seen.add(name);
    for (const i of metafile.outputs[name].imports) if (!i.external && i.kind === "import-statement") visit(i.path);
  };
  visit(Object.keys(metafile.outputs).find((o) => metafile.outputs[o].entryPoint === `dist/${file}`));
  return Buffer.concat([...seen].map((name) => contents.get(name)));
}

export async function sizes() {
  const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  const out = {};
  for (const [subpath, target] of Object.entries(pkg.exports)) {
    const name = path.posix.join("brookmd", subpath);
    if (typeof target === "string") {
      if (target.endsWith(".css")) out[name] = measure(readFileSync(path.join(root, target)));
      continue;
    }
    // Already bundled, and nothing else goes with it.
    const bytes = subpath === "./standalone" ? readFileSync(path.join(root, target.import)) : await upFront(path.basename(target.import));
    // The types-only entries.
    if (bytes.length > 0) out[name] = measure(bytes);
  }
  out["worker file"] = measure(await upFront("worker.js"));
  out["WASM parser"] = measure(readFileSync(path.join(root, "dist/wasm/brook_md_core_bg.wasm")));
  out["event-stream decoder, on demand"] = measure(await upFront("sse.js"));
  out["`reveal` animation, on demand"] = measure(await upFront("reveal.js"));
  // The files of the embedded copy, compressed one by one, as they are requested.
  const embedded = [];
  for (const file of ["worker-fallback.js", "embedded.js", "wasm/brook_md_core_inline.js"]) embedded.push(measure(await upFront(file)));
  out["embedded copy, only if the worker file cannot start"] = {
    gzip: embedded.reduce((n, s) => n + s.gzip, 0),
    brotli: embedded.reduce((n, s) => n + s.brotli, 0),
  };
  return out;
}

const kB = (bytes) => `${(bytes / 1000).toFixed(1)} kB`;
const START = "<!-- sizes:start (scripts/size.mjs --write) -->";
const END = "<!-- sizes:end -->";

/** The README's table, from the budget and not from a measurement, so that every
 *  machine agrees on it. */
export function table(budget) {
  const rows = Object.entries(budget).map(
    ([name, s]) => `| ${name.startsWith("brookmd") ? `\`${name}\`` : name} | ${kB(s.gzip)} | ${kB(s.brotli)} |`,
  );
  return [START, "| | gzip | brotli |", "|---|---|---|", ...rows, END].join("\n");
}

export function readmeTable(readme) {
  const from = readme.indexOf(START);
  const to = readme.indexOf(END);
  if (from < 0 || to < 0) throw new Error(`README.md has no ${START} … ${END} section`);
  return readme.slice(from, to + END.length);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const now = await sizes();
  if (process.argv.includes("--write")) {
    writeFileSync(BUDGET, JSON.stringify(now, null, 2) + "\n");
    const readme = readFileSync(README, "utf8");
    writeFileSync(README, readme.replace(readmeTable(readme), () => table(now)));
  }
  const budget = JSON.parse(readFileSync(BUDGET, "utf8"));
  const problems = [];
  for (const [name, size] of Object.entries(now)) {
    const was = budget[name];
    console.log(`${name.padEnd(52)} ${kB(size.gzip).padStart(10)} gzip ${kB(size.brotli).padStart(10)} brotli`);
    if (!was) {
      problems.push(`${name} is not in size-budget.json`);
      continue;
    }
    for (const how of ["gzip", "brotli"]) {
      const limit = Math.round(was[how] * (1 + TOLERANCE)) + SLACK_BYTES;
      if (size[how] > limit) problems.push(`${name} is ${size[how]} bytes with ${how}; the budget allows ${limit}`);
    }
  }
  for (const name of Object.keys(budget)) if (!(name in now)) problems.push(`${name} is in size-budget.json but not in the package`);
  if (readmeTable(readFileSync(README, "utf8")) !== table(budget)) problems.push("the size table in README.md does not match size-budget.json");
  if (problems.length > 0) {
    console.error(`\n${problems.join("\n")}\n\nIf this is intended, run \`node scripts/size.mjs --write\` and commit the result.`);
    process.exit(1);
  }
}
