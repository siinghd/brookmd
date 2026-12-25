/**
 * Playwright smoke for `reveal`: does text fade in once, and only once?
 *
 * Only a browser has the Custom Highlight API, so this streams a document of unique
 * words through the built package and samples, on every frame, which characters are
 * under which opacity step. A word is recognised wherever it moves to, so a block
 * that is rebuilt, regenerated or committed cannot hide a second fade.
 *
 * Run after `node packages/brookmd/scripts/build.mjs`:
 *
 *     node web/reveal.smoke.mjs
 */
import { build } from "esbuild";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchChromium } from "./scripts/chromium.mjs";

const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../packages/brookmd/dist");
const MIME = { ".js": "text/javascript", ".wasm": "application/wasm" };

// React ships CommonJS, so its renderer needs a bundle; the DOM one is served as is.
const reactBundle = await build({
  stdin: {
    contents: `export { createElement } from "react";
      export { createRoot, hydrateRoot } from "react-dom/client";
      export { flushSync } from "react-dom";
      export { BrookMarkdown } from ${JSON.stringify(path.join(DIST, "react.js"))};`,
    resolveDir: path.dirname(fileURLToPath(import.meta.url)),
  },
  bundle: true,
  splitting: false,
  write: false,
  format: "esm",
  define: { "process.env.NODE_ENV": '"production"' },
});

