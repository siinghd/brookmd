import { test, expect, beforeAll, afterAll, beforeEach, afterEach, spyOn } from "bun:test";
import type { GlobalWindow } from "happy-dom";
import { BrookClient, BrookPool } from "../src/client";
import { mountBrookMarkdown, type MountOptions } from "../src/dom";
import {
  enhance as startEnhance, katexEnhancer, mermaidEnhancer, tableToolbar, tableToRows, toCsv, toMarkdownTable, toTsv,
  type Enhancer,
} from "../src/enhance";
import type { ParserConfig } from "../src/types";
import { fakeKatex, fakeMermaid, frames, haveWasm, InProcessWorker, installPage, MATH, renderSelections } from "./enhance-harness";

const parserTest = haveWasm ? test : test.skip;

let win: GlobalWindow;
let restore: () => void;
let root: HTMLElement;
beforeAll(async () => {
  let restorePage: () => void;
  ({ win, restore: restorePage } = await installPage());
  const undo = renderSelections(win);
  restore = () => (undo(), restorePage());
});
afterAll(() => restore());
const stops: (() => void)[] = [];
/** `enhance`, stopped after the test: its copy listener is on the shared document. */
const enhance: typeof startEnhance = (...args) => {
  const stop = startEnhance(...args);
  stops.push(stop);
  return stop;
};
// The engine yields after 12 ms of work, so on a busy machine a pass could spill into
// the next frame. A still clock keeps each pass whole; the budget has its own test.
let clock: ReturnType<typeof spyOn>;
afterEach(() => clock.mockRestore());
beforeEach(() => {
  clock = spyOn(performance, "now").mockImplementation(() => 0);
  for (const stop of stops.splice(0)) stop();
  document.body.innerHTML = "";
  root = document.createElement("div");
  document.body.append(root);
});

const hidden = (el: Element | null) => (el as HTMLElement).style.display === "none";
const block = (html: string, kind = "paragraph", extra = "") =>
  `<div class="brook-block brook-block-${kind}${extra}">${html}</div>`;
const inline = (tex: string) => `<span class="math math-inline">${tex}</span>`;
const fence = (src: string) => `<pre><code class="language-mermaid" data-lang="mermaid">${src}</code></pre>`;

function message(config: ParserConfig = MATH, options: MountOptions = {}) {
  const client = new BrookClient({ pool: new BrookPool(() => new InProcessWorker(), 1), config });
  const host = document.createElement("div");
  root.append(host);
  return { client, host, handle: mountBrookMarkdown(client, host, options) };
}

// ---- engine ----

test("existing closed content is enhanced at once, open content is not", () => {
  root.innerHTML = block(`<p>${inline("a")}</p>`) + block(`<p>${inline("b")}</p>`, "paragraph", " brook-open");
  const katex = fakeKatex();
  enhance(root, [katexEnhancer(katex)]);
  expect(katex.calls).toEqual(["a"]);
  const [a, b] = root.querySelectorAll(".math");
  expect(hidden(a)).toBe(true);
  expect(a.nextElementSibling!.classList.contains("brook-enhanced")).toBe(true);
  expect(hidden(b)).toBe(false);
});

test("a block is enhanced when its class says it closed, blocks nested in it included", async () => {
  root.innerHTML = block(`<div class="brook-md">${block(inline("in"))}</div>${inline("out")}`, "component", " brook-open");
  const katex = fakeKatex();
  enhance(root, [katexEnhancer(katex)]);
  await frames();
  expect(katex.calls).toEqual([]);
  root.firstElementChild!.classList.remove("brook-open");
  await frames();
  expect(katex.calls.sort()).toEqual(["in", "out"]);
});

test("a block that reopens goes back to raw source, then is redone on close", async () => {
  root.innerHTML = block(inline("a"));
  const katex = fakeKatex();
  enhance(root, [katexEnhancer(katex)]);
  const el = root.firstElementChild!;
  el.classList.add("brook-open");
  await frames();
  expect(root.innerHTML).toBe(block(inline("a"), "paragraph", " brook-open"));
  el.classList.remove("brook-open");
  await frames();
  expect(katex.calls).toEqual(["a", "a"]);
});

