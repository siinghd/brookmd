import { test, expect, beforeAll, beforeEach, afterAll, afterEach, spyOn } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { GlobalWindow } from "happy-dom";
import { createElement, act, StrictMode, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import type { FromWorker, ToWorker, WorkerLike } from "../src/types";
import { WorkerCore, type ParserLike } from "../src/worker-core";
import { configureParser } from "../src/configure-parser";
import { BrookClient, BrookPool, __resetDefaultPool } from "../src/client";
import { BrookMarkdown, chatDefaults } from "../src/react";
import { __resetWarnOnce } from "../src/warn";

// String mode, the fallback and the chat preset, driven through the real parser:
// `Worker` is an in-process stand-in around the same WorkerCore the shipped
// worker runs. src/wasm is a git-ignored build output, so without it the
// parser-backed tests skip (as wasm-integration.test.ts does).
const wasmUrl = new URL("../src/wasm/brook_md_core_bg.wasm", import.meta.url);
const parserTest = existsSync(wasmUrl) ? test : test.skip;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let BrookParser: any;

/** Hold replies back, to look at the page before the first patch. */
let hold = false;
let held: Array<() => void> = [];
const release = () => {
  hold = false;
  const run = held;
  held = [];
  for (const f of run) f();
};

let sent: ToWorker[] = [];

class InProcessWorker implements WorkerLike {
  private listener: ((ev: { data: FromWorker }) => void) | null = null;
  private core = new WorkerCore({
    makeParser: (config) => {
      const p = new BrookParser();
      configureParser(p, config);
      return p as ParserLike;
    },
    post: (m) => {
      const deliver = () => this.listener?.({ data: m });
      if (hold) held.push(deliver);
      else queueMicrotask(deliver);
    },
    memBytes: () => 0,
    schedule: (fn) => queueMicrotask(fn),
  });
  constructor() {
    if (BrookParser) this.core.markReady();
  }
  postMessage(msg: ToWorker) {
    // Clone like a real worker does, so an unclonable config would fail here.
    const copy = structuredClone(msg);
    sent.push(copy);
    this.core.handle(copy);
  }
  addEventListener(type: string, l: (ev: { data: FromWorker }) => void) {
    if (type === "message") this.listener = l;
  }
  terminate() {}
}

let win: GlobalWindow;
beforeAll(async () => {
  win = new GlobalWindow();
  const g = globalThis as Record<string, unknown>;
  g.document = win.document;
  g.window = win;
  g.navigator = win.navigator;
  g.HTMLElement = win.HTMLElement;
  g.Node = win.Node;
  g.Worker = InProcessWorker;
  g.IS_REACT_ACT_ENVIRONMENT = true;
  if (existsSync(wasmUrl)) {
    const glue = "../src/wasm/brook_md_core.js";
    const mod = await import(glue);
    mod.initSync({ module: readFileSync(wasmUrl) });
    BrookParser = mod.BrookParser;
  }
  __resetDefaultPool();
});
afterAll(() => __resetDefaultPool());
beforeEach(() => {
  sent = [];
  hold = false;
  held = [];
  __resetWarnOnce();
});
afterEach(() => __resetWarnOnce());

const tick = () => new Promise((r) => setTimeout(r, 0));
// Patches are coalesced to an animation frame when happy-dom provides one.
const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });

async function mount(node: ReactNode) {
  const { createRoot } = await import("react-dom/client");
  const host = win.document.createElement("div");
  const root = createRoot(host as unknown as Element);
  await act(async () => root.render(node));
  await settle();
  return {
    host,
    root,
    render: async (next: ReactNode) => {
      await act(async () => root.render(next));
      await settle();
    },
    unmount: () =>
      act(async () => {
        root.unmount();
        await tick();
      }),
  };
}

const el = (props: Record<string, unknown>, ...children: unknown[]) =>
  createElement(BrookMarkdown as never, props as never, ...(children as ReactNode[]));
const appends = () => sent.flatMap((m) => (m.type === "append" ? [m.chunk] : []));
const finalizes = () => sent.filter((m) => m.type === "finalize").length;

// --------------------------------------------------------------------------
// content / children
// --------------------------------------------------------------------------

parserTest("`content` and string children both render and finalize", async () => {
  const md = "# Hi\n\n```js\nlet a = 1;\n```";
  const a = await mount(el({ content: md, streaming: false }));
  const b = await mount(el({ streaming: false }, md));
  expect(a.host.innerHTML).toContain("<h1>Hi</h1>");
  expect(a.host.innerHTML).toContain("Copy"); // the last block closed
  expect(b.host.innerHTML).toBe(a.host.innerHTML);
  await a.unmount();
  await b.unmount();
});

