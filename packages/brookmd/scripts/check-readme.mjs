// packages/brookmd/scripts/check-readme.mjs
//
// Typechecks the README's examples: every ```ts / ```tsx block that follows a
// `<!-- typechecked -->` line. Each is a file of its own, checked against src/ with
// the agent skill examples' settings (and their stubs for katex and friends).
//
// Run: `node scripts/check-readme.mjs`

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const examples = path.resolve(root, "../../skills/brookmd/assets/examples");
const readme = readFileSync(path.join(root, "README.md"), "utf8");
const blocks = [...readme.matchAll(/^<!-- typechecked -->\n```(tsx?)\n([\s\S]*?)^```$/gm)];
const marked = readme.split("<!-- typechecked -->").length - 1;
if (blocks.length === 0 || blocks.length !== marked) {
  throw new Error(`${marked} blocks are marked as typechecked, but ${blocks.length} could be read`);
}

// Inside the package, so that imports resolve as they do for src/.
const dir = mkdtempSync(path.join(root, ".readme-check-"));
try {
  for (const [i, [whole, ext, code]] of blocks.entries()) {
    const line = readme.slice(0, readme.indexOf(whole)).split("\n").length;
    writeFileSync(path.join(dir, `block-${i + 1}-line-${line}.${ext}`), `${code}\nexport {};\n`);
  }
  writeFileSync(
    path.join(dir, "tsconfig.json"),
    JSON.stringify({ extends: path.join(examples, "tsconfig.json"), include: ["*.ts", "*.tsx", path.join(examples, "shims.d.ts")] }),
  );
  const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
  const { status } = spawnSync(process.execPath, [tsc, "-p", dir], { stdio: "inherit" });
  if (status !== 0) process.exitCode = 1;
  else console.log(`${blocks.length} README examples typecheck`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