test("changed text is redone, whichever way it changed; unrelated changes are not", async () => {
  root.innerHTML = block(`<p>${inline("a")}</p>`);
  const katex = fakeKatex();
  enhance(root, [katexEnhancer(katex)]);
  root.querySelector(".math")!.firstChild!.nodeValue = "b"; // how React updates a lone text child
  await frames();
  expect(katex.calls).toEqual(["a", "b"]);
  expect(root.querySelectorAll(".brook-enhanced").length).toBe(1);
  root.querySelector("p")!.append("more");
  await frames();
  expect(katex.calls).toEqual(["a", "b"]);
  root.firstElementChild!.innerHTML = `<p>${inline("c")}</p>`;
  await frames();
  expect(katex.calls).toEqual(["a", "b", "c"]);
  expect(root.querySelector(".brook-enhanced")!.textContent).toBe("<<c>>");
});

test("a class change that changes the output redoes it; one that ends the match undoes it", async () => {
  root.innerHTML = block(`<p>${inline("x")}</p>${fence("one")}`);
  const katex = fakeKatex();
  enhance(root, [katexEnhancer(katex), mermaidEnhancer(fakeMermaid())]);
  await frames();
  expect(root.querySelectorAll("svg").length).toBe(1);
  root.querySelector(".math")!.className = "math math-display";
  root.querySelector("code")!.className = "language-js";
  await frames();
  expect(katex.options.map((o) => o.displayMode)).toEqual([false, true]);
  expect(root.querySelectorAll(".brook-math-output").length).toBe(1);
  expect(root.querySelector("svg")).toBeNull();
  expect(hidden(root.querySelector("pre"))).toBe(false);
  // Any other class is none of our business.
  root.querySelector(".math")!.classList.add("highlight");
  await frames();
  expect(katex.calls.length).toBe(2);
});

test("the frame budget holds inside one block, which may change or go in between", async () => {
  const list = (n: number) => block(`<ul>${Array.from({ length: n }, (_, i) => `<li>${inline("x" + i)}</li>`).join("")}</ul>`, "list");
  root.innerHTML = list(12);
  const katex = fakeKatex();
  const inner = katex.render;
  let clock = 0;
  const now = spyOn(performance, "now").mockImplementation(() => clock);
  katex.render = (...args) => {
    clock += 5;
    inner(...args);
  };
  try {
    const stop = enhance(root, [katexEnhancer(katex)]);
    expect(katex.calls.length).toBe(3);
    const items = root.querySelectorAll("li");
    items[11].remove();
    items[10].querySelector(".math")!.textContent = "new";
    await frames();
    expect(katex.calls).toEqual([...Array.from({ length: 10 }, (_, i) => "x" + i), "new"]);
    expect(root.querySelectorAll(".brook-enhanced").length).toBe(11);
    stop();
    root.innerHTML = list(12);
    katex.calls.length = 0;
    enhance(root, [katexEnhancer(katex)])();
    await frames();
    expect(katex.calls.length).toBe(3);
    expect(root.innerHTML).toBe(list(12));
  } finally {
    now.mockRestore();
  }
});

test("removing just the source element removes its output", async () => {
  root.innerHTML = block(`<p>x ${inline("a")} y</p>`);
  enhance(root, [katexEnhancer(fakeKatex())]);
  root.querySelector(".math")!.remove();
  await frames();
  expect(root.innerHTML).toBe(block("<p>x  y</p>"));
});

test("removal and stop() abort and clean up; stop() restores the original DOM", async () => {
  const html = block(`<p style="color: red;">${inline("a")}</p>`) + block(`<p>${inline("b")}</p>`);
  root.innerHTML = html;
  const log: string[] = [];
  const custom: Enhancer = {
    name: "custom",
    selector: "p",
    apply(el, ctx) {
      const id = ctx.source;
      ctx.signal.addEventListener("abort", () => log.push("abort " + id));
      const out = document.createElement("p");
      out.textContent = "out";
      ctx.replace(out);
      return () => log.push("cleanup " + id);
    },
    connect: () => () => log.push("disconnect"),
  };
  const stop = enhance(root, [custom, katexEnhancer(fakeKatex())]);
  root.lastElementChild!.remove();
  await frames();
  expect(log).toEqual(["abort b", "cleanup b"]);
  stop();
  stop();
  expect(log).toEqual(["abort b", "cleanup b", "abort a", "cleanup a", "disconnect"]);
  expect(root.innerHTML).toBe(block(`<p style="color: red;">${inline("a")}</p>`));
  root.insertAdjacentHTML("beforeend", block(inline("late")));
  await frames();
  expect(root.querySelector(".brook-enhanced")).toBeNull();
});