parserTest("growing `content` sends only the added text, and finalizes once", async () => {
  const m = await mount(el({ content: "# Hi\n\n", streaming: true }));
  await m.render(el({ content: "# Hi\n\none", streaming: true }));
  await m.render(el({ content: "# Hi\n\none two", streaming: true }));
  await m.render(el({ content: "# Hi\n\none two", streaming: false }));
  expect(appends()).toEqual(["# Hi\n\n", "one", " two"]);
  expect(finalizes()).toBe(1);
  expect(m.host.innerHTML).toContain("<p>one two</p>");
  await m.unmount();
});

parserTest("StrictMode renders `content` once", async () => {
  const m = await mount(createElement(StrictMode, null, el({ content: "# Hi\n\nbody", streaming: false })));
  expect(m.host.innerHTML.match(/<h1>/g)?.length).toBe(1);
  expect(m.host.innerHTML).toContain("<p>body</p>");
  await m.unmount();
});

test("empty and missing text is an empty document in every mode, not an error", async () => {
  for (const node of [
    el({ content: "" }),
    el({ content: null }),
    el({ content: undefined }),
    el({}, undefined),
    el({}, null),
    el({}, false),
  ]) {
    const m = await mount(node);
    expect(m.host.innerHTML).toBe('<div class="brook-md"></div>');
    await m.unmount();
  }
  expect(sent).toEqual([]); // and costs no worker message
});

parserTest("text that arrives after a null `content` renders in the same component", async () => {
  const m = await mount(el({ content: undefined, streaming: true }));
  const root = m.host.firstChild;
  await m.render(el({ content: "now", streaming: true }));
  expect(m.host.innerHTML).toContain("<p>now</p>");
  expect(m.host.firstChild).toBe(root);
  await m.unmount();
});

parserTest("array children from `# Hi {name}` are joined", async () => {
  const m = await mount(el({ streaming: false }, "# Hi ", "Ada", " ", 7, null, false, ["!", "?"]));
  expect(m.host.innerHTML).toContain("<h1>Hi Ada 7!?</h1>");
  await m.unmount();
});

parserTest("an element among the children is ignored with one dev warning", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const m = await mount(el({ streaming: false }, "a", createElement("b", { key: 1 }, "x"), "c"));
    expect(m.host.innerHTML).toContain("<p>ac</p>");
    expect(warn.mock.calls.length).toBe(1);
    await m.unmount();
  } finally {
    warn.mockRestore();
  }
});

test("naming no mode throws, and the message lists all three", () => {
  expect(() => renderToString(el({}))).toThrow(/`content`[\s\S]*`stream`[\s\S]*`client`/);
});

test("precedence is client, then stream, then content; content beats children", async () => {
  const client = new BrookClient({ pool: new BrookPool(() => new InProcessWorker(), 1) });
  const c = await mount(el({ client, content: "from content" }));
  expect(appends()).toEqual([]);
  await c.unmount();
  async function* gen() {
    yield "from stream";
  }
  const s = await mount(el({ stream: gen(), content: "from content" }));
  expect(appends()).toEqual(["from stream"]);
  await s.unmount();
  sent = [];
  const t = await mount(el({ content: "from content" }, "from children"));
  expect(appends()).toEqual(["from content"]);
  await t.unmount();
});

test("content, children and streaming never reach the DOM root", () => {
  expect(renderToString(el({ content: "a", streaming: false, id: "x" }, "b"))).toBe(
    '<div class="brook-md" id="x"></div>',
  );
});

test("`config` applies in stream and content mode and beats `streamConfig`", async () => {
  async function* gen() {
    yield "x";
  }
  const first = () => sent.find((m) => m.type === "append") as { config?: unknown };
  const config = { gfmMath: true };
  const streamConfig = { a11y: true };
  for (const source of [{ content: "x" }, { stream: gen() }]) {
    sent = [];
    const m = await mount(el({ ...source, config, streamConfig }));
    expect(first().config).toEqual(config);
    await m.unmount();
  }
  sent = [];
  const m = await mount(el({ content: "x", streamConfig }));
  expect(first().config).toEqual(streamConfig);
  await m.unmount();
});

// --------------------------------------------------------------------------
// Omitted `streaming`: never finalized, but explained in dev.
// --------------------------------------------------------------------------

