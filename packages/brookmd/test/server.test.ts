import { test, expect, beforeAll } from "bun:test";
import { existsSync } from "node:fs";
import type { Block, ListItemData, ParserConfig } from "../src/types-core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { __setSliceMs } from "../src/hi-defer";
import { CodeBlock } from "../src/renderers/CodeBlock";

// Worker-free, synchronous server / static rendering (brookmd/server). Requires
// the compiled WASM (built by `bun run build:wasm`); skips when absent.
const wasmUrl = new URL("../src/wasm/brook_md_core_bg.wasm", import.meta.url);
const haveWasm = existsSync(wasmUrl);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let server: any;
// BrookMarkdownStatic lives in the React subpath so the bare `brookmd/server`
// stays importable with no react installed.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let serverReact: any;
beforeAll(async () => {
  if (!haveWasm) return;
  const mod = "../src/server"; // variable specifier: resolved at runtime, not collection
  server = await import(mod);
  serverReact = await import("../src/server-react");
  await server.initBrook(); // Node path: reads the co-located .wasm off disk
});

test.skipIf(!haveWasm)("brookmd/server is React-free: it does not re-export the React BrookMarkdownStatic", () => {
  // The React component moved to brookmd/server/react so the core entry imports
  // cleanly without react. (Structural react-free guard is in scripts/build.mjs.)
  expect(server.BrookMarkdownStatic).toBeUndefined();
  expect(typeof serverReact.BrookMarkdownStatic).toBe("function");
});

test.skipIf(!haveWasm)("renderToString: worker-free sync HTML string", () => {
  const html = server.renderToString("# Title\n\nHello **world**\n");
  expect(html).toContain("<h1");
  expect(html).toContain("<strong>world</strong>");
  expect(server.isBrookReady()).toBe(true);
});

test.skipIf(!haveWasm)("renderToString: inline component tags emit a real element in the HTML string", () => {
  const html = server.renderToString('Buy <tik symbol="AAPL">A</tik> now\n', {
    config: { inlineComponentTags: ["tik"] },
  });
  expect(html).toContain('<tik symbol="AAPL">A</tik>');
});

test.skipIf(!haveWasm)("renderToString: a block component tag used inline does not eat the following table (P1)", () => {
  const html = server.renderToString("<tik>AAPL</tik> is up.\n\n| a |\n| --- |\n| 1 |\n", {
    config: { componentTags: ["tik"] },
  });
  expect(html).toContain("<table>");
  expect(html).toContain("is up.");
});

test.skipIf(!haveWasm)("BrookMarkdownStatic: emits the brook-md root and dispatches inline components", () => {
  const out = renderToStaticMarkup(
    createElement(serverReact.BrookMarkdownStatic, {
      content: 'Buy <tik symbol="AAPL">**A**</tik> now\n',
      config: { inlineComponentTags: ["tik"] },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      components: { tik: (p: any) => createElement("span", { className: "chip" }, p.children) },
    }),
  );
  expect(out).toContain('class="brook-md"');
  expect(out).toContain('<span class="chip"><strong>A</strong></span>');
});

test.skipIf(!haveWasm)("BrookMarkdownStatic: a block component override receives parsed children (P2)", () => {
  const out = renderToStaticMarkup(
    createElement(serverReact.BrookMarkdownStatic, {
      content: "<Note>\nhello **world**\n</Note>\n",
      config: { componentTags: ["Note"] },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      components: { Note: (p: any) => createElement("aside", { className: "note" }, p.children) },
    }),
  );
  expect(out).toContain('<aside class="note">');
  expect(out).toContain("<strong>world</strong>");
});

test.skipIf(!haveWasm)("BrookMarkdownStatic: no components → byte-identical innerHTML wrapper", () => {
  const out = renderToStaticMarkup(createElement(serverReact.BrookMarkdownStatic, { content: "hi\n" }));
  expect(out).toBe('<div class="brook-md"><div class="brook-block brook-block-paragraph"><p>hi</p></div></div>');
});

// ----- safe raw-HTML sanitizer (end-to-end via real WASM) -----

test.skipIf(!haveWasm)("HTML comments are dropped, not escaped to visible text", () => {
  const html = server.renderToString("Cap <!--mk:marketcap--> here\n");
  expect(html).not.toContain("mk:marketcap");
  expect(html).not.toContain("&lt;!--");
  expect(html).not.toContain("<pre>");
});