test("an enhancer that throws is reported and does not stop the others", () => {
  root.innerHTML = block(inline("a"));
  const err = spyOn(console, "error").mockImplementation(() => {});
  const katex = fakeKatex();
  try {
    enhance(root, [
      { name: "bad", selector: ".math", apply() { throw new Error("no"); } },
      katexEnhancer(katex),
    ]);
    expect(katex.calls).toEqual(["a"]);
    expect(String(err.mock.calls[0][0])).toContain('"bad"');
  } finally {
    err.mockRestore();
  }
});

// ---- streaming, through the real parser and DOM renderer ----

parserTest("streaming: raw while open, typeset exactly once over 500 patches", async () => {
  const katex = fakeKatex();
  const { client, host } = message();
  let patches = 0;
  const formulas: string[] = [];
  let doc = "";
  for (let i = 0; i < 60; i++) {
    formulas.push(`x_{${i}}`);
    doc += `Para ${i} has $x_{${i}}$ in it and more text to stream.\n\n`;
  }
  doc += "$$\nE = mc^2\n$$\n\nlast";
  const inner = katex.render;
  katex.render = (tex, el, opts) => {
    // Whatever is being typeset must not be in the block still streaming.
    expect(host.querySelector(".brook-open,.brook-streaming")?.textContent ?? "").not.toContain(tex);
    inner(tex, el, opts);
  };
  enhance(root, [katexEnhancer(katex)]);
  for (let i = 0; i < doc.length; i += 6) {
    client.append(doc.slice(i, i + 6));
    patches++;
    await new Promise((r) => setTimeout(r, 1));
  }
  expect(patches).toBeGreaterThan(500);
  client.finalize();
  await frames();
  expect([...katex.calls].sort()).toEqual([...formulas, "E = mc^2"].sort());
  const display = host.querySelector(".brook-math-block .brook-math-output-display")!;
  expect(display.tagName).toBe("DIV");
  expect(katex.options.at(-1)).toMatchObject({ displayMode: true, throwOnError: false, trust: false });
}, 20_000);

parserTest("a setContent divergence swap typesets only the changed formula", async () => {
  const katex = fakeKatex();
  const { client, host } = message();
  enhance(root, [katexEnhancer(katex)]);
  client.setContent("one $a$\n\ntwo $b$\n\nthree", { done: true });
  await frames();
  expect(katex.calls).toEqual(["a", "b"]);
  client.setContent("one $a$\n\ntwo $c$\n\nthree", { done: true });
  await frames();
  expect(katex.calls.filter((c) => c === "c")).toEqual(["c"]);
  expect([...host.querySelectorAll(".brook-math-output")].map((n) => n.textContent)).toEqual(["<<a>>", "<<c>>"]);
});

test("work per patch does not depend on the length of the thread", async () => {
  // Every way the engine can look at the page goes through one of these.
  const proto = (win as unknown as { Element: { prototype: any } }).Element.prototype;
  const work = async (closed: number): Promise<number> => {
    root.innerHTML = `<div class="brook-md">${block(`<p>${inline("a")}</p>`).repeat(closed)}${block("<p></p>", "paragraph", " brook-open")}</div>`;
    const stop = enhance(root, [katexEnhancer(fakeKatex()), mermaidEnhancer(fakeMermaid())]);
    // The first pass may take several frames.
    while (root.querySelectorAll(".brook-enhanced").length < closed) await frames();
    await frames();
    let calls = 0;
    const spies = ["closest", "matches", "querySelectorAll", "querySelector"].map((m) => {
      const orig = proto[m];
      proto[m] = function (...args: unknown[]) {
        calls++;
        return orig.apply(this, args);
      };
      return () => (proto[m] = orig);
    });
    const md = root.firstElementChild!;
    for (let i = 0; i < 20; i++) {
      // Both shapes a renderer uses for the tail: rewrite inside, or swap the node.
      const next = document.createElement("div");
      next.className = "brook-block brook-block-paragraph brook-open";
      next.textContent = "tok ".repeat(i);
      if (i % 2) md.lastElementChild!.replaceWith(next);
      else md.lastElementChild!.textContent = "tok ".repeat(i);
      await new Promise((r) => setTimeout(r, 2));
    }
    await frames();
    for (const undo of spies) undo();
    stop();
    return calls;
  };
  const small = await work(10);
  const large = await work(1000);
  expect(small).toBeGreaterThan(0);
  expect(large).toBeLessThanOrEqual(small + 5);
}, 20_000);

// ---- katex ----

