/**
 * Builds and runs every app in `examples/`, and the first two examples of the package
 * README, the way a user would: in a folder outside the repo, with brookmd installed
 * from an `npm pack` tarball.
 *
 * It installs the examples' other dependencies from npm, so it needs a network,
 * about 700 MB of temporary disk space and a few minutes. That, and dependencies
 * that are not pinned, are why CI does not run it.
 *
 * Run after `node packages/brookmd/scripts/build.mjs`:
 *
 *     node web/examples.smoke.mjs [html|readme|vite|next]…
 *     SCREENSHOTS=/some/dir node web/examples.smoke.mjs
 */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchChromium } from "./scripts/chromium.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PKG = path.join(REPO, "packages/brookmd");
const scratch = mkdtempSync(path.join(tmpdir(), "brook-examples-"));
const env = { ...process.env, NEXT_TELEMETRY_DISABLED: "1" };

const run = (cwd, cmd, ...args) => execFileSync(cmd, args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });

const tarball = path.join(scratch, run(PKG, "npm", "pack", "--silent", "--pack-destination", scratch).trim());

const freePort = () =>
  new Promise((resolve) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

/** Copy an example out of the repo and install it, with the tarball as brookmd. */
function install(name) {
  const dir = path.join(scratch, name);
  cpSync(path.join(REPO, "examples", name), dir, {
    recursive: true,
    filter: (from) => !/^(?:node_modules|\.next|dist)$/.test(path.basename(from)),
  });
  run(dir, "npm", "install", "--no-audit", "--no-fund", "--loglevel=error", tarball);
  return dir;
}

/** Run a server until `use` is done with it. */
async function serving(cwd, bin, args, use) {
  const port = await freePort();
  const url = `http://localhost:${port}/`;
  const child = spawn(path.join(cwd, "node_modules/.bin", bin), [...args, "--port", String(port)], {
    cwd,
    env,
    detached: true, // its own process group, so its workers stop with it
    stdio: ["ignore", "ignore", "inherit"],
  });
  try {
    for (let i = 0; ; i++) {
      const up = await fetch(url).then((r) => r.ok, () => false);
      if (up) break;
      if (child.exitCode !== null || i > 240) throw new Error(`${bin} ${args.join(" ")} did not start`);
      await new Promise((r) => setTimeout(r, 250));
    }
    await use(url);
  } finally {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      /* already gone */
    }
  }
}

const browser = await launchChromium();

/** `expected` matches the console messages that the case causes on purpose. */
async function withPage(label, use, expected) {
  const page = await browser.newPage({ viewport: { width: 760, height: 900 } });
  const problems = [];
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => (m.type() === "error" || m.type() === "warning") && problems.push(m.text()));
  const requests = [];
  page.on("request", (r) => requests.push(r.url()));
  try {
    await use(page, requests);
    assert.deepEqual(problems.filter((p) => !expected?.test(p)), [], `${label}: the console is not clean`);
  } finally {
    if (process.env.SCREENSHOTS) {
      mkdirSync(process.env.SCREENSHOTS, { recursive: true });
      await page.screenshot({ path: path.join(process.env.SCREENSHOTS, `${label}.png`), fullPage: true });
    }
    await page.close();
  }
  console.log("ok   -", label);
}

/** Fails unless something was on screen while the answer was still arriving. */
const streams = (page) => page.waitForSelector(".brook-md .brook-open", { timeout: 20_000 });
const settles = (page) =>
  page.waitForFunction(() => document.querySelector(".brook-md .brook-block") && !document.querySelector(".brook-md .brook-open, .brook-md .brook-streaming"), null, { timeout: 60_000 });
const css = (page, selector, property) =>
  page.locator(selector).first().evaluate((el, p) => getComputedStyle(el)[p], property);
const usesOwnWorker = (requests) => {
  assert.ok(requests.some((u) => /\.wasm/.test(u)), "the .wasm file was not requested");
  assert.ok(!requests.some((u) => /worker-fallback|_inline/.test(u)), "the embedded copy was used");
};

/** Open a page that names the CDN, and answer for the CDN from the tarball: the same
 *  files, from another origin. */
async function openWithCdn(page, html) {
  const dir = path.join(scratch, "cdn");
  if (!existsSync(dir)) {
    mkdirSync(dir);
    run(scratch, "tar", "-xzf", tarball, "-C", dir);
  }
  await page.route("https://cdn.jsdelivr.net/npm/brookmd/**", (route) => {
    const file = path.join(dir, "package/dist", new URL(route.request().url()).pathname.split("/dist/")[1]);
    const contentType = file.endsWith(".css") ? "text/css" : "text/javascript";
    return existsSync(file)
      ? route.fulfill({ path: file, contentType, headers: { "access-control-allow-origin": "*" } })
      : route.abort();
  });
  await page.route("http://example.test/", (route) => route.fulfill({ contentType: "text/html", body: html }));
  await page.goto("http://example.test/");
}

/** The first fenced block of a language in the package README. */
function readmeExample(lang) {
  const readme = readFileSync(path.join(PKG, "README.md"), "utf8");
  return readme.match(new RegExp(`^\`\`\`${lang}\\n([\\s\\S]*?)^\`\`\`$`, "m"))[1];
}

