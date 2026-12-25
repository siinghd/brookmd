/**
 * Playwright smoke for `codeToolbar` and `confirmLinks`: what only a browser can show.
 *
 * Layout (wrapping, scrolling, line numbers beside their lines), what a selection
 * copies, the file a download saves, where the focus goes, and whether a click
 * leaves the page. Runs over the DOM and the React renderer, with the theme.
 *
 * Run after `node packages/brookmd/scripts/build.mjs`:
 *
 *     node web/enhance.smoke.mjs
 */
import { build } from "esbuild";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchChromium } from "./scripts/chromium.mjs";

const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../packages/brookmd/dist");
const MIME = { ".js": "text/javascript", ".wasm": "application/wasm", ".css": "text/css" };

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

const PAGE = `<!doctype html><link rel="stylesheet" href="/styles.css"><body style="margin:20px;width:600px">`;
const app = await listen((req, res) => {
  const { pathname } = new URL(req.url, "http://x");
  if (pathname === "/react-bundle.js") {
    return res.writeHead(200, { "content-type": "text/javascript" }).end(reactBundle.outputFiles[0].text);
  }
  const file = path.join(DIST, path.normalize(pathname));
  const type = MIME[path.extname(file)];
  if (type && file.startsWith(DIST + path.sep) && existsSync(file)) {
    return res.writeHead(200, { "content-type": type }).end(readFileSync(file));
  }
  res.writeHead(200, { "content-type": "text/html" }).end(PAGE);
});
const other = await listen((_req, res) => res.writeHead(200, { "content-type": "text/html" }).end("<title>other</title>"));

const LINES = Array.from({ length: 40 }, (_, i) =>
  i === 2 ? "" : i % 5 === 4 ? `const line${i} = "${"wide ".repeat(40)}"; // ${i}` : `const line${i} = ${i};`,
);
const CODE = LINES.join("\n") + "\n";
const MARKDOWN = [
  "```ts\n" + CODE + "```",
  "- a list\n\n  ```py\n  print(1)\n  ```",
  `See [the docs](${other.origin}/docs?q=1), [ours](/inside) and [fake](https://good.example@\u0430pple.com/login).`,
  "end\n",
].join("\n\n");

