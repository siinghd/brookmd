/**
 * Playwright smoke for `createUrlPolicy`: does a real browser really send nothing?
 *
 * The unit tests check the markup. Only a browser can show that no request left
 * before the markup was rewritten, so this serves the built package from one
 * origin, streams hostile markdown through the real worker into the DOM and the
 * React renderer, and counts what arrives at a second origin. Each case also runs WITHOUT the policy and must be
 * caught fetching, so a silent run cannot pass by testing nothing.
 *
 * Run after `node packages/brookmd/scripts/build.mjs`:
 *
 *     node web/url-policy.smoke.mjs
 */
import { build } from "esbuild";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchChromium } from "./scripts/chromium.mjs";
import { createUrlPolicy, initBrook, renderToString } from "../packages/brookmd/dist/server.js";

const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../packages/brookmd/dist");
const MIME = { ".js": "text/javascript", ".wasm": "application/wasm", ".html": "text/html" };

const listen = (handler) =>
  new Promise((resolve) => {
    const server = createServer(handler).listen(0, "127.0.0.1", () =>
      resolve({ server, origin: `http://127.0.0.1:${server.address().port}` }),
    );
  });

// React ships CommonJS, so its renderer needs a bundle; the DOM one is served as is.
const reactBundle = await build({
  stdin: {
    contents: `export { createElement } from "react";
      export { createRoot } from "react-dom/client";
      export { BrookMarkdown } from ${JSON.stringify(path.join(DIST, "react.js"))};`,
    resolveDir: path.dirname(fileURLToPath(import.meta.url)),
  },
  bundle: true,
  write: false,
  format: "esm",
  define: { "process.env.NODE_ENV": '"production"' },
});

const app = await listen((req, res) => {
  const { pathname } = new URL(req.url, "http://x");
  if (pathname === "/react-bundle.js") {
    return res.writeHead(200, { "content-type": "text/javascript" }).end(reactBundle.outputFiles[0].text);
  }
  if (pathname === "/") return res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><body>");
  const file = path.join(DIST, path.normalize(pathname));
  if (!file.startsWith(DIST + path.sep) || !existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "text/plain" }).end(readFileSync(file));
});
let leaked = [];
const evil = await listen((req, res) => {
  leaked.push(req.url);
  res.writeHead(204).end();
});
const E = evil.origin;

const CASES = {
  "markdown image": `Chart: ![chart](${E}/q?d=secret) and more text.\n`,
  "reference image": `[c]: ${E}/ref\n\nChart: ![chart][c]\n`,
  "img srcset": `Look <img src="/own.png" srcset="${E}/s1 1x, ${E}/s2 2x" alt="i"> here.\n`,
  "source srcset": `Look <picture><source srcset="${E}/src"><img src="/own.png" alt="i"></picture> here.\n`,
  "video poster": `Look <video poster="${E}/poster"></video> here.\n`,
  "table background": `<table background="${E}/bg"><tr><td>cell</td></tr></table>\n\ntext\n`,
  "list item": `- one ![a](${E}/li1)\n- two ![b](${E}/li2)\n- three\n`,
  "table cell": `| a | b |\n|---|---|\n| ![a](${E}/td1) | x |\n| y | ![b](${E}/td2) |\n`,
  "blockquote": `> one ![a](${E}/bq1)\n>\n> two ![b](${E}/bq2)\n`,
  "string override": `<think>\nHm ![a](${E}/think)\n</think>\n\ntext\n`,
  "element override": `<ponder>\nHm ![a](${E}/ponder)\n</ponder>\n\ntext\n`,
  // Chromium requests this when the element is created, not when it is inserted.
  "attributionsrc": `Look <img src="/own.png" attributionsrc="${E}/attrib" alt="i"> here.\n`,
  "attributionsrc in an element override": `<ponder>\nHm <img src="/own.png" attributionsrc="${E}/attrib" alt="i">\n</ponder>\n\ntext\n`,
};
/** Markup that tries to hide an image from a tokenizer. Run with the sanitizer off. */
const HIDDEN = [
  `<!--><img src="${E}/h1">-->`,
  `<!doctype "><img src="${E}/h2">`,
  `<textarea><p title="</textarea><img src='${E}/h3'>"></p></textarea>`,
  `<style><p title="</style><img src='${E}/h4'>"></p></style>`,
  `<noscript><p title="</noscript><img src='${E}/h5'>"></p></noscript>`,
  `<p title='"'><img src="${E}/h6" alt='"'></p>`,
  `<img/src="${E}/h7"/>`,
  `<img src=${E}/h8>`,
  `<svg><![CDATA[><img src="${E}/h9">]]></svg>`,
  `<svg><image href="${E}/h10" width="9" height="9"/></svg>`,
  `<p style="background:u\\72l(${E}/h11);height:9px">x</p>`,
  `<img src="${E}/h12"`,
];

