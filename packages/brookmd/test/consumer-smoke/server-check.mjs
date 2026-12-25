// Node ESM resolution + worker-FREE render against the BUILT, PACKED dist.
//
// Run with cwd = a throwaway consumer dir whose node_modules/ contains the
// extracted brookmd tarball plus react/react-dom (run.sh sets this up, once per
// React major, and runs React 19 again with --conditions=react-server). Proves: the published exports map resolves under Node native ESM,
// the `.js`-extensioned relative imports load, the wasm reads off disk via
// node:fs (no Worker, no fetch), and both the string + RSC render paths work.
import assert from "node:assert/strict";

const m = await import("brookmd/server");

for (const k of ["initBrook", "initBrookSync", "isBrookReady", "parseToBlocks", "renderToString"]) {
  assert.ok(typeof m[k] !== "undefined", `brookmd/server missing export: ${k}`);
}
// The React component moved to brookmd/server/react so the core entry stays
// React-free; assert it is NOT on the bare server entry.
assert.equal(typeof m.BrookMarkdownStatic, "undefined", "brookmd/server must not export the React BrookMarkdownStatic");
console.log("ok  - brookmd/server resolved via dist; exports:", Object.keys(m).join(", "));

await m.initBrook();                                  // reads ./wasm/*.wasm via node:fs — no Worker
assert.ok(m.isBrookReady(), "initBrook() did not mark the core ready");
console.log("ok  - initBrook() loaded wasm with no Worker");

const html = m.renderToString("# Hello **world**\n\n- a\n- b\n\n```js\nconst x = 1;\n```");
assert.match(html, /<h1[^>]*>/, "renderToString: no <h1>");
assert.match(html, /<strong[^>]*>world<\/strong>/, "renderToString: no inline emphasis");
assert.match(html, /<ul/, "renderToString: no list");
console.log("ok  - renderToString:", JSON.stringify(html.slice(0, 60)));

// Assembling the document must cost no more than parsing it. V8 is the engine
// where a join that reads its own growing output goes quadratic (~30x the parse).
{
  const md = "word\n\n".repeat(33_334); // ~200 KB of tiny blocks
  const parse = [], render = [];
  for (let i = 0; i < 5; i++) {
    let t = performance.now();
    m.parseToBlocks(md);
    parse.push(performance.now() - t);
    t = performance.now();
    m.renderToString(md);
    render.push(performance.now() - t);
  }
  const median = (xs) => xs.sort((a, b) => a - b)[xs.length >> 1];
  const [p, r] = [median(parse), median(render)];
  assert.ok(r <= p * 3, `renderToString took ${r.toFixed(0)} ms against ${p.toFixed(0)} ms for parseToBlocks`);
  console.log(`ok  - renderToString is linear (${r.toFixed(0)} ms, parse alone ${p.toFixed(0)} ms)`);
}

// A Server Component reads the preset's fields, so it must be the object itself.
assert.equal(m.chatDefaults?.softBreaks, true, "brookmd/server missing chatDefaults");
assert.match(
  m.renderToString("| a |\n|---|\n| x<br>y |", { config: m.chatDefaults }),
  /<td>x<br>y<\/td>/,
  "chatDefaults: <br> in a table cell is not an element",
);
console.log("ok  - chatDefaults from brookmd/server");

// Same reason: brookmd/react is a client module, so a Server Component that wants
// a URL policy for BrookMarkdownStatic has to be able to get it from here.
const policy = m.createUrlPolicy({ images: ["https://cdn.example.com"] });
assert.equal(policy("https://cdn.example.com/a.png", { tag: "img", attr: "src" }), "https://cdn.example.com/a.png");
assert.equal(policy("https://evil.example/a.png", { tag: "img", attr: "src" }), "");
console.log("ok  - createUrlPolicy from brookmd/server");

const mr = await import("brookmd/server/react");
assert.equal(typeof mr.BrookMarkdownStatic, "function", "brookmd/server/react missing BrookMarkdownStatic");
const React = await import("react");
const { createElement } = React;

// `react-dom/server` refuses to load under the react-server condition (there the
// framework's own serializer does the rendering), so that run walks the tree
// itself. Every component reached must be hookless, so calling it is rendering it.
const reactServer = typeof (React.useState ?? React.default?.useState) === "undefined";
assert.equal(reactServer, process.execArgv.includes("--conditions=react-server"), "unexpected React build");
function walk(node) {
  if (node == null || typeof node === "boolean") return "";
  if (Array.isArray(node)) return node.map(walk).join("");
  if (typeof node !== "object") return String(node);
  const { type, props } = node;
  if (typeof type === "function") return walk(type(props));
  if (typeof type !== "string") return walk(props.children); // Fragment
  const inner = props.dangerouslySetInnerHTML?.__html ?? walk(props.children);
  return `<${type}${props.className ? ` class="${props.className}"` : ""}>${inner}</${type}>`;
}
const render = reactServer ? walk : (await import("react-dom/server")).renderToString;

const rsc = render(createElement(mr.BrookMarkdownStatic, {
  content: "## sub *em*\n\n<Note>\nin **side**\n</Note>\n\n```js\nconst x = 1;\n```\n\n---\n",
  config: { componentTags: ["Note"] },
  components: {
    Note: ({ children }) => createElement("aside", null, children),
    Rule: () => createElement("hr", { className: "mine" }),
  },
}));
assert.match(rsc, /class="brook-md"/, "BrookMarkdownStatic: no brook-md root class");
assert.match(rsc, /<h2[^>]*>/, "BrookMarkdownStatic: no <h2>");
assert.match(rsc, /<em[^>]*>em<\/em>/, "BrookMarkdownStatic: no emphasis");
assert.match(rsc, /<aside><p[^>]*>in <strong[^>]*>side<\/strong><\/p><\/aside>/, "component-tag override not applied");
assert.match(rsc, /<hr class="mine"/, "block-kind override not applied");
assert.match(rsc, /brook-code-header[\s\S]*<span class="t-kw">const<\/span>/, "code block not highlighted");
console.log(`ok  - brookmd/server/react BrookMarkdownStatic on React ${React.version ?? React.default?.version}` +
  (reactServer ? " (react-server build)" : ""));

console.log("\nNODE-ESM SERVER + RSC PATH OK (real exports map + built dist + wasm fs-read)");