test.skipIf(!haveWasm)("htmlAllowlist renders listed inline tags, escapes the rest", () => {
  const html = server.renderToString("H<sub>2</sub>O <div>x</div>\n", {
    config: { htmlAllowlist: ["sub", "sup", "br"] },
  });
  expect(html).toContain("<sub>2</sub>");
  expect(html).toContain("&lt;div&gt;");
});

test.skipIf(!haveWasm)("htmlAttributes: false strips the attributes of raw HTML only", () => {
  const md = 'a<sup class="fixed" title="t">1</sup>[^n] <Cite id="7">c</Cite>\n\n[^n]: note\n';
  const config = { htmlAllowlist: ["sup"], inlineComponentTags: ["Cite"], gfmFootnotes: true };
  expect(server.renderToString(md, { config })).toContain('<sup class="fixed" title="t">1</sup>');
  const html = server.renderToString(md, { config: { ...config, htmlAttributes: false } });
  expect(html).toContain("a<sup>1</sup>");
  expect(html).toContain('<sup class="footnote-ref">');
  expect(html).toContain('<Cite id="7">');
});

test.skipIf(!haveWasm)("empty htmlAllowlist = allow all except dangerous", () => {
  const html = server.renderToString("text <b>x</b> <script>alert(1)</script>\n", {
    config: { htmlAllowlist: [] },
  });
  expect(html).toContain("<b>x</b>");
  expect(html.toLowerCase()).not.toContain("<script");
  expect(html).toContain("alert(1)"); // inert text, not executed
});

test.skipIf(!haveWasm)("dropHtmlTags removes a tag entirely (allow-all otherwise)", () => {
  const html = server.renderToString("a <mk>x</mk> <b>y</b>\n", { config: { dropHtmlTags: ["mk"] } });
  expect(html.toLowerCase()).not.toContain("<mk");
  expect(html).toContain("<b>y</b>");
  expect(html).toContain("x");
});

// ── ParserConfig round-trips over the REAL binary ────────────────────────────
// The four newest flags reach the parser only through `makeParser`'s
// `set*` calls, and this is the only harness that runs a TS `ParserConfig`
// against the actual WASM (worker-core drives a FakeParser; the pool tests
// drive a FakeWorker with synthetic patches). A missing/renamed binding would
// otherwise surface as `p.setX is not a function` at runtime, not in CI.

test.skipIf(!haveWasm)("config.softBreaks: a soft line break becomes <br> (off by default)", () => {
  const md = "a\nb\n";
  expect(server.renderToString(md)).toBe("<p>a\nb</p>\n");
  expect(server.renderToString(md, { config: { softBreaks: true } })).toBe("<p>a<br>\nb</p>\n");
});

test.skipIf(!haveWasm)("config.cjkFriendly: emphasis and bare URLs next to CJK text (off by default)", () => {
  const md = "**注意：**请看https://example.com/a。谢谢\n";
  expect(server.renderToString(md)).toContain("**注意：**请看https://example.com/a。谢谢");
  const on = server.renderToString(md, { config: { cjkFriendly: true } });
  expect(on).toContain("<strong>注意：</strong>请看<a href=\"https://example.com/a\"");
  expect(on).toContain("</a>。谢谢</p>");
  expect(server.renderToString(md, { config: server.chatDefaults })).toContain("<strong>注意：</strong>");
});

test.skipIf(!haveWasm)("config.footnoteIdPrefix: two messages on one page share no footnote ids", () => {
  const md = "a[^x] b[^y] c[^x]\n\n[^x]: X\n\n[^y]: Y\n";
  const render = (footnoteIdPrefix?: string): string =>
    server.renderToString(md, { config: { gfmFootnotes: true, footnoteIdPrefix } });
  const ids = (html: string): string[] => [...html.matchAll(/ id="([^"]*)"/g)].map((m) => m[1]!);
  expect(ids(render())).toEqual(["fnref-1", "fnref-2", "fnref-1-2", "fn-1", "fn-2"]);
  expect(render("")).toBe(render());

  const [one, two] = [render("msg_1"), render("msg_2")];
  expect(ids(one)).toEqual(["fnref-msg_1-1", "fnref-msg_1-2", "fnref-msg_1-1_2", "fn-msg_1-1", "fn-msg_1-2"]);
  expect(ids(one).filter((id) => ids(two).includes(id))).toEqual([]);
  // Every footnote link leads to an id in its own message.
  for (const html of [one, two]) {
    const targets = [...html.matchAll(/href="#([^"]*)"/g)].map((m) => m[1]!);
    expect(targets).toHaveLength(6);
    expect(targets.filter((t) => !ids(html).includes(t))).toEqual([]);
  }

  // A numeric id from untyped code is read as text instead of crashing.
  for (const id of [123, 0]) {
    expect(render(id as unknown as string)).toBe(render(String(id)));
    expect(ids(render(id as unknown as string))).toContain(`fn-${id}--1`);
  }
  expect(render(null as unknown as string)).toBe(render());

  // Nothing but [A-Za-z0-9_-] reaches the attribute.
  expect(render('"><img src=x onerror=alert(1)>')).toBe(render("imgsrcxonerroralert1"));
});