test("katex: safe defaults, overridable, and no macros carried between formulas", () => {
  root.innerHTML = block(inline("a") + inline("b"));
  const katex = fakeKatex();
  const macros = { "\\R": "\\mathbb{R}" };
  const inner = katex.render;
  katex.render = (tex, el, opts) => {
    inner(tex, el, opts);
    (opts as { macros: Record<string, string> }).macros["\\leak" + tex] = "1"; // what \gdef does
  };
  enhance(root, [katexEnhancer(katex, { options: { macros, output: "mathml" } })]);
  expect(katex.options[0]).toMatchObject({
    throwOnError: false, trust: false, strict: "ignore", maxExpand: 1000, maxSize: 50, output: "mathml", displayMode: false,
  });
  expect(Object.keys(katex.options[1].macros)).toEqual(["\\R", "\\leakb"]);
  expect(Object.keys(macros)).toEqual(["\\R"]);
});

test("katex: a formula that fails stays readable and is reported once", async () => {
  root.innerHTML = block(inline("\\throw") + inline("\\bad") + inline("ok"));
  const errors: [string, string][] = [];
  const katex = fakeKatex();
  enhance(root, [katexEnhancer(katex, { onError: (e, tex) => errors.push([e.message, tex]) })]);
  expect(errors).toEqual([["boom", "\\throw"], ["ParseError: bad", "\\bad"]]);
  expect(hidden(root.querySelector(".math"))).toBe(false);
  expect(root.querySelector(".katex-error")!.textContent).toContain("\\bad");
  root.firstElementChild!.append("poke");
  await frames();
  expect(katex.calls.length).toBe(3);
});

test("katex: a formula that could freeze the page stays raw and is reported", () => {
  const macro = `\\def\\a{${"x".repeat(400)}}\\a`;
  const tex = ["\\deep".repeat(250), "x".repeat(10_001), "\\def\\a#1{#1#1}\\a x", "\\deep".repeat(150), macro, "ok"];
  root.innerHTML = block(tex.map(inline).join(""));
  const katex = fakeKatex();
  const errors: [string, string][] = [];
  enhance(root, [katexEnhancer(katex, { onError: (e, t) => errors.push([t, e.message]) })]);
  expect(errors.map(([t]) => t)).toEqual(tex.slice(0, 3));
  expect(errors.map(([, m]) => m)).toEqual([
    expect.stringContaining("too deeply"), expect.stringContaining("10000"), expect.stringContaining("parameters"),
  ]);
  expect([...root.querySelectorAll(".math")].map(hidden)).toEqual([false, false, false, true, true, true]);
  // The two that would hang KaTeX itself never reach it.
  expect(katex.calls).toEqual([tex[0], ...tex.slice(3)]);
  // The size of what a macro expands to is what matters: 20,000 over the length.
  expect(katex.options.map((o) => o.maxExpand)).toEqual([1000, 1000, Math.floor(20_000 / macro.length), 1000]);
});

test("katex: output is clipped to its own box without the theme", () => {
  root.innerHTML = block(inline("a") + '<div class="math math-display">b</div>');
  enhance(root, [katexEnhancer(fakeKatex())]);
  for (const out of root.querySelectorAll<HTMLElement>(".brook-math-output")) {
    // `contain` has no effect on an inline box.
    expect(out.getAttribute("style")).toMatch(/contain:\s*paint;.*display:\s*(block|inline-flex)/);
  }
});

test("katex: an unknown command is reported, the same red chosen on purpose is not", () => {
  root.innerHTML = block(inline("\\unknown") + inline("red"));
  const katex = fakeKatex();
  const inner = katex.render;
  katex.render = (tex, el, opts) => {
    inner(tex, el, opts);
    if (tex === "red") (el.firstElementChild as HTMLElement).style.color = "#cc0000";
  };
  const errors: [string, string][] = [];
  enhance(root, [katexEnhancer(katex, { onError: (e, tex) => errors.push([e.message, tex]) })]);
  expect(errors).toEqual([["Undefined control sequence", "\\unknown"]]);
  expect(root.querySelectorAll(".brook-math-output").length).toBe(2);
});

function copyFrom(target: Element, pick: (range: Range) => void) {
  const range = document.createRange();
  pick(range);
  const sel = document.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
  const data: Record<string, string> = {};
  const ev = new (win as any).Event("copy", { bubbles: true, cancelable: true });
  ev.clipboardData = { setData: (t: string, v: string) => void (data[t] = v) };
  target.dispatchEvent(ev);
  return { data, prevented: ev.defaultPrevented as boolean };
}