test("omitting `streaming` never finalizes, and warns once after 5 idle seconds", async () => {
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  const idle = new Map<number, () => void>();
  let next = -1;
  globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
    if (ms !== 5000) return realSet(fn, ms, ...rest);
    idle.set(next, fn);
    return next--;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id: number) => {
    if (!idle.delete(id)) realClear(id);
  }) as typeof clearTimeout;
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const m = await mount(el({ content: "a" }));
    expect(idle.size).toBe(1);
    await m.render(el({ content: "ab" }));
    expect(idle.size).toBe(1); // restarted, not stacked
    for (const fire of idle.values()) fire();
    expect(warn.mock.calls.length).toBe(1);
    expect(String(warn.mock.calls[0][0])).toContain("streaming={false}");
    expect(finalizes()).toBe(0);
    await m.unmount();
    expect(idle.size).toBe(0);

    const told = await mount(el({ content: "a", streaming: true }));
    expect(idle.size).toBe(0); // the caller said so; nothing to warn about
    await told.unmount();
  } finally {
    globalThis.setTimeout = realSet;
    globalThis.clearTimeout = realClear;
    warn.mockRestore();
  }
});

// --------------------------------------------------------------------------
// fallback
// --------------------------------------------------------------------------

const history = () => createElement("section", { className: "history" }, "old text");

parserTest("fallback: server HTML hydrates without a warning, then gives way to live blocks", async () => {
  const node = el({ content: "live **text**", streaming: false, fallback: history() });
  const html = renderToString(node);
  expect(html).toBe('<section class="history">old text</section>');

  const consoleError = spyOn(console, "error").mockImplementation(() => {});
  const recoverable: unknown[] = [];
  try {
    const { hydrateRoot } = await import("react-dom/client");
    const host = win.document.createElement("div");
    host.innerHTML = html;
    const server = host.firstChild;
    hold = true;
    let root!: ReturnType<typeof hydrateRoot>;
    await act(async () => {
      root = hydrateRoot(host as unknown as Element, node, { onRecoverableError: (e) => recoverable.push(e) });
    });
    await settle();
    expect(host.innerHTML).toBe(html);
    expect(host.firstChild).toBe(server); // adopted, not re-created
    await act(async () => release());
    await settle();
    expect(host.innerHTML).toContain("live <strong>text</strong>");
    expect(host.innerHTML).not.toContain("history");
    expect(recoverable).toEqual([]);
    // Other suites leave never-ready fake workers behind, whose 20 s timers may log
    // during this test. This one's worker is known to be ready: it rendered above.
    const ours = consoleError.mock.calls.filter((args: unknown[]) => !args.some((a) => /worker did not become ready/.test(String(a))));
    expect(ours).toEqual([]);
    await act(async () => root.unmount());
  } finally {
    consoleError.mockRestore();
  }
});

parserTest("fallback never returns once blocks have rendered", async () => {
  const pool = new BrookPool(() => new InProcessWorker(), 1);
  const client = new BrookClient({ pool });
  const m = await mount(el({ client, fallback: history() }));
  expect(m.host.innerHTML).toContain("history");
  client.append("live");
  await settle();
  expect(m.host.innerHTML).toContain("live");
  await act(async () => client.reset());
  await settle();
  expect(m.host.innerHTML).toBe('<div class="brook-md"></div>');

  // A different client is a different document, with its own fallback.
  await m.render(el({ client: new BrookClient({ pool }), fallback: history() }));
  expect(m.host.innerHTML).toContain("history");
  await m.unmount();
});

parserTest("clearing `content` retires the fallback, even before its first block", async () => {
  hold = true;
  const m = await mount(el({ content: "a", fallback: history() }));
  expect(m.host.innerHTML).toContain("history");
  await m.render(el({ content: "", fallback: history() }));
  expect(m.host.innerHTML).toBe('<div class="brook-md"></div>');
  await m.render(el({ content: "b", fallback: history() }));
  expect(m.host.innerHTML).toBe('<div class="brook-md"></div>');
  await act(async () => release());
  await settle();
  expect(m.host.innerHTML).toContain("<p>b</p>");
  await m.unmount();
});

// A wrapper that forwards every prop names both modes, one of them undefined.
parserTest("clearing `content` beside a null `stream` keeps the instance, so the fallback stays retired", async () => {
  for (const stream of [undefined, null]) {
    const at = (content: string | null | undefined) =>
      createElement(StrictMode, null, el({ stream, content, streaming: true, fallback: history() }));
    const m = await mount(at("hello"));
    expect(m.host.innerHTML).toContain("<p>hello</p>");
    for (const cleared of [undefined, null]) {
      await m.render(at(cleared));
      expect(m.host.innerHTML).toBe('<div class="brook-md"></div>');
    }
    await m.render(at("again"));
    expect(m.host.innerHTML).toContain("<p>again</p>");
    await m.unmount();
  }
});

