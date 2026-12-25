/**
 * Playwright smoke for how brookmd starts: does it still render when its worker
 * file cannot run?
 *
 * The unit tests use fake workers. Only a browser shows how it really refuses one
 * (a throw or an event, with a message or without), so this serves the built
 * package in each of the ways that used to break it. Every case checks the
 * rendered markup, and the control checks that a page whose worker file does load
 * never asks for the embedded copy.
 *
 * Run after `node packages/brookmd/scripts/build.mjs`:
 *
 *     node web/delivery.smoke.mjs
 */
import { chromium } from "playwright";
import { createServer as createVite } from "vite";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../packages/brookmd");
const DIST = path.join(PKG, "dist");
const MIME = { ".js": "text/javascript", ".wasm": "application/wasm" };

/** Playwright's own browser, or any chromium already in its cache. */
function chromiumPath() {
  if (existsSync(chromium.executablePath())) return undefined;
  const cache = path.join(homedir(), ".cache", "ms-playwright");
  for (const dir of existsSync(cache) ? readdirSync(cache).sort().reverse() : []) {
    for (const bin of ["chrome-linux/chrome", "chrome-linux64/chrome", "chrome-linux/headless_shell", "chrome-headless-shell-linux64/chrome-headless-shell"]) {
      if (dir.startsWith("chromium") && existsSync(path.join(cache, dir, bin))) return path.join(cache, dir, bin);
    }
  }
  throw new Error("no chromium found; run `npx playwright install chromium`");
}

const listen = (handler) =>
  new Promise((resolve) => {
    const server = createServer(handler).listen(0, "127.0.0.1", () =>
      resolve({ server, origin: `http://127.0.0.1:${server.address().port}` }),
    );
  });

const SOURCE = "# Hello **world**\n\n- one\n- two\n";
const RENDERED = /<h1[^>]*>Hello <strong>world<\/strong><\/h1>/;

/** A page that streams SOURCE through `base`/client.js and records what happens. */
const clientPage = (base, extra = "") => `<!doctype html><body><div id="host"></div>${extra}
<script type="module">
  const [{ BrookClient }, { mountBrookMarkdown }, pools] = await Promise.all([
    import("${base}/client.js"), import("${base}/dom.js"), import("${base}/in-process.js")]);
  window.errors = [];
  const pool = window.inProcess ? pools.createInProcessPool() : undefined;
  const client = new BrookClient({ pool, onError: (e) => errors.push(e) });
  mountBrookMarkdown(client, document.querySelector("#host"));
  for (const chunk of ${JSON.stringify(SOURCE.match(/[\s\S]{1,5}/g))}) client.append(chunk);
  client.finalize();
</script>`;

const WASM_OK = "script-src 'unsafe-inline' 'wasm-unsafe-eval' http://127.0.0.1:*";
let html = "";
let policy = "";
let requests = [];

function serveDist(res, pathname, headers = {}) {
  requests.push(pathname);
  const file = path.join(DIST, path.normalize(pathname));
  if (!file.startsWith(DIST + path.sep) || !existsSync(file)) return res.writeHead(404, headers).end();
  res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "text/plain", ...headers }).end(readFileSync(file));
}
const app = await listen((req, res) => {
  const { pathname } = new URL(req.url, "http://x");
  const headers = policy ? { "content-security-policy": policy } : {};
  if (pathname === "/") return res.writeHead(200, { "content-type": "text/html", ...headers }).end(html);
  if (pathname.startsWith("/no-worker-file/")) {
    const rest = pathname.slice("/no-worker-file".length);
    return rest === "/worker.js" ? res.writeHead(404).end() : serveDist(res, rest);
  }
  serveDist(res, pathname, headers);
});
const cdn = await listen((req, res) =>
  serveDist(res, new URL(req.url, "http://x").pathname, { "access-control-allow-origin": "*" }),
);

const browser = await chromium.launch({ executablePath: chromiumPath() });
const EMBEDDED = "/embedded.js";

/** Load the page and return the first thing that settles: markup or an error. */
async function load({ body, csp = "", init, url = app.origin, selector = "#host" }) {
  html = body;
  policy = csp;
  requests = [];
  const page = await browser.newPage();
  if (init) await page.addInitScript(init);
  page.on("pageerror", (e) => console.error("page error:", e.message));
  await page.goto(url);
  await page.waitForFunction(
    (sel) => document.querySelector(`${sel} li:nth-child(2)`) || window.errors?.length > 0,
    selector,
    { timeout: 25_000 },
  );
  const out = await page.evaluate((sel) => ({ html: document.querySelector(sel).innerHTML, errors: window.errors ?? [] }), selector);
  await page.close();
  return { ...out, requests: [...requests] };
}
const renders = (r) => {
  assert.deepEqual(r.errors, []);
  assert.match(r.html, RENDERED);
};
const fails = (r, ...patterns) => {
  assert.equal(r.errors.length, 1);
  assert.equal(r.errors[0].fatal, true);
  for (const p of patterns) assert.match(r.errors[0].message, p);
};