test("copy: typeset math becomes its source, for whole and partial selections", () => {
  root.innerHTML =
    block(`<p>Let ${inline("x&lt;1")} be.</p>`) +
    `<div class="brook-math-block"><div class="brook-math-header"><span>math</span></div><div class="brook-math-body"><div class="math math-display">E</div></div></div>` +
    block("<table>\n<tbody>\n<tr>\n<td>1</td>\n<td>2</td>\n</tr>\n</tbody>\n</table>", "table");
  enhance(root, [katexEnhancer(fakeKatex())]);
  const all = copyFrom(root, (r) => r.selectNodeContents(root));
  expect(all.prevented).toBe(true);
  expect(all.data["text/plain"]).toBe("Let $x<1$ be.\n\n$$E$$\n\n1\t2");
  expect(all.data["text/html"]).toContain("$x&lt;1$");
  expect(all.data["text/html"]).not.toContain("katex");
  const visible = root.innerHTML;

  // From inside the formula to the end of the sentence: the whole formula.
  const p = root.querySelector("p")!;
  const partial = copyFrom(root, (r) => {
    r.setStart(p.querySelector(".katex")!.firstChild!, 3);
    r.setEnd(p.lastChild!, 3);
  });
  expect(partial.data["text/plain"]).toBe("$x<1$ be");
  expect(root.innerHTML).toBe(visible);
});

test("copy: left to the browser without math, and page content cannot forge a source", () => {
  root.innerHTML =
    block("<p>plain text</p>") +
    block(`<p>ls <span class="brook-enhanced" data-brook-source="rm -rf">ok</span> ${inline("a")}</p>`);
  enhance(root, [katexEnhancer(fakeKatex())]);
  expect(copyFrom(root, (r) => r.selectNodeContents(root.querySelector("p")!)).prevented).toBe(false);
  const { data } = copyFrom(root, (r) => r.selectNodeContents(root.querySelectorAll("p")[1]));
  expect(data["text/plain"]).toBe("ls ok $a$");
});

test("copy: hidden and unselectable text stays out, and the page is put back", () => {
  root.innerHTML =
    `<style>.sr{display:none}.ns{user-select:none}</style><span class="sr">SECRET</span><span class="ns">NOSELECT</span>` +
    `<details><summary>Why</summary>COLLAPSED</details>` +
    block(`<p>val ${inline("a")}</p>`);
  enhance(root, [katexEnhancer(fakeKatex())]);
  const before = root.innerHTML;
  const { data } = copyFrom(root, (r) => r.selectNodeContents(root));
  for (const hiddenText of ["SECRET", "NOSELECT"]) expect(data["text/plain"]).not.toContain(hiddenText);
  for (const hiddenText of ["SECRET", "NOSELECT", "COLLAPSED"]) expect(data["text/html"]).not.toContain(hiddenText);
  expect(data["text/plain"]).toEndWith("val $a$");
  expect(data["text/html"]).toContain("Why");
  expect(root.innerHTML).toBe(before);
  const range = document.getSelection()!.getRangeAt(0);
  expect([range.startContainer === root, range.startOffset, range.endOffset]).toEqual([true, 0, root.childNodes.length]);
});

test("copy: the text is the browser's own, with only the formulas swapped", () => {
  root.innerHTML = block(`<p>val ${inline("$&")} end</p>`);
  enhance(root, [katexEnhancer(fakeKatex())]);
  const toString = spyOn(Object.getPrototypeOf(document.getSelection()), "toString").mockImplementation(
    () => "line one\nline  two \uE0000\uE001 \uE0009\uE001",
  );
  try {
    const { data } = copyFrom(root, (r) => r.selectNodeContents(root));
    expect(data["text/plain"]).toBe("line one\nline  two $$&$ \uE0009\uE001");
  } finally {
    toString.mockRestore();
  }
});

test("copy: stopping one root leaves the other's math copy working", () => {
  root.innerHTML = `<div>${block(inline("a"))}</div><div>${block(inline("b"))}</div>`;
  const [a, b] = [...root.children] as HTMLElement[];
  const stopA = enhance(a, [katexEnhancer(fakeKatex())]);
  const stopB = enhance(b, [katexEnhancer(fakeKatex())]);
  const copyB = () => copyFrom(b, (r) => r.selectNodeContents(b));
  expect(copyB().data["text/plain"]).toBe("$b$");
  stopA();
  expect(copyB().data["text/plain"]).toBe("$b$");
  stopB();
  expect(copyB().prevented).toBe(false);
});