test.skipIf(!haveWasm)("config.allowSchemes: ['file'] un-blocks file: links; javascript: stays non-overridable", () => {
  const md = "[doc](file:///etc/hosts)\n";
  // Default policy neutralizes the href to "#"…
  expect(server.renderToString(md)).toContain('href="#"');
  // …and the opt-in un-blocklist lets exactly that one scheme through.
  expect(server.renderToString(md, { config: { allowSchemes: ["file"] } })).toContain(
    'href="file:///etc/hosts"',
  );
  // The script-executing tier ignores the list (documented silent no-op).
  const js = server.renderToString("[x](javascript:alert(1))\n", {
    config: { allowSchemes: ["javascript"] },
  });
  expect(js).toContain('href="#"');
  expect(js).not.toContain("javascript:");
});

test.skipIf(!haveWasm)("config.lenientLists: 6+ columns of marker padding stay list text, not indented code", () => {
  const md = "-       const value = 1;\n";
  // Strict CommonMark (§5.2): the over-indent opens an indented code block.
  expect(server.renderToString(md)).toContain("<pre><code>");
  const on = server.renderToString(md, { config: { lenientLists: true } });
  expect(on).toBe("<ul>\n<li>const value = 1;</li>\n</ul>\n");
  expect(on).not.toContain("<pre>");
});

test.skipIf(!haveWasm)("config.blockHtml: block-level raw HTML renders only with the sanitizer engaged", () => {
  const md = "<details>\n<summary>More</summary>\n</details>\n";
  const escaped = "<pre><code>&lt;details&gt;\n&lt;summary&gt;More&lt;/summary&gt;\n&lt;/details&gt;\n</code></pre>\n";
  // Sanitizer engaged (htmlAllowlist: []) but blockHtml off → still escaped.
  expect(server.renderToString(md, { config: { htmlAllowlist: [] } })).toBe(escaped);
  // Sanitizer engaged + blockHtml on → real elements (CommonMark HTML block type 6).
  expect(server.renderToString(md, { config: { htmlAllowlist: [], blockHtml: true } })).toBe(
    "<details>\n<summary>More</summary>\n</details>\n",
  );
  // blockHtml alone does nothing — it only extends an engaged sanitizer.
  expect(server.renderToString(md, { config: { blockHtml: true } })).toBe(escaped);
});

test.skipIf(!haveWasm)("CodeBlockData.meta: the info-string remainder crosses the boundary (always on, no data-meta attr)", () => {
  const blocks = server.parseToBlocks('```ts title="src/main.ts"\nconst x = 1;\n```\n');
  const code = blocks.find((b: Block) => b.kind.type === "CodeBlock");
  expect(code).toBeDefined();
  // `lang` is the first word, `meta` the RAW remainder — both without blockData.
  expect(code.kind.data.lang).toBe("ts");
  expect(code.kind.data.meta).toBe('title="src/main.ts"');
  // Only `lang` reaches the HTML: there is deliberately no data-meta attribute.
  expect(code.html).toContain('data-lang="ts"');
  expect(code.html).not.toContain("data-meta");
});

test.skipIf(!haveWasm)("ListItemData.start: per-item source offsets appear only with blockData on", () => {
  const md = "- alpha\n- beta\n";
  const listOf = (opts?: { config?: ParserConfig }) =>
    server.parseToBlocks(md, opts).find((b: Block) => b.kind.type === "List");

  const on = listOf({ config: { blockData: true } });
  expect(on.kind.data.items.map((i: ListItemData) => i.html)).toEqual(["alpha", "beta"]);
  // Document-absolute byte offset of each item's marker: `- alpha\n` is 8 bytes.
  expect(on.kind.data.items.map((i: ListItemData) => i.start)).toEqual([0, 8]);
  expect(md.slice(on.kind.data.items[1].start)).toBe("- beta\n");

  // Default-off contract: kind.data is exactly { ordered } — no start, no items.
  expect(listOf().kind.data).toEqual({ ordered: false });
});

