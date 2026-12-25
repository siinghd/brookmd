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
import { build as buildVite, createServer as createVite } from "vite";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchChromium } from "./scripts/chromium.mjs";

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../packages/brookmd");
const DIST = path.join(PKG, "dist");
const MIME = { ".js": "text/javascript", ".wasm": "application/wasm" };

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
let outage = [];

function serveDist(res, pathname, headers = {}) {
  requests.push(pathname);
  if (outage.includes(pathname)) return res.writeHead(503, headers).end();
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

const browser = await launchChromium();
const EMBEDDED = "/embedded.js";

/** Load the page and return the first thing that settles: markup or an error. */
async function load({ body, csp = "", init, url = app.origin, selector = "#host" }) {
  html = body;
  policy = csp;
  requests = [];
  const page = await browser.newPage();
  if (init) await page.addInitScript(init);
  const warnings = [];
  page.on("console", (m) => m.type() === "warning" && warnings.push(m.text()));
  page.on("pageerror", (e) => console.error("page error:", e.message));
  await page.goto(url);
  await page.waitForFunction(
    (sel) => document.querySelector(`${sel} li:nth-child(2)`) || window.errors?.length > 0,
    selector,
    { timeout: 25_000 },
  );
  const out = await page.evaluate((sel) => ({ html: document.querySelector(sel).innerHTML, errors: window.errors ?? [] }), selector);
  await page.close();
  return { ...out, requests: [...requests], warnings };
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

const DEV_WARNING = /Response given to `textDeltas` has already been read/;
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
  "finished messages mounted during an outage render after it": async () => {
    outage = ["/worker.js", "/worker-fallback.js"];
    html = `<!doctype html><body><div id="m1"></div><div id="m2"></div><script type="module">
      const [{ BrookClient, getDefaultPool }, { mountBrookMarkdown }] = await Promise.all([
        import("${app.origin}/client.js"), import("${app.origin}/dom.js")]);
      window.pool = getDefaultPool();
      window.mount = (id) => {
        const client = new BrookClient({ onError: () => {} });
        mountBrookMarkdown(client, document.getElementById(id));
        client.setContent(${JSON.stringify(SOURCE)}, { done: true });
      };
      mount("m1");
    </script>`;
    policy = "";
    const page = await browser.newPage();
    try {
      await page.goto(app.origin);
      await page.waitForFunction(() => window.pool?.waitingToRetry);
      await page.evaluate(() => mount("m2"));
      outage = [];
      await page.waitForFunction(() => ["m1", "m2"].every((id) => document.querySelector(`#${id} li:nth-child(2)`)), null, {
        timeout: 15_000,
      });
    } finally {
      outage = [];
      await page.close();
    }
  },
  "initBrook() still loading does not disturb an in-process pool": async () => {
    html = `<!doctype html><script type="module">
      const [{ initBrook }, { BrookClient }, { createInProcessPool }] = await Promise.all([
        import("${app.origin}/server.js"), import("${app.origin}/client.js"), import("${app.origin}/in-process.js")]);
      const slow = initBrook();
      const client = new BrookClient({ pool: createInProcessPool(), recovery: false });
      const text = ${JSON.stringify(SOURCE)};
      client.append(text.slice(0, 9));
      await Promise.race([client.whenReady(), slow]);
      await slow;
      client.append(text.slice(9));
      client.finalize();
      setTimeout(() => (window.result = client.getSnapshot().map((b) => b.html).join("")), 100);
    </script>`;
    policy = "";
    const page = await browser.newPage();
    try {
      await page.route("**/*.wasm", async (route) => {
        await new Promise((r) => setTimeout(r, 1000));
        await route.continue();
      });
      await page.goto(app.origin);
      const out = await (await page.waitForFunction(() => window.result, null, { timeout: 15_000 })).jsonValue();
      assert.match(out, RENDERED);
      assert.match(out, /two/);
    } finally {
      await page.close();
    }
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
import { textDeltas } from "brookmd/stream";
// Any of the ordinary dev warnings: reading a Response twice.
const used = new Response("x");
await used.text();
textDeltas(used);
window.errors = [];
const client = new BrookClient({ onError: (e) => errors.push(e) });
mountBrookMarkdown(client, document.querySelector("#host"));
client.append(${JSON.stringify(SOURCE)});
client.finalize();
`,
    );
    vite = await createVite({ root: scratch, configFile: false, logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
    await vite.listen();
    const r = await load({ body: "", url: vite.resolvedUrls.local[0] });
    renders(r);
    assert.ok(r.warnings.some((w) => w.includes('optimizeDeps: { exclude: ["brookmd"] }')), "no Vite hint in the console");
    assert.ok(r.warnings.some((w) => DEV_WARNING.test(w)), "no ordinary dev warning in the console");
    assert.ok(existsSync(path.join(scratch, "node_modules/.vite/deps/brookmd_client.js")), "Vite did not pre-bundle brookmd");
  },
  "Vite dev, with brookmd excluded from pre-bundling": async () => {
    await vite.close();
    vite = await createVite({
      root: scratch,
      configFile: false,
      logLevel: "error",
      optimizeDeps: { exclude: ["brookmd"] },
      server: { host: "127.0.0.1", port: 0 },
    });
    await vite.listen();
    const r = await load({ body: "", url: vite.resolvedUrls.local[0] });
    renders(r);
    assert.ok(r.warnings.some((w) => DEV_WARNING.test(w)), "no ordinary dev warning in the console");
    assert.equal(r.warnings.length, 1, r.warnings.join("\n"));
  },
  "Vite production build carries no dev warning": async () => {
    process.env.NODE_ENV = "production"; // the dev server above left "development" there
    await buildVite({ root: scratch, configFile: false, logLevel: "error", build: { target: "es2022" } });
    const assets = path.join(scratch, "dist/assets");
    const js = readdirSync(assets).filter((f) => f.endsWith(".js"));
    assert.ok(js.length > 0);
    for (const f of js) {
      const text = readFileSync(path.join(assets, f), "utf8");
      // And one message from each of the other modules in this bundle that warn.
      const messages = [DEV_WARNING, /is missing from the store/, /the worker file did not start/, /skipped a stream event/];
      for (const m of messages) assert.ok(!m.test(text), `${f} contains ${m}`);
    }
  },
};

// Not a delivery case, but the cascade needs a real browser too.
CASES["styles.css: markers survive a reset, and the app's own classes and variables win"] = async () => {
  const theme = readFileSync(path.join(PKG, "src/styles.css"), "utf8");
  const reset = "ol, ul, menu { list-style: none }";
  const utilities = ".list-none { list-style: none } .list-roman { list-style-type: upper-roman }";
  const lists = `<div class="brook-md">
    <div class="brook-block"><ul id="md"><li>a<ul id="nested"><li>b</li></ul></li></ul></div>
    <div class="brook-block"><ul><li id="task"><input type="checkbox" disabled> c</li></ul></div>
    <div class="brook-block"><ul id="none" class="list-none"><li></li></ul><ol id="roman" class="list-roman"><li></li></ol></div>
    <div class="brook-block"><blockquote><ol id="quoted"><li></li></ol></blockquote></div>
    <div class="brook-block brook-block-component"><think><nav><ul id="widget"><li></li></ul></nav></think></div>
    <details><ul id="override"><li></li></ul></details>
    <details><div class="brook-block"><ul id="optedIn"><li></li></ul></div></details>
  </div>`;
  const page = await browser.newPage();
  try {
    for (const css of [
      `@layer base { ${reset} } @layer utilities { ${utilities} } ${theme}`,
      `${reset} ${utilities} ${theme}`,
      `${theme} ${reset} ${utilities}`,
    ]) {
      await page.setContent(`<style>${css}</style>${lists}`);
      const got = await page.evaluate(() =>
        Object.fromEntries([...document.querySelectorAll("[id]")].map((e) => [e.id, getComputedStyle(e).listStyleType])),
      );
      assert.deepEqual(got, {
        md: "disc", nested: "circle", task: "none", none: "none", roman: "upper-roman",
        quoted: "decimal", widget: "none", override: "none", optedIn: "disc",
      });
    }
    const fg = async (css, open) => {
      await page.setContent(`<style>${css}</style>${open}<div class="brook-md">x</div>`);
      return page.evaluate(() => getComputedStyle(document.querySelector(".brook-md")).color);
    };
    const [BUILT_IN_DARK, BUILT_IN_LIGHT] = ["rgb(230, 237, 243)", "rgb(31, 35, 40)"];
    assert.equal(await fg(theme, '<div class="dark">'), BUILT_IN_DARK);
    assert.equal(await fg(theme, '<div class="dark"><div data-theme="light">'), BUILT_IN_LIGHT);
    assert.equal(await fg(`${theme} .brook-md { --brook-fg: rgb(1, 2, 3) }`, '<div class="dark">'), "rgb(1, 2, 3)");
    assert.equal(await fg(`.dark .brook-md { --brook-fg: rgb(1, 2, 3) } ${theme}`, '<div class="dark">'), "rgb(1, 2, 3)");
  } finally {
    await page.close();
  }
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