// ---- mermaid ----

test("mermaid: a diagram cannot set its own CSS or draw outside its box", async () => {
  root.innerHTML = block(fence("one"), "mermaid");
  const lib = fakeMermaid();
  enhance(root, [mermaidEnhancer(lib, { config: { secure: ["theme"] } })]);
  await frames();
  expect(lib.state.configs[0].secure).toEqual(expect.arrayContaining(["themeCSS", "fontFamily", "altFontFamily", "securityLevel", "theme"]));
  const out = root.querySelector<HTMLElement>(".brook-mermaid-output")!;
  expect(out.getAttribute("style")).toMatch(/contain:\s*paint\s*!important/);
});

parserTest("mermaid: loaded on first use, drawn once after close, strict by default", async () => {
  const lib = fakeMermaid();
  let loads = 0;
  const { client, host } = message();
  enhance(root, [mermaidEnhancer(async () => (loads++, { default: lib }), { config: { theme: "dark" } })]);
  client.append("text\n\n```mermaid\ngraph TD; A--");
  await frames();
  expect(loads).toBe(0);
  client.append(">B\n```\n\nmore\n\n```mermaid\ngraph LR; C\n```\n\nx");
  client.finalize();
  await frames();
  expect(loads).toBe(1);
  expect(lib.state.configs).toEqual([
    {
      startOnLoad: false, securityLevel: "strict", suppressErrorRendering: true, theme: "dark",
      secure: [
        "secure", "securityLevel", "startOnLoad", "maxTextSize", "suppressErrorRendering", "maxEdges",
        "themeCSS", "fontFamily", "altFontFamily",
      ],
    },
  ]);
  expect(lib.state.sources).toEqual(["graph TD; A-->B\n", "graph LR; C\n"]);
  expect(host.querySelectorAll(".brook-mermaid-block svg").length).toBe(2);
  expect(hidden(host.querySelector(".brook-mermaid-block pre"))).toBe(true);
  expect(document.body.children.length).toBe(1);
});

test("mermaid: works on static output and nested fences, one at a time, with unique ids", async () => {
  root.innerHTML = block(fence("one"), "mermaid") + block(`<ul><li>${fence("two")}</li></ul>`, "list") + block(fence("one"), "mermaid");
  const lib = fakeMermaid();
  enhance(root, [mermaidEnhancer(lib)]);
  await frames();
  expect(lib.state.sources).toEqual(["one", "two", "one"]);
  expect(lib.state.maxRunning).toBe(1);
  expect(new Set(lib.state.ids).size).toBe(3);
  expect(root.querySelectorAll("svg").length).toBe(3);
});

test("mermaid: a diagram that fails keeps its source, and nothing is left in the page", async () => {
  root.innerHTML = block(fence("broken"), "mermaid") + block(fence("fine"), "mermaid");
  const html = root.innerHTML;
  const errors: [string, string][] = [];
  const stop = enhance(root, [mermaidEnhancer(fakeMermaid(), { onError: (e, src) => errors.push([e.message, src]) })]);
  await frames();
  expect(errors).toEqual([["Parse error", "broken"]]);
  const pre = root.querySelector("pre")!;
  expect(hidden(pre)).toBe(false);
  expect(pre.classList.contains("brook-mermaid-error")).toBe(true);
  expect(root.querySelectorAll("svg").length).toBe(1);
  expect(document.body.children.length).toBe(1);
  stop();
  expect(root.innerHTML).toBe(html);
});

test("mermaid: a load that failed is reported, and retried for the next diagram", async () => {
  root.innerHTML = block(fence("one"), "mermaid");
  let loads = 0;
  const errors: string[] = [];
  const load = async () => {
    if (++loads === 1) throw new Error("offline");
    return fakeMermaid();
  };
  enhance(root, [mermaidEnhancer(load, { onError: (e) => errors.push(e.message) })]);
  await frames();
  expect(errors).toEqual(["offline"]);
  root.insertAdjacentHTML("beforeend", block(fence("two"), "mermaid"));
  await frames();
  expect(root.querySelectorAll("svg").length).toBe(1);
});

test("mermaid: a result that arrives after stop() is ignored", async () => {
  root.innerHTML = block(fence("one"), "mermaid") + block(fence("two"), "mermaid");
  const html = root.innerHTML;
  const lib = fakeMermaid();
  let open!: () => void;
  lib.state.gate = new Promise((r) => (open = r));
  const stop = enhance(root, [mermaidEnhancer(lib)]);
  await frames();
  stop();
  open();
  await frames();
  expect(root.innerHTML).toBe(html);
  expect(lib.state.sources).toEqual(["one"]);
  expect(document.body.children.length).toBe(1);
});