// ── renderToString document assembly ─────────────────────────────────────────

/** The straightforward join `renderToString` has to reproduce byte for byte. */
function referenceJoin(blocks: Block[]): string {
  let out = "";
  for (const b of blocks) {
    if (out.length > 0 && !out.endsWith("\n")) out += "\n";
    out += b.html;
  }
  if (out.length > 0 && !out.endsWith("\n")) out += "\n";
  return out;
}

test.skipIf(!haveWasm)("renderToString joins blocks exactly like the reference cr() rule", () => {
  const cases: { md: string; config?: ParserConfig }[] = [
    { md: "" },
    { md: "\n\n" },
    { md: "one" },
    { md: "# T\n\npara\n\n- a\n- b\n\n```js\nx\n```\n\n> q\n\n| a |\n| - |\n| 1 |\n\n---\n" },
    // Empty-html blocks: leading, between, consecutive, trailing, and alone.
    { md: "<!-- a -->\n\none\n\n<!-- b -->\n\n<!-- c -->\n\ntwo\n\n<!-- d -->\n" },
    { md: "<!-- only -->\n" },
    // Raw HTML blocks carry their own trailing newline.
    { md: "a\n\n<div>x</div>\n\nb\n\n<div>y</div>\n\n<div>z</div>\n", config: { unsafeHtml: true } },
    { md: "x[^1]\n\n$$\ny\n$$\n\n[^1]: note\n", config: { gfmFootnotes: true, gfmMath: true } },
  ];
  let sawEmpty = false;
  let sawNewline = false;
  for (const { md, config } of cases) {
    const blocks: Block[] = server.parseToBlocks(md, { config });
    sawEmpty ||= blocks.some((b) => b.html === "");
    sawNewline ||= blocks.some((b) => b.html.endsWith("\n"));
    expect(server.renderToString(md, { config })).toBe(referenceJoin(blocks));
  }
  // Guard the guard: both awkward block shapes really occurred.
  expect([sawEmpty, sawNewline]).toEqual([true, true]);
});

test.skipIf(!haveWasm)("renderToString stays linear on a document of many small blocks", () => {
  const md = "word\n\n".repeat(Math.ceil(200_000 / 6)); // ~200 KB, ~33k blocks
  const parse: number[] = [];
  const render: number[] = [];
  // Interleaved, so a load spike on the machine lands on both sides.
  for (let i = 0; i < 5; i++) {
    let t = performance.now();
    server.parseToBlocks(md);
    parse.push(performance.now() - t);
    t = performance.now();
    server.renderToString(md);
    render.push(performance.now() - t);
  }
  const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
  // Rendering is a parse plus a join. (The quadratic join this replaced only
  // showed under V8; the consumer smoke test repeats the check there.)
  expect(median(render)).toBeLessThan(median(parse) * 3);
}, 60_000);

// ── BrookMarkdownStatic: highlighted code blocks ─────────────────────────────

/** Static markup of `md` without the root `<div class="brook-md">` around it. */
function staticInner(md: string, props: Record<string, unknown> = {}): string {
  const out = renderToStaticMarkup(createElement(serverReact.BrookMarkdownStatic, { content: md, ...props }));
  return out.slice('<div class="brook-md">'.length, -"</div>".length);
}

test.skipIf(!haveWasm)("BrookMarkdownStatic: a code block is the live renderer's settled markup, Copy disabled", () => {
  const sources = [
    '```ts title="a.ts"\nconst a: string = "<b>&amp;</b>"; // done\n```\n',
    "```python\ndef f(x):\n    return x + 1\n```\n",
    "```nosuchlang\na < b && c\n```\n",
    "```\nplain\n```\n",
    "    indented\n",
    "```js\n```\n", // empty: no source to highlight
  ];
  // A sibling suite may have left a `window` behind, which would put the live
  // renderer on its time-sliced path; give the slice room to finish.
  __setSliceMs(60_000);
  try {
    for (const md of sources) {
      for (const blockData of [false, true]) {
        const config = { blockData };
        const [block] = server.parseToBlocks(md, { config });
        const code = (block.kind.data as { code?: string }).code;
        const live = renderToStaticMarkup(createElement(CodeBlock, { html: block.html, open: false, code }));
        const got = staticInner(md, { config });
        expect(got).toContain(' aria-live="polite" disabled="">');
        expect(got.replace(' disabled=""', "")).toBe(live);
      }
    }
  } finally {
    __setSliceMs();
  }
  expect(staticInner(sources[0])).toContain('<span class="t-kw">const</span>');
});