const server = createServer((req, res) => {
  const { pathname } = new URL(req.url, "http://x");
  // No inline styles allowed: the animation may not depend on them.
  const csp = { "content-security-policy": "style-src 'self'" };
  if (pathname === "/") return res.writeHead(200, { "content-type": "text/html", ...csp }).end("<!doctype html><body>");
  if (pathname === "/react-bundle.js") {
    return res.writeHead(200, { "content-type": MIME[".js"] }).end(reactBundle.outputFiles[0].text);
  }
  const file = path.join(DIST, path.normalize(pathname));
  if (!file.startsWith(DIST + path.sep) || !existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "text/plain" }).end(readFileSync(file));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

// Every `@` becomes a unique word. The shapes are the ones that make the parser take
// back or restructure what it showed: late emphasis, links whose URL is still
// arriving, setext headings, a paragraph turning into a table, tight lists turning
// loose, and reference definitions that rewrite a block after the fact.
let words = 0;
const DOC = `# @ @ @

@ @ **@ @** @ *@* \`@ @\` @ [@ @](https://example.com/a/long/path?q=1) @ @ ~~@ @~~ @.

@ @ @
===

- @ @
- @ **@ @** @
  - @ @
  - @ \`@\` @
- @ @

- @ @ @

1. @ @
2. @ [@](https://example.com) @

> @ @ @
> @ **@** @
>
> - @ @
> - @

> [!NOTE]
> @ @ @

| @ | @ |
|---|---|
| @ **@** | @ @ |
| @ | [@](https://example.com) |
| @ @ | @ |

@ @

\`\`\`js
const @ = "@"; // @ @
\`\`\`

@ $@ + @$ @

$$
@ + @
$$

@ @ [@][ref] @ @ <b>@</b> @ @ & @ &amp; @ 1 < 2 @ ![@](/none.png) @

[ref]: https://example.com/ref

- @ @
- @ @ @
`.repeat(2).replace(/@/g, () => `w${(words++).toString(36).padStart(3, "0")}z`);

const browser = await launchChromium();
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => /Content.Security/i.test(m.text()) && errors.push(m.text()));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);

  await page.evaluate(async () => {
    const { BrookClient } = await import("/client.js");
    const { mountBrookMarkdown } = await import("/dom.js");
    const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    const until = async (done) => {
      for (let i = 0; i < 600 && !done(); i++) await frame();
      if (!done()) throw new Error("timed out");
    };
    const settled = (client) => () => client.getSnapshot().length > 0 && !client.getSnapshot().some((b) => b.open);

    const NOT_ANIMATED = "pre, button, .math, .brook-code-block, .brook-math-block";

    /** Follows every character of every unique word through the opacity steps. */
    function watch() {
      const last = new Map(); // "word:index" -> last step seen, 99 once it has finished
      const problems = [];
      const inCode = [];
      let ranges = 0;
      function sample(host) {
        const steps = new Map(); // text node -> [from, to, step][]
        for (const [name, highlight] of CSS.highlights) {
          const step = /^brook-reveal-\d+-(\d+)$/.exec(name);
          if (!step) continue;
          for (const r of highlight) {
            if (!host.contains(r.startContainer)) continue;
            ranges++;
            if (r.startContainer !== r.endContainer) throw new Error("a range spans several nodes");
            if (r.startContainer.parentElement.closest(NOT_ANIMATED)) inCode.push(r.startContainer.data);
            const list = steps.get(r.startContainer) ?? [];
            list.push([r.startOffset, r.endOffset, Number(step[1])]);
            steps.set(r.startContainer, list);
          }
        }
        // Read as one string: a splice may leave a word in several text nodes.
        let text = "";
        const at = []; // [node, offset] of every character in `text`
        const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const node = walker.currentNode;
          if (node.parentElement.closest(NOT_ANIMATED)) continue;
          text += node.data;
          for (let i = 0; i < node.data.length; i++) at.push([node, i]);
        }
        for (const m of text.matchAll(/w[0-9a-z]{0,3}z?/g)) {
          // A word still arriving is only a prefix. It has a name from "w00a" on.
          const id = m[0].slice(0, 4);
          if (id.length < 4) continue;
          for (let i = 0; i < m[0].length; i++) {
            const [node, offset] = at[m.index + i];
            const step = steps.get(node)?.find(([from, to]) => offset >= from && offset < to)?.[2] ?? 99;
            const key = `${id}:${i}`;
            const before = last.get(key);
            if (before !== undefined && step < before) problems.push(`${key} went from step ${before} to ${step}`);
            last.set(key, step);
            if (step !== 99) faded.add(key);
          }
        }
      }
      const faded = new Set();
      return { sample, result: () => ({ problems, inCode, ranges, faded: [...faded], seen: [...last.keys()] }) };
    }

    const modes = {
      default: {},
      morph: { morphOpenBlocks: true },
      sanitize: { sanitize: (html) => html },
      decorators: { decorators: [{ match: /w0+[0-9a]z/g, replace: (t) => t }] },
      urlTransform: { urlTransform: (url) => url },
      fullRebuild: { __fullRebuild: true },
      childMemo: { childMemo: true },
    };

    async function mount(renderer, client, host, mode, reveal) {
      const options = { ...modes[mode], reveal };
      if (renderer === "DOM") {
        const handle = mountBrookMarkdown(client, host, options);
        return () => handle.destroy();
      }
      const { createElement, createRoot, flushSync, BrookMarkdown } = await import("/react-bundle.js");
      const root = createRoot(host);
      if (mode === "components") options.components = { p: (p) => createElement("p", p), strong: (p) => createElement("strong", p) };
      flushSync(() => root.render(createElement(BrookMarkdown, { client, ...options })));
      return () => root.unmount();
    }

    window.stream = async ({ renderer, mode, markdown, chunk, config, reveal = true, preload = 0 }) => {
      const client = new BrookClient({ config: { gfmMath: true, ...config } });
      const host = document.body.appendChild(document.createElement("div"));
      if (preload) {
        client.append(markdown.slice(0, preload));
        await until(() => client.getSnapshot().length > 0);
      }
      const unmount = await mount(renderer, client, host, mode, reveal);
      const preloaded = host.textContent;
      for (let i = 0; i < 5; i++) await frame(); // the animation loads on demand
      const watcher = watch();
      watcher.sample(host);
      for (let i = preload; i < markdown.length; i += chunk) {
        client.append(markdown.slice(i, i + chunk));
        if (!reveal) continue; // the same chunks, with nothing to watch
        await frame();
        watcher.sample(host);
      }
      client.finalize();
      await until(settled(client));
      for (const end = performance.now() + 500; performance.now() < end; ) {
        await frame();
        watcher.sample(host);
      }
      const active = [...CSS.highlights].filter(([n, h]) => n.startsWith("brook-reveal-") && h.size > 0).length;
      const html = host.innerHTML;
      getSelection().selectAllChildren(host);
      const copied = getSelection().toString();
      getSelection().removeAllRanges();
      unmount();
      client.destroy();
      host.remove();
      return { ...watcher.result(), html, copied, preloaded, active, left: [...CSS.highlights.keys()].length + document.adoptedStyleSheets.length };
    };

    // A document that arrives whole: a finished message, or an update to one. With
    // `streamed`, the message being updated was streamed first.
    window.oneShot = async ({ renderer, markdown, streamed = [] }) => {
      const client = new BrookClient();
      const host = document.body.appendChild(document.createElement("div"));
      const unmount = await mount(renderer, client, host, "default", true);
      for (let i = 0; i < 5; i++) await frame();
      for (const chunk of streamed) {
        client.append(chunk);
        await frame();
      }
      if (streamed.length > 0) {
        await until(() => host.textContent.includes("z"));
        client.finalize();
        for (const end = performance.now() + 600; performance.now() < end; ) await frame();
      }
      const watcher = watch();
      for (const text of [markdown, "Changed. " + markdown]) {
        client.setContent(text, { done: true });
        for (let i = 0; i < 20; i++) {
          await frame();
          watcher.sample(host);
        }
      }
      unmount();
      client.destroy();
      host.remove();
      return watcher.result();
    };

    // A theme change with a transition: every update finds the text in a new color.
    window.recolored = async () => {
      const client = new BrookClient();
      const host = document.body.appendChild(document.createElement("div"));
      const handle = mountBrookMarkdown(client, host, { reveal: true });
      for (let i = 0; i < 5; i++) await frame();
      const active = () => [...CSS.highlights.values()].reduce((n, h) => n + h.size, 0);
      let most = 0;
      for (let i = 0; i < 100; i++) {
        host.style.color = `rgb(${i}, 0, 0)`;
        client.append("word ");
        await frame();
        most = Math.max(most, CSS.highlights.size);
      }
      for (const end = performance.now() + 600; performance.now() < end; ) await frame();
      const settled = active();
      client.append("last");
      await until(() => host.textContent.includes("last"));
      const got = { settled, last: active(), most, rules: document.adoptedStyleSheets[0].cssRules.length, highlights: CSS.highlights.size };
      handle.destroy();
      client.destroy();
      host.remove();
      return { ...got, left: CSS.highlights.size + document.adoptedStyleSheets.length };
    };

    // The color of a link and of body text halfway through, as the browser has them.
    window.colors = async () => {
      const client = new BrookClient();
      const host = document.body.appendChild(document.createElement("div"));
      const handle = mountBrookMarkdown(client, host, { reveal: true });
      for (let i = 0; i < 5; i++) await frame();
      client.append("Body [link **bold**](https://example.com) text");
      await until(() => host.querySelector("a strong"));
      const all = [...document.adoptedStyleSheets[0].cssRules].filter((r) => r.selectorText.endsWith("-4)")).map((r) => r.style.color);
      const got = { all, link: getComputedStyle(host.querySelector("a")).color, body: getComputedStyle(host.querySelector("p")).color };
      handle.destroy();
      client.destroy();
      host.remove();
      return got;
    };
  });

  const CHAT = { blockData: true, softBreaks: true, dirAuto: true, a11y: true, gfmMath: true, htmlAllowlist: ["b"] };
  const MODES = {
    DOM: ["default", "morph", "sanitize", "decorators", "urlTransform", "fullRebuild"],
    React: ["default", "components", "sanitize", "decorators", "urlTransform", "fullRebuild", "childMemo"],
  };
  for (const [renderer, modes] of Object.entries(MODES)) {
    for (const mode of modes) {
      for (const [preset, config] of [["strict", {}], ["chat", CHAT]]) {
        const chunk = mode === "default" ? 5 : 13;
        const label = `${renderer}, ${mode}, ${preset}`;
        const r = await page.evaluate((a) => window.stream(a), { renderer, mode, markdown: DOC, chunk, config });
        assert.deepEqual(r.problems.slice(0, 5), [], `${label}: ${r.problems.length} character(s) faded twice`);
        assert.deepEqual(r.inCode, [], `${label}: code or math was animated`);
        const share = r.faded.length / r.seen.length;
        assert.ok(share > 0.8, `${label}: only ${Math.round(share * 100)}% of the text faded in`);
        assert.equal(r.active, 0, `${label}: highlights are left on settled text`);
        assert.equal(r.left, 0, `${label}: unmounting left highlights or styles behind`);
        const off = await page.evaluate((a) => window.stream(a), { renderer, mode, markdown: DOC, chunk, config, reveal: false });
        assert.equal(off.ranges, 0);
        assert.equal(r.html, off.html, `${label}: the settled markup differs`);
        assert.equal(r.copied, off.copied, `${label}: the copied text differs`);
        console.log(`ok  - ${label}: ${Math.round(share * 100)}% of characters faded in, none twice`);
      }
    }

    const whole = await page.evaluate((a) => window.oneShot(a), { renderer, markdown: DOC });
    assert.equal(whole.ranges, 0, `${renderer}: a finished document was animated`);
    console.log(`ok  - ${renderer}: a finished document does not animate`);

    // Character by character, so that the guessed link is on screen before it turns
    // back into brackets and moves the text after them.
    const guess = "w000z w001z [w002z][ref] w003z [w004z w005z][ref] w006z\n\n[ref]: https://example.com";
    const moved = await page.evaluate((a) => window.stream(a), { renderer, mode: "default", markdown: guess, chunk: 1 });
    assert.deepEqual(moved.problems, [], `${renderer}: text faded again when a guessed link was taken back`);
    console.log(`ok  - ${renderer}: a guessed link that is taken back does not fade again`);

    // Every update ends in a blank line, so none leaves an open block.
    const paragraphs = Array.from({ length: 10 }, (_, i) => `w${i}00z w${i}01z\n\n`);
    const buffered = await page.evaluate((a) => window.stream(a), {
      renderer, mode: "default", markdown: paragraphs.join(""), chunk: paragraphs[0].length,
    });
    assert.deepEqual([buffered.faded.length, buffered.problems], [buffered.seen.length, []], `${renderer}: whole paragraphs`);
    const replaced = await page.evaluate((a) => window.oneShot(a), { renderer, markdown: "w900z w901z\n\nw902z", streamed: paragraphs });
    assert.equal(replaced.ranges, 0, `${renderer}: an update to a finished document was animated`);
    console.log(`ok  - ${renderer}: text that arrives in whole paragraphs fades in, and a later update does not`);

    // Several changes in one update, and a block that is hidden while it looks like a
    // link definition.
    const lists = { softBreaks: true, blockData: true, gfmFootnotes: true };
    for (const [markdown, chunk, config] of [
      ["- w00nz $5 w00pz w00qz_w00rz [w00sz][ref] \n  - ![w011z](x.png) w012z w017z", 4, lists],
      ["- $5 w001z_w002z **\n- (w008z) $5 [^1] [w00cz]:\n - w00ez ", 6, lists],
      ["- w000z w001z [w002z]\n  - w003z w004z [w005z]\n  - w006z w007z", 4, {}],
      ["[w000z]: w001z w002z w003z", 1, {}],
      ["w000z\n\n[w001z]: 1 < 2 w002z", 1, {}],
    ]) {
      const r = await page.evaluate((a) => window.stream(a), { renderer, mode: "default", markdown, chunk, config });
      assert.deepEqual(r.problems, [], `${renderer}: text faded again in ${JSON.stringify(markdown)}`);
    }
    console.log(`ok  - ${renderer}: text does not fade again when much changes in one update`);

    const preload = 400;
    const resumed = await page.evaluate((a) => window.stream(a), { renderer, mode: "default", markdown: DOC, chunk: 11, preload });
    const early = resumed.faded.filter((key) => resumed.preloaded.includes(key.slice(0, 4) + "z"));
    assert.deepEqual([early, resumed.problems], [[], []], `${renderer}: text from before the mount was animated`);
    assert.ok(resumed.faded.length > 0);
    console.log(`ok  - ${renderer}: text from before the mount does not animate, what follows does`);

    await page.emulateMedia({ reducedMotion: "reduce" });
    const still = await page.evaluate((a) => window.stream(a), { renderer, mode: "default", markdown: DOC, chunk: 50 });
    assert.equal(still.ranges, 0, `${renderer}: animated in spite of prefers-reduced-motion`);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    console.log(`ok  - ${renderer}: prefers-reduced-motion switches it off`);
  }

  const { all, link, body } = await page.evaluate(() => window.colors());
  for (const color of [link, body]) {
    assert.ok(all.some((rule) => rule.includes(color)), `no highlight fades to ${color}: ${all}`);
  }
  console.log("ok  - links and body text fade to their own colors");

  const recolored = await page.evaluate(() => window.recolored());
  assert.equal(recolored.settled, 0);
  assert.ok(recolored.last > 0, "text stopped fading after many colors");
  assert.ok(recolored.most <= 64 * 6, `${recolored.most} highlights`);
  assert.equal(recolored.rules, recolored.highlights);
  assert.equal(recolored.left, 0);
  console.log("ok  - text still fades after more colors than the table holds");
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  server.close();
}