const CASES = {
  async html() {
    await withPage("html", async (page) => {
      await openWithCdn(page, readFileSync(path.join(REPO, "examples/html/index.html"), "utf8"));
      for (let i = 0; i < 2; i++) {
        await page.click("#ask:enabled");
        await streams(page);
        await page.waitForSelector("#ask:enabled", { timeout: 60_000 });
        await settles(page);
        assert.equal(await page.locator("brook-markdown h1").count(), 1);
        assert.equal(await page.locator("brook-markdown tbody tr").count(), 2);
      }
      assert.equal(await css(page, "brook-markdown ul", "listStyleType"), "disc");
    });
  },

  async readme() {
    await withPage("README plain HTML", async (page) => {
      await openWithCdn(page, readmeExample("html"));
      await page.waitForSelector("brook-markdown h1 strong", { timeout: 20_000 });
      assert.equal(await css(page, "brook-markdown h1", "borderBottomStyle"), "solid", "the theme did not load");
    });
    // The Vite example has the endpoint the README talks about.
    const dir = install("vite-react-chat");
    writeFileSync(path.join(dir, "src/main.tsx"), readmeExample("tsx"));
    run(dir, "npm", "run", "build");
    await serving(dir, "vite", ["preview"], (url) =>
      withPage("README React", async (page, requests) => {
        await page.goto(url);
        // A failed request is reported, and its body is not rendered as the answer.
        await page.route("**/api/chat", (route) => route.fulfill({ status: 500, json: { secret: "trace" } }), { times: 1 });
        await page.click("button:text-is('Ask')");
        await page.waitForSelector("[role=alert]:has-text('500')");
        assert.equal(await page.locator("text=trace").count(), 0);

        await page.click("button:text-is('Ask')");
        await streams(page);
        await page.waitForSelector(".brook-code-copy", { timeout: 60_000 });
        await settles(page);
        assert.equal(await page.locator(".brook-md h2").innerText(), "Streaming markdown");
        assert.equal(await page.locator(".brook-md tbody tr").count(), 2);
        assert.equal(await css(page, ".brook-md h2", "borderBottomStyle"), "solid", "the theme did not load");
        usesOwnWorker(requests);
      }, /status of 500/),
    );
  },

  async vite() {
    const dir = install("vite-react-chat");
    run(dir, "npm", "run", "build");
    for (const [mode, args] of [["dev", []], ["preview", ["preview"]]]) {
      await serving(dir, "vite", args, (url) =>
        withPage(`vite-react-chat ${mode}`, async (page, requests) => {
          await page.goto(url);
          await page.fill("input[name=prompt]", "Hello");
          await page.click("button:text-is('Send')");
          await streams(page);
          await page.waitForSelector("button:text-is('Send')", { timeout: 60_000 });
          await settles(page);
          usesOwnWorker(requests);

          // Tailwind's reset removes list markers; the theme has to put them back.
          assert.equal(await css(page, ".brook-md ol", "listStyleType"), "decimal");
          const ticked = (el) => [el.checked, el.disabled];
          const boxes = page.locator(".brook-md input[type=checkbox]");
          assert.deepEqual(await boxes.nth(0).evaluate(ticked), [true, true]);
          assert.deepEqual(await boxes.nth(1).evaluate(ticked), [false, true]);
          assert.equal(await page.locator(".brook-md tbody tr").count(), 2);
          assert.ok(await page.locator(".brook-md .t-kw").count(), "the code is not highlighted");

          // The theme follows the app's `.dark` class, not only the OS.
          const light = await css(page, ".brook-md h2", "color");
          await page.click("button:text-is('Dark mode')");
          const dark = await css(page, ".brook-md h2", "color");
          const brightness = (rgb) => rgb.match(/\d+/g).slice(0, 3).reduce((a, n) => a + Number(n), 0);
          assert.ok(brightness(light) < 200 && brightness(dark) > 500, `light ${light}, dark ${dark}`);

          await page.fill("input[name=prompt]", "Again");
          await page.click("button:text-is('Send')");
          await streams(page);
          await page.click("button:text-is('Stop')");
          await settles(page);
        }),
      );
    }
  },

  async next() {
    const dir = install("next-app-router");
    run(dir, "npm", "run", "build");
    for (const mode of ["start", "dev"]) {
      await serving(dir, "next", [mode], async (url) => {
        const served = await fetch(url).then((r) => r.text());
        assert.match(served, /<h2[^>]*>Saved answer<\/h2>/, "the history is not in the server's HTML");
        assert.match(served, /class="t-kw"/, "the server did not highlight the code");
        await withPage(`next-app-router ${mode}`, async (page, requests) => {
          await page.goto(url);
          await page.waitForSelector(".brook-code-copy:enabled", { timeout: 30_000 }); // the live renderer took over
          assert.equal(await page.locator("h2", { hasText: "Saved answer" }).count(), 1);
          await page.click("button:text-is('Ask')");
          await streams(page);
          await page.waitForFunction(() => document.querySelectorAll(".brook-code-copy").length === 2, null, { timeout: 60_000 });
          await settles(page);
          assert.equal(await page.locator("h2", { hasText: "Live answer" }).count(), 1);
          assert.equal(await page.locator(".brook-md tbody tr").count(), 2);
          usesOwnWorker(requests);
        });
      });
    }
  },
};

const wanted = process.argv.slice(2);
let failed = 0;
try {
  for (const [name, check] of Object.entries(CASES)) {
    if (wanted.length > 0 && !wanted.includes(name)) continue;
    try {
      await check();
    } catch (e) {
      failed++;
      console.error("FAIL -", name, "\n", e);
    }
  }
} finally {
  await browser.close();
  rmSync(scratch, { recursive: true, force: true });
}
if (failed) process.exit(1);