test.skipIf(!haveWasm)("BrookMarkdownStatic: code and language text cannot inject markup", () => {
  const out = staticInner('```"><img/src=x/onerror=alert(1)>\n</code></pre><script>alert(1)</script>\n```\n');
  expect(out).not.toContain("<img");
  expect(out).not.toContain("<script");
  expect(out).toContain("&lt;script&gt;");
});

test.skipIf(!haveWasm)("BrookMarkdownStatic: hostile code cannot stall the synchronous render", () => {
  // 195 KB of `$` in php fences took about 19 s when each `$` rescanned the run.
  const md = ("```php\n" + "$".repeat(39_000) + "\n```\n\n").repeat(5);
  const t0 = performance.now();
  renderToStaticMarkup(createElement(serverReact.BrookMarkdownStatic, { content: md }));
  expect(performance.now() - t0).toBeLessThan(4_000);
});

test.skipIf(!haveWasm)("BrookMarkdownStatic: pre / code / CodeBlock overrides still take over code blocks", () => {
  const md = "```js\nlet a;\n```\n";
  const viaPre = staticInner(md, {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    components: { pre: (p: any) => createElement("pre", { className: "mine" }, p.children) },
  });
  expect(viaPre).toContain('<div class="brook-block brook-block-codeblock"><pre class="mine"><code');
  const viaKind = staticInner(md, {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    components: { CodeBlock: (p: any) => createElement("samp", null, p.language + ":" + p.text) },
  });
  expect(viaKind).toBe("<samp>js:let a;\n</samp>");
});

// ── BrookMarkdownStatic: urlTransform / decorators ───────────────────────────

test.skipIf(!haveWasm)("BrookMarkdownStatic: urlTransform applies without components, and is scheme-checked after", () => {
  const md = "![d](https://evil.test/q?d=1) [l](https://a.test/)\n";
  const out = staticInner(md, { urlTransform: (url: string) => "https://proxy.test/?u=" + encodeURIComponent(url) });
  expect(out).toContain('src="https://proxy.test/?u=https%3A%2F%2Fevil.test%2Fq%3Fd%3D1"');
  expect(out).toContain('href="https://proxy.test/?u=https%3A%2F%2Fa.test%2F"');
  expect(staticInner(md, { urlTransform: () => "javascript:alert(1)" })).not.toContain("javascript:");
});

test.skipIf(!haveWasm)("BrookMarkdownStatic: a finished task stays ticked when a transform is on", () => {
  const md = "- [x] done\n- [ ] not done\n";
  const boxes = (props: Record<string, unknown>) => staticInner(md, props).match(/<input[^>]*>/g)?.map((b) => [/checked/.test(b), /disabled/.test(b)]);
  expect(boxes({ urlTransform: (url: string) => url })).toEqual([[true, true], [false, true]]);
  expect(boxes({ urlTransform: (url: string) => url, config: { a11y: true } })).toEqual([[true, true], [false, true]]);
});

test.skipIf(!haveWasm)("BrookMarkdownStatic: transforms reach the children of a component-tag override", () => {
  const out = staticInner("<think>\nsee ![d](https://evil.test/q) ACME\n</think>\n", {
    config: { componentTags: ["think"] },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    components: { think: (p: any) => createElement("aside", null, p.children) },
    urlTransform: () => "/blocked",
    decorators: [{ match: /ACME/g, replace: (t: string) => createElement("mark", null, t) }],
  });
  expect(out).toContain("<aside>");
  expect(out).not.toContain("evil.test");
  expect(out).toContain('src="/blocked"');
  expect(out).toContain("<mark>ACME</mark>");
});

test.skipIf(!haveWasm)("BrookMarkdownStatic: decorators alone, and an empty list, behave", () => {
  const decorators = [{ match: /hi/g, replace: (t: string) => createElement("mark", null, t) }];
  expect(staticInner("hi there\n", { decorators })).toContain("<mark>hi</mark> there");
  expect(staticInner("hi there\n", { decorators: [] })).toBe(staticInner("hi there\n"));
});