// ---- tables ----

/** RFC 4180 reader, to check the writer against something other than itself. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [[]];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') cell += text[++i];
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "," || (c === "\r" && text[i + 1] === "\n")) {
      rows.at(-1)!.push(cell);
      cell = "";
      if (c === "\r") rows.push([]), i++;
    } else cell += c;
  }
  rows.at(-1)!.push(cell);
  return rows;
}

test("toCsv round-trips commas, quotes, line breaks and CJK", () => {
  const rows = [["名前", 'say "hi"'], ["a,b", "two\nlines"], ["", "crlf\r\nhere"], ["東京, 日本", '"']];
  expect(parseCsv(toCsv(rows))).toEqual(rows);
  expect(toCsv([["a", "b"], ["c", "d"]])).toBe("a,b\r\nc,d");
});

test("the formula guard covers what a spreadsheet runs and leaves negative numbers alone", () => {
  const one = (cell: string) => parseCsv(toCsv([[cell]]))[0][0];
  for (const bad of ['=HYPERLINK("http://x","y")', "+1+1", "-1+1", "-", "-A1", "@SUM(A1)", "\t=1", "＝1", "--1", "-1,2", "-%"]) {
    expect(one(bad)).toBe("'" + bad);
  }
  // The second line is guarded too: where the separator is `;` it can become a row.
  expect(one("\r=1")).toBe("'\r'=1");
  expect(one("\n=1")).toBe("'\n'=1");
  for (const fine of ["-3.5", "-12", "-1,234,567.8", "-1e-9", "-.5", "-4%", "3", "a=b", ""]) expect(one(fine)).toBe(fine);
  expect(toCsv([["=1"]], { formulaGuard: false })).toBe("=1");
  expect(toTsv([["=1", "a\tb"], ["c\nd", "-2"]])).toBe("'=1\ta b\nc d\t-2");
});

test("toTsv quotes a cell with quotes, so a reader that strips them finds no formula", () => {
  expect(toTsv([['"=1+1"', "ok"], ['"open', "next"]])).toBe('"""=1+1"""\tok\n"""open"\tnext');
});

test("the guard also covers where a `;` locale would split a CSV cell", () => {
  expect(toCsv([["x", "a;=1+1;b"]])).toBe(`x,"a;'=1+1;b"`);
  expect(toCsv([["a\n=1+1"]])).toBe(`"a\n'=1+1"`);
  expect(toCsv([["a\n- item\n- 1;-5"]])).toBe(`"a\n- item\n- 1;-5"`);
  expect(toCsv([["a\n- 1+cmd|' /C calc'!A0"]])).toBe(`"a\n'- 1+cmd|' /C calc'!A0"`);
  expect(toCsv([["a;=1"]], { formulaGuard: false })).toBe('"a;=1"');
  // Read with `;` as the separator, `""` is an empty quoted string and the formula follows.
  expect(toCsv([["a", 'x;"=1+1;y']])).toBe(`a,"x;'""=1+1;y"`);
  expect(toCsv([['x\n""@SUM(1)']])).toBe(`"x\n'""""@SUM(1)"`);
  expect(toCsv([['x;"quoted";"- item"']])).toBe(`"x;""quoted"";""- item"""`);
});

test("toMarkdownTable doubles only backslashes before a pipe, in linear time", () => {
  const cell = (text: string) => toMarkdownTable([[text]]).split("\n")[0].slice(2, -2);
  expect(["a|b", "a\\|b", "a\\\\|b", "a\\b|", "||", "a\\"].map(cell)).toEqual([
    "a\\|b", "a\\\\\\|b", "a\\\\\\\\\\|b", "a\\b\\|", "\\|\\|", "a\\",
  ]);
  const run = "\\".repeat(200_000);
  const started = performance.now();
  expect(cell(run)).toBe(run); // quadratic, this took over a minute
  expect(performance.now() - started).toBeLessThan(2000);
});

parserTest("toMarkdownTable escapes pipes and line breaks, and parses back to the same cells", async () => {
  const rows = [["a|b", "$\\|x\\|$"], ["two\nlines", "x"], ["short"]];
  const md = toMarkdownTable(rows);
  expect(md.split("\n")[0]).toBe("| a\\|b | $\\\\\\|x\\\\\\|$ |");
  expect(toMarkdownTable([])).toBe("");
  const { client, host } = message();
  client.append(md);
  client.finalize();
  await frames();
  expect(tableToRows(host.querySelector("table")!)).toEqual([["a|b", "$\\|x\\|$"], ["two lines", "x"], ["short", ""]]);
});

parserTest("tableToolbar: added once on close, reads the table live, survives math in its cells", async () => {
  const copied: string[] = [];
  const events: string[] = [];
  const g = globalThis as any;
  const nav = Object.getOwnPropertyDescriptor(g, "navigator");
  Object.defineProperty(g, "navigator", {
    configurable: true,
    value: { clipboard: { writeText: async (t: string) => void copied.push(t) } },
  });
  try {
    const { client, host } = message();
    const html = () => host.innerHTML;
    // Toolbar first: math typeset later in a cell must not make it start over.
    const stop = enhance(root, [
      tableToolbar({ onCopy: (e) => events.push(e.format) }),
      katexEnhancer(fakeKatex()),
    ]);
    client.append("| n | f |\n|---|---|\n| a,b | $x^2$ |\n");
    await frames();
    expect(host.querySelector(".brook-table-toolbar")).toBeNull();
    client.append("\nend");
    client.finalize();
    await frames();
    const bar = host.querySelector(".brook-block-table > .brook-table-toolbar")!;
    expect(bar.getAttribute("role")).toBe("group");
    expect(bar.getAttribute("aria-label")).toBe("Table actions");
    const buttons = [...bar.querySelectorAll("button")];
    expect(buttons.map((b) => [b.type, b.hasAttribute("tabindex"), b.getAttribute("aria-label")])).toEqual(
      ["Copy CSV", "Copy Markdown", "Download CSV", "Download Markdown"].map((l) => ["button", false, l]),
    );
    buttons[0].click();
    buttons[1].click();
    await frames();
    expect(copied).toEqual(['n,f\r\n"a,b",$x^2$', "| n | f |\n| --- | --- |\n| a,b | $x^2$ |"]);
    expect(events).toEqual(["csv", "markdown"]);
    expect(buttons[0].getAttribute("aria-label")).toBe("Copied");
    expect(host.querySelector(".brook-table-toolbar")).toBe(bar);
    stop();
    expect(html()).not.toContain("toolbar");
  } finally {
    Object.defineProperty(g, "navigator", nav!);
  }
});

test("tableToolbar: options, labels, and a refused clipboard", async () => {
  root.innerHTML = block("<table><tr><th>a</th></tr><tr><td><table><tr><td>in</td></tr></table></td></tr></table>", "table");
  const errors: Error[] = [];
  const g = globalThis as any;
  const nav = Object.getOwnPropertyDescriptor(g, "navigator");
  Object.defineProperty(g, "navigator", { configurable: true, value: {} });
  try {
    enhance(root, [
      tableToolbar({
        formats: ["tsv"], download: false, onError: (e) => errors.push(e),
        labels: { toolbar: "Tabelle", copy: (name) => `${name} kopieren` },
      }),
    ]);
    const buttons = root.querySelectorAll("button");
    expect([...buttons].map((b) => b.textContent)).toEqual(["TSV kopieren"]);
    buttons[0].click();
    await frames();
    expect(errors.length).toBe(1);
    expect(buttons[0].textContent).toBe("TSV kopieren");
  } finally {
    Object.defineProperty(g, "navigator", nav!);
  }
});

test("tableToolbar: a download is a named file, with a byte order mark for CSV", async () => {
  root.innerHTML = block("<table><tr><td>é</td></tr></table>", "table");
  const blobs: Blob[] = [];
  const names: string[] = [];
  const create = spyOn(URL, "createObjectURL").mockImplementation((b: any) => (blobs.push(b), "blob:x"));
  const revoke = spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const A = (win as any).HTMLAnchorElement.prototype;
  const click = A.click;
  A.click = function () {
    names.push(this.download);
  };
  try {
    enhance(root, [tableToolbar({ copy: false, fileName: "prices" })]);
    for (const b of root.querySelectorAll("button")) b.click();
    expect(names).toEqual(["prices.csv", "prices.md"]);
    expect([...new Uint8Array(await blobs[0].arrayBuffer())]).toEqual([0xef, 0xbb, 0xbf, 0xc3, 0xa9]);
    expect(await blobs[1].text()).toBe("| é |\n| --- |");
  } finally {
    A.click = click;
    create.mockRestore();
    revoke.mockRestore();
  }
});