const scratch = mkdtempSync(path.join(tmpdir(), "brook-delivery-"));
let vite;
const CASES = {
  "control: same origin uses the worker file, and nothing embedded": async () => {
    const r = await load({ body: clientPage(app.origin) });
    renders(r);
    assert.ok(r.requests.includes("/worker.js"));
    assert.ok(!r.requests.includes(EMBEDDED) && !r.requests.some((f) => f.includes("_inline")));
  },
  "modules from another origin": async () => {
    const r = await load({ body: clientPage(cdn.origin) });
    renders(r);
    assert.ok(r.requests.includes(EMBEDDED));
  },
  "a worker file that is not where the module expects it": async () => {
    const r = await load({ body: clientPage(`${app.origin}/no-worker-file`) });
    renders(r);
    assert.ok(r.requests.includes(EMBEDDED));
  },
  "standalone.js from another origin, in one request": async () => {
    const r = await load({
      body: `<!doctype html><script type="module" src="${cdn.origin}/standalone.js"></script>
<brook-markdown>${SOURCE}</brook-markdown>`,
      selector: "brook-markdown",
    });
    renders(r);
    assert.deepEqual(r.requests, ["/standalone.js"]);
  },
  "no Worker at all": async () => {
    renders(await load({ body: clientPage(app.origin), init: "delete globalThis.Worker" }));
  },
  "CSP: the worker file needs worker-src 'self' and 'wasm-unsafe-eval'": async () => {
    renders(await load({ body: clientPage(app.origin), csp: `${WASM_OK}; worker-src 'self'` }));
  },
  "CSP: the embedded worker needs worker-src blob: too": async () => {
    renders(await load({ body: clientPage(cdn.origin), csp: `${WASM_OK}; worker-src blob:` }));
    fails(await load({ body: clientPage(cdn.origin), csp: `${WASM_OK}; worker-src 'self'` }), /worker-src blob:/);
  },
  "CSP: without 'wasm-unsafe-eval' the error names it": async () => {
    const csp = "script-src 'unsafe-inline' http://127.0.0.1:*; worker-src 'self' blob:";
    fails(await load({ body: clientPage(app.origin), csp }), /'wasm-unsafe-eval'/);
  },
  "CSP: createInProcessPool needs no worker": async () => {
    renders(await load({ body: clientPage(app.origin), csp: `${WASM_OK}; worker-src 'none'`, init: "window.inProcess = true" }));
  },
  "Vite dev, pre-bundled, with no optimizeDeps setting": async () => {
    // A copy: Vite does not pre-bundle a linked package.
    const dep = path.join(scratch, "node_modules/brookmd");
    mkdirSync(dep, { recursive: true });
    cpSync(DIST, path.join(dep, "dist"), { recursive: true });
    cpSync(path.join(PKG, "package.json"), path.join(dep, "package.json"));
    writeFileSync(path.join(scratch, "package.json"), '{"private":true,"type":"module"}');
    writeFileSync(path.join(scratch, "index.html"), '<!doctype html><div id="host"></div><script type="module" src="/main.js"></script>');
    writeFileSync(
      path.join(scratch, "main.js"),
      `import { BrookClient } from "brookmd/client";
import { mountBrookMarkdown } from "brookmd/dom";
window.errors = [];
const client = new BrookClient({ onError: (e) => errors.push(e) });
mountBrookMarkdown(client, document.querySelector("#host"));
client.append(${JSON.stringify(SOURCE)});
client.finalize();
`,
    );
    vite = await createVite({ root: scratch, configFile: false, logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
    await vite.listen();
    const url = vite.resolvedUrls.local[0];
    renders(await load({ body: "", url }));
    assert.ok(existsSync(path.join(scratch, "node_modules/.vite/deps/brookmd_client.js")), "Vite did not pre-bundle brookmd");
  },
};

let failed = 0;
try {
  for (const [name, run] of Object.entries(CASES)) {
    try {
      await run();
      console.log("ok   -", name);
    } catch (e) {
      failed++;
      console.error("FAIL -", name, "\n", e);
    }
  }
} finally {
  await browser.close();
  await vite?.close();
  app.server.close();
  cdn.server.close();
  rmSync(scratch, { recursive: true, force: true });
}
if (failed) process.exit(1);
console.log(`\nALL ${Object.keys(CASES).length} DELIVERY CASES PASSED`);