const browser = await launchChromium();
try {
  for (const renderer of ["DOM", "React"]) {
    const context = await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"] });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => m.type() === "error" && !/favicon/.test(m.location().url) && errors.push(m.text()));
    const ok = (what) => console.log(`ok  - ${renderer}: ${what}`);

    /** Load the page and stream the message into it, up to `cut`; `__finish` sends the rest. */
    const open = async () => {
      await page.goto(app.origin);
      await page.evaluate(
        async ({ renderer, markdown, cut }) => {
          const [{ BrookClient }, { mountBrookMarkdown }, enhancers] = await Promise.all([
            import("/client.js"),
            import("/dom.js"),
            import("/enhance.js"),
          ]);
          const client = new BrookClient();
          const host = document.body.appendChild(document.createElement("div"));
          const links = enhancers.confirmLinks();
          if (renderer === "React") {
            const { createElement, createRoot, BrookMarkdown } = await import("/react-bundle.js");
            createRoot(host).render(createElement(BrookMarkdown, { client, onLinkClick: links.onLinkClick }));
          } else {
            mountBrookMarkdown(client, host, { onLinkClick: links.onLinkClick });
          }
          window.__stop = enhancers.enhance(host, [
            enhancers.codeToolbar({ wrap: true, maxHeight: 200, lineNumbers: true, fileName: "../an/swer" }),
            links.middleClick,
          ]);
          const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
          window.__frame = frame;
          client.append(markdown.slice(0, cut));
          for (let i = 0; i < 200 && !host.querySelector(".brook-code-block"); i++) await frame();
          await frame();
          window.__finish = async () => {
            client.append(markdown.slice(cut));
            client.finalize();
            for (let i = 0; i < 200 && (client.getSnapshot().length < 4 || client.getSnapshot().some((b) => b.open)); i++) await frame();
            for (let i = 0; i < 5; i++) await frame();
          };
        },
        { renderer, markdown: MARKDOWN, cut: 400 },
      );
    };

    await open();
    assert.equal(await page.locator(".brook-code-block").count(), 1);
    assert.equal(await page.locator(".brook-code-toolbar").count(), 0, "buttons on a fence that is still open");
    await page.evaluate(() => window.__finish());
    ok("no buttons while the fence streams");

    const block = page.locator(".brook-code-block");
    const pre = block.locator("pre");
    assert.equal(await page.locator("button:visible", { hasText: "Copy" }).count(), 2, "one Copy per code block");
    await block.getByRole("button", { name: "Copy" }).click();
    await block.getByRole("button", { name: "Copied" }).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), CODE);
    ok("one Copy button, and it copies the code");

    const [download] = await Promise.all([page.waitForEvent("download"), block.getByRole("button", { name: "Download" }).click()]);
    assert.equal(download.suggestedFilename(), "an-swer.ts");
    assert.equal(readFileSync(await download.path(), "utf8"), CODE);
    ok("download");

    const selectAndCopy = async () => {
      await pre.evaluate((el) => getSelection().selectAllChildren(el));
      const selected = await page.evaluate(() => getSelection().toString());
      await page.keyboard.press("Control+C");
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      return [selected, copied].map((s) => s.trimEnd());
    };
    assert.deepEqual(await selectAndCopy(), [CODE.trimEnd(), CODE.trimEnd()]);

    /** The rows of the numbers against where each line of the code really is. */
    const misplaced = () =>
      pre.evaluate((el) => {
        const code = el.querySelector("code");
        const style = getComputedStyle(code);
        const rowHeight = parseFloat(style.lineHeight);
        const top = code.getBoundingClientRect().top;
        const numbers = code.getAttribute("data-brook-lines").split("\n");
        const wrong = [];
        const range = document.createRange();
        const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
        let line = 1;
        let atStart = true;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          for (let i = 0; i < node.length; i++) {
            if (node.data[i] === "\n") {
              line++;
              atStart = true;
            } else if (atStart) {
              atStart = false;
              range.setStart(node, i);
              range.setEnd(node, i + 1);
              const row = Math.floor((range.getBoundingClientRect().top - top + 4) / rowHeight);
              if (numbers[row] !== String(line)) wrong.push(`line ${line} is on row ${row}, which says "${numbers[row]}"`);
            }
          }
        }
        const drawn = parseFloat(getComputedStyle(code, "::before").height);
        if (Math.abs(drawn - code.getBoundingClientRect().height) > 1) wrong.push(`numbers ${drawn}px, code ${code.getBoundingClientRect().height}px`);
        return wrong;
      });
    assert.deepEqual(await misplaced(), []);
    const size = () => pre.evaluate((el) => ({ height: el.clientHeight, full: el.scrollHeight, width: el.clientWidth, wide: el.scrollWidth }));
    const limited = await size();
    // The limit is on the code; the theme pads it by 14px above and below.
    assert.ok(limited.height <= 200 + 28 && limited.full > 400 && limited.wide > limited.width, JSON.stringify(limited));
    const wrap = block.getByRole("button", { name: "Wrap" });
    await wrap.click();
    const wrapped = await size();
    assert.equal(wrapped.wide, wrapped.width, "wrapped code still scrolls sideways");
    assert.ok(wrapped.full > limited.full);
    assert.deepEqual(await misplaced(), []);
    await page.evaluate(() => (document.body.style.width = "420px"));
    await page.evaluate(() => window.__frame());
    assert.deepEqual(await misplaced(), [], "after a resize");
    assert.deepEqual(await selectAndCopy(), [CODE.trimEnd(), CODE.trimEnd()]);
    await wrap.click();
    ok("line wrap, with each number beside its line and in no selection");

    await block.getByRole("button", { name: "Expand" }).click();
    const expanded = await size();
    assert.equal(expanded.height, expanded.full);
    await block.getByRole("button", { name: "Collapse" }).click();
    assert.equal((await size()).height, limited.height);
    assert.equal(await page.locator("li").getByRole("button", { name: "Expand" }).count(), 0, "Expand on a one-line block");
    ok("height limit");
    // To look at: BROOK_SHOTS=dir node web/enhance.smoke.mjs
    const shot = (name) => process.env.BROOK_SHOTS && page.screenshot({ path: path.join(process.env.BROOK_SHOTS, `${renderer}-${name}.png`) });
    await pre.evaluate((el) => el.scrollTo(300, 40));
    await shot("code");

    const dialog = page.locator("dialog.brook-link-dialog");
    const docs = page.getByRole("link", { name: "the docs" });
    const target = `${other.origin}/docs?q=1`;
    await docs.click();
    assert.equal(await dialog.locator(".brook-link-url").textContent(), target);
    assert.equal(await dialog.locator(":focus").textContent(), "Cancel");
    await shot("dialog");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => document.activeElement.textContent), "the docs");
    assert.equal(context.pages().length, 1);
    // From the keyboard, and Enter again right away lands on Cancel.
    await page.keyboard.press("Enter");
    await dialog.waitFor();
    await page.keyboard.press("Enter");
    await dialog.waitFor({ state: "detached" });
    assert.equal(context.pages().length, 1);
    ok("a link asks first, starts on Cancel and gives the focus back");

    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await page.getByRole("link", { name: "fake" }).click();
    assert.equal(await dialog.evaluate((el) => getComputedStyle(el).backgroundColor), "rgb(21, 27, 35)", "the message's theme");
    await shot("dark");
    assert.equal(await dialog.locator(".brook-link-host").textContent(), "xn--pple-43d.com");
    assert.equal(await dialog.locator(".brook-link-url").textContent(), "https://good.example@xn--pple-43d.com/login");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    ok("the real host is shown, in the colors of the message");

    for (const [name, options] of [["click", {}], ["Ctrl+click", { modifiers: ["Control"] }], ["middle click", { button: "middle" }]]) {
      await docs.click(options);
      await dialog.waitFor();
      await page.waitForTimeout(100);
      assert.equal(context.pages().length, 1, `${name} opened a page before the answer`);
      const [opened] = await Promise.all([context.waitForEvent("page"), dialog.getByRole("link").click()]);
      await opened.waitForURL(target);
      assert.equal(await opened.evaluate(() => window.opener), null);
      await opened.close();
      await dialog.waitFor({ state: "detached" });
      ok(`${name} waits for the answer, then opens the address`);
    }

    const [inside] = await Promise.all([context.waitForEvent("page"), page.getByRole("link", { name: "ours" }).click()]);
    await inside.waitForURL(`${app.origin}/inside`);
    await inside.close();
    ok("a link of the same origin just opens");

    await page.evaluate(() => window.__stop());
    assert.equal(await page.locator(".brook-code-toolbar, [data-brook-lines]").count(), 0);
    assert.equal(await page.locator(".brook-code-copy:visible").count(), 1);
    assert.equal(await page.locator(".brook-md pre[style], .brook-md code[style], .brook-code-copy[style]").count(), 0);
    ok("stopping restores the page");
    assert.deepEqual(errors, []);
    await context.close();
  }
} finally {
  await browser.close();
  app.server.close();
  other.server.close();
}