/** Dropped by the sanitizer, so the control has to run without it. */
const SANITIZED = /<(source|video)|attributionsrc/;

const browser = await launchChromium();
try {
  const page = await browser.newPage();
  await page.goto(app.origin);

  /** Stream `markdown` in small chunks, sampling requests mid-stream and after. */
  async function run(renderer, markdown, withPolicy, unsafeHtml) {
    leaked = [];
    await page.evaluate(
      async ({ renderer, markdown, withPolicy, unsafeHtml }) => {
        const [{ BrookClient }, { mountBrookMarkdown, createUrlPolicy }] = await Promise.all([
          import("/client.js"),
          import("/dom.js"),
        ]);
        const client = new BrookClient({
          config: { ...(unsafeHtml ? { unsafeHtml } : { htmlAllowlist: [] }), blockHtml: true, blockData: true, componentTags: ["think", "ponder"] },
        });
        const host = document.body.appendChild(document.createElement("div"));
        const urlTransform = withPolicy ? createUrlPolicy() : undefined;
        let unmount;
        if (renderer === "React") {
          const { createElement, createRoot, BrookMarkdown } = await import("/react-bundle.js");
          const root = createRoot(host);
          const aside = (p) => createElement("aside", null, p.children);
          root.render(createElement(BrookMarkdown, { client, urlTransform, components: { think: aside, ponder: aside } }));
          unmount = () => root.unmount();
        } else {
          const mount = mountBrookMarkdown(client, host, {
            urlTransform,
            components: {
              think: (p) => `<aside>${p.html}</aside>`,
              ponder: (p) => {
                const el = document.createElement("aside");
                el.innerHTML = p.html;
                return el;
              },
            },
          });
          unmount = () => mount.destroy();
        }
        const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
        for (let i = 0; i < markdown.length; i += 7) {
          client.append(markdown.slice(i, i + 7));
          await frame();
        }
        window.__finish = async () => {
          client.finalize();
          for (let i = 0; i < 200 && (client.getSnapshot().length === 0 || client.getSnapshot().some((b) => b.open)); i++) await frame();
          const html = host.innerHTML;
          await new Promise((r) => setTimeout(r, 100));
          unmount();
          client.destroy();
          host.remove();
          return html;
        };
      },
      { renderer, markdown, withPolicy, unsafeHtml },
    );
    await page.waitForTimeout(100);
    const midStream = leaked.length;
    const html = await page.evaluate(() => window.__finish());
    await page.waitForTimeout(100);
    return { midStream, total: leaked.length, html };
  }

  for (const renderer of ["DOM", "React"]) {
    for (const [name, markdown] of Object.entries(CASES)) {
      const label = `${renderer}: ${name}`;
      const sanitized = SANITIZED.test(markdown);
      const control = await run(renderer, markdown, false, sanitized);
      assert.ok(control.total > 0, `${label}: the control made no request, so this case proves nothing\n${control.html}`);
      // With the sanitizer off the policy has to hold by itself, except for the raw
      // html an override puts in the page: only the sanitizer can be early enough there.
      const rawOverride = renderer === "DOM" && name === "attributionsrc in an element override";
      for (const unsafeHtml of sanitized && !rawOverride ? [true, false] : [false]) {
        const guarded = await run(renderer, markdown, true, unsafeHtml);
        assert.deepEqual(leaked, [], `${label}: ${guarded.midStream} request(s) mid-stream, ${guarded.total} in all`);
        assert.ok(!guarded.html.includes(E), `${label}: the blocked origin is still in the page\n${guarded.html}`);
      }
      console.log(`ok  - ${label} (control: ${control.total} request(s), with policy: 0)`);
    }
  }

  // `renderToString` has no DOM to ask what the browser will make of its output.
  await initBrook();
  const visit = async (html) => {
    leaked = [];
    await page.setContent(`<!doctype html><body>${html}`);
    await page.waitForTimeout(100);
    return leaked.length;
  };
  const urlTransform = createUrlPolicy({ baseUrl: app.origin });
  const cases = [...Object.entries(CASES).filter(([name]) => !name.includes("override")), ...HIDDEN.map((html) => [html.slice(0, 24), html + "\n\ntext\n"])];
  let controls = 0;
  for (const [name, markdown] of cases) {
    const config = { unsafeHtml: true, blockHtml: true };
    controls += (await visit(renderToString(markdown, { config }))) > 0;
    const html = renderToString(markdown, { config, urlTransform });
    await visit(html);
    assert.deepEqual(leaked, [], `renderToString: ${name}\n${html}`);
  }
  assert.ok(controls > cases.length / 2, `only ${controls} of ${cases.length} controls made a request`);
  console.log(`ok  - renderToString: ${cases.length} cases, 0 requests (${controls} make one without the policy)`);
} finally {
  await browser.close();
  app.server.close();
  evil.server.close();
}