parserTest("text arriving after both `stream` and `content` were null does not remount", async () => {
  const m = await mount(el({ stream: undefined, content: undefined, streaming: true }));
  const root = m.host.firstChild;
  await m.render(el({ stream: undefined, content: "now", streaming: true }));
  expect(m.host.innerHTML).toContain("<p>now</p>");
  expect(m.host.firstChild).toBe(root);
  await m.unmount();
});

parserTest("a stream going null beside a null `content` keeps what it rendered", async () => {
  async function* gen() {
    yield "kept";
  }
  const m = await mount(el({ stream: gen(), content: undefined, fallback: history() }));
  expect(m.host.innerHTML).toContain("<p>kept</p>");
  const root = m.host.firstChild;
  await m.render(el({ stream: null, content: undefined, fallback: history() }));
  expect(m.host.innerHTML).toContain("<p>kept</p>");
  expect(m.host.firstChild).toBe(root);
  await m.unmount();
});

test("a client that already holds blocks never shows the fallback", async () => {
  const client = new BrookClient();
  client.hydrate({
    hydrateVersion: 1,
    blocks: [
      { id: 1, kind: { type: "Paragraph" }, start: 0, end: 1, html: "<p>kept</p>", open: false, speculative: false },
    ],
    sourceLength: 1,
    sourceHash: "x",
    done: true,
  });
  const html = renderToString(el({ client, fallback: history() }));
  expect(html).toContain("kept");
  expect(html).not.toContain("history");
});

test("`fallback={false}` counts as none", () => {
  expect(renderToString(el({ content: "a", fallback: false }))).toBe('<div class="brook-md"></div>');
});

// --------------------------------------------------------------------------
// chatDefaults
// --------------------------------------------------------------------------

test("chatDefaults is one deeply frozen object, reachable from client and server entries", async () => {
  expect(Object.isFrozen(chatDefaults)).toBe(true);
  expect(Object.isFrozen(chatDefaults.htmlAllowlist)).toBe(true);
  for (const entry of ["../src/index", "../src/client", "../src/server"]) {
    expect((await import(entry)).chatDefaults).toBe(chatDefaults);
  }
});

parserTest("chatDefaults renders <br>, and leaves every other tag inert", async () => {
  const md = [
    "| a |\n|---|\n| x<br>y |",
    "<br>",
    "one\ntwo",
    '<br onclick="alert(1)">',
    "<img src=x onerror=alert(1)>",
    "t <script>alert(1)</script>",
    "<details><summary>s</summary>x</details>",
  ].join("\n\n");
  const m = await mount(el({ content: md, streaming: false, config: chatDefaults }));
  expect(m.host.querySelector("td")!.innerHTML).toBe("x<br>y");
  expect(m.host.innerHTML).toContain("one<br>");
  expect(m.host.querySelector("pre")).toBeNull(); // a lone <br> line is not a code block
  expect(m.host.innerHTML).not.toContain("<br onclick");
  expect(m.host.querySelector("img, script, details")).toBeNull();
  await m.unmount();
});

parserTest("chatDefaults: a tag cannot bring a class that covers the page", async () => {
  const content = 'x<sup class="fixed inset-0 z-50" popover tabindex="0">1</sup>\n\n<sub class="fixed inset-0">\n2\n</sub>';
  for (const streaming of [true, false]) {
    const m = await mount(el({ content, streaming, config: chatDefaults }));
    expect(m.host.querySelector("sup")!.attributes).toHaveLength(0);
    expect(m.host.querySelector("sub")!.attributes).toHaveLength(0);
    await m.unmount();
  }
  // Without the preset, an allowlist keeps the attributes it always kept.
  const m = await mount(el({ content, streaming: false, config: { ...chatDefaults, htmlAttributes: true } }));
  expect(m.host.querySelector("sup")!.className).toBe("fixed inset-0 z-50");
  await m.unmount();
});

// --------------------------------------------------------------------------
// no Worker (a consumer's jsdom test)
// --------------------------------------------------------------------------

parserTest("content renders where there is no Worker, exactly as with one", async () => {
  const content = "# Hi\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nthe *end*";
  const withWorker = await mount(el({ content, streaming: false }));
  const g = globalThis as Record<string, unknown>;
  g.Worker = undefined;
  __resetDefaultPool();
  try {
    const without = await mount(el({ content, streaming: false }));
    for (let i = 0; i < 20 && !without.host.querySelector("table"); i++) await settle();
    expect(without.host.innerHTML).toBe(withWorker.host.innerHTML);
    expect(without.host.querySelector("em")!.textContent).toBe("end");
    await without.unmount();
  } finally {
    g.Worker = InProcessWorker;
    __resetDefaultPool();
  }
  await withWorker.unmount();
});
