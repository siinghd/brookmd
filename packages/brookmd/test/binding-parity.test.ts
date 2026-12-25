import { afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { GlobalWindow } from "happy-dom";
import { BrookClient, __resetDefaultPool } from "../src/client";
import { configureParser } from "../src/configure-parser";
import * as dom from "../src/dom";
import type { MountOptions } from "../src/dom";
import { defineBrookMarkdown } from "../src/element";
import { mountSolid } from "../src/solid";
import { brookMarkdown, brookMarkdownString } from "../src/svelte";
import type { Block, FromWorker, ToWorker, WorkerLike } from "../src/types";
import { __resetWarnOnce } from "../src/warn";
import { WorkerCore, type ParserLike } from "../src/worker-core";

// Every binding against the same list of options, so one added to MountOptions
// cannot reach some of them and be silently dropped by the rest.

const wasmUrl = new URL("../src/wasm/brook_md_core_bg.wasm", import.meta.url);
const parserTest = test.skipIf(!existsSync(wasmUrl));

// Vue captures `document` when it loads (see vue.test.ts), so it comes after.
let vue: typeof import("vue");
let adapter: typeof import("../src/vue");
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let BrookParser: any;
const g = globalThis as Record<string, unknown>;

beforeAll(async () => {
  const win = new GlobalWindow();
  g.window = win;
  for (const k of [
    "document", "HTMLElement", "Element", "Node", "Text", "Comment", "DocumentFragment",
    "ShadowRoot", "SVGElement", "MathMLElement", "MouseEvent", "navigator",
    "customElements",
  ]) {
    g[k] = (win as unknown as Record<string, unknown>)[k];
  }
  g.requestAnimationFrame = (cb: FrameRequestCallback) => (cb(0), 0); // see vue.test.ts
  g.cancelAnimationFrame = () => {};
  defineBrookMarkdown();
  vue = await import("vue");
  adapter = await import("../src/vue");
  if (existsSync(wasmUrl)) {
    const glue = "../src/wasm/brook_md_core.js";
    const mod = await import(glue);
    mod.initSync({ module: readFileSync(wasmUrl) });
    BrookParser = mod.BrookParser;
  }
});

afterEach(__resetWarnOnce);

const block = (html: string, id = 1, open = false): Block => ({
  id, kind: { type: "Paragraph" }, start: 0, end: html.length, html, open, speculative: false,
});

function fakeClient(blocks: Block[] = []) {
  const listeners = new Set<() => void>();
  const client = {
    getSnapshot: () => blocks,
    subscribe: (fn: () => void) => (listeners.add(fn), () => listeners.delete(fn)),
    __noteRebuild() {},
    destroyed: 0,
    destroy() {
      this.destroyed++;
    },
  };
  return {
    client: client as unknown as BrookClient & { destroyed: number },
    listeners,
    show(next: Block[]) {
      blocks = next;
      for (const fn of listeners) fn();
    },
  };
}

type Props = Record<string, unknown>;
interface Mounted {
  host: HTMLElement;
  /** Replace the props, as a parent re-render would. */
  set(props: Props): Promise<void> | void;
  unmount(): void;
}

const bindings: Record<string, (props: Props) => Mounted> = {
  Vue(initial) {
    const host = document.createElement("div");
    const props = vue.shallowRef(initial);
    const app = vue.createApp({ setup: () => () => vue.h(adapter.BrookMarkdown, props.value as never) });
    app.mount(host);
    return {
      host,
      set(next) {
        props.value = next;
        return vue.nextTick();
      },
      unmount: () => app.unmount(),
    };
  },
  Solid(initial) {
    const host = document.createElement("div");
    // Stand-ins for createEffect / onCleanup: `set` re-runs every effect, which is
    // the most a change of props could cause.
    const effects: (() => void)[] = [];
    const cleanups: (() => void)[] = [];
    const props = { ...initial };
    mountSolid(() => props as never, host, (fn) => cleanups.push(fn), (fn) => (effects.push(fn), fn()));
    return {
      host,
      set(next) {
        for (const key of Object.keys(props)) delete props[key];
        Object.assign(props, next);
        for (const fn of effects) fn();
      },
      unmount: () => cleanups.forEach((fn) => fn()),
    };
  },
  Element(initial) {
    const host = document.createElement("brook-markdown");
    const props = { ...initial };
    // What a framework does with an element: a property where there is one, else
    // an attribute.
    const assign = (key: string, value: unknown) => {
      if (key in host) (host as unknown as Props)[key] = value;
      else {
        const name = key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
        if (value === undefined) host.removeAttribute(name);
        else host.setAttribute(name, String(value));
      }
    };
    for (const key of Object.keys(props)) assign(key, props[key]);
    document.body.appendChild(host);
    return {
      host,
      set(next) {
        for (const key of Object.keys(props)) if (!(key in next)) assign(key, undefined);
        for (const key of Object.keys(next)) assign(key, next[key]);
      },
      unmount: () => host.remove(),
    };
  },
  Svelte(initial) {
    const host = document.createElement("div");
    const run = (initial.client ? brookMarkdown : brookMarkdownString) as typeof brookMarkdown;
    const action = run(host, initial as never);
    return { host, set: (next) => action.update!(next as never), unmount: () => action.destroy!() };
  },
};

/** A distinguishable value for each option. Exhaustive, so a new one needs a row. */
const SAMPLES: Required<Omit<MountOptions, "__fullRebuild">> = {
  components: {},
  sanitize: (html) => html,
  virtualize: true,
  stickToBottom: true,
  highlightCode: false,
  streamingHighlight: "eager",
  batch: false,
  morphOpenBlocks: true,
  reveal: true,
  decorators: [],
  urlTransform: (url) => url,
  onLinkClick: () => {},
  className: "mine",
  id: "doc",
  role: "log",
  ariaLive: "polite",
  ariaAtomic: false,
  onRenderMetrics: () => {},
};

/** Options that are attributes of the wrapper / host element instead. */
const ON_HOST: Record<string, string[]> = {
  Vue: ["id", "role", "ariaLive", "ariaAtomic"],
  Element: ["id", "role", "ariaLive", "ariaAtomic", "className"],
};

test("MOUNT_OPTION_KEYS and the samples list the same options", () => {
  expect([...dom.MOUNT_OPTION_KEYS].sort()).toEqual(Object.keys(SAMPLES).sort() as never);
});

for (const [name, mount] of Object.entries(bindings)) {
  describe(name, () => {
    test("passes every mount option on, and an absent one as undefined", () => {
      const spy = spyOn(dom, "mountBrookMarkdown");
      try {
        const { client } = fakeClient([block('<p><a href="/x">x</a></p>')]);
        const m = mount({ ...SAMPLES, client });
        const received = spy.mock.calls[0][2]!;
        for (const key of dom.MOUNT_OPTION_KEYS) {
          if (ON_HOST[name]?.includes(key)) {
            expect(received[key]).toBeUndefined();
            continue;
          }
          if (key === "onLinkClick" || key === "onRenderMetrics") expect(typeof received[key]).toBe("function");
          else expect(`${key}: ${received[key] === SAMPLES[key]}`).toBe(`${key}: true`);
        }
        m.unmount();

        const bare = mount({ client });
        for (const key of dom.MOUNT_OPTION_KEYS) expect(spy.mock.calls[1][2]![key]).toBeUndefined();
        bare.unmount();
      } finally {
        spy.mockRestore();
      }
    });

    test("renders with decorators, className, role and a live region set", () => {
      const { client } = fakeClient([block("<p>up 5% today</p>")]);
      const m = mount({
        client,
        decorators: [{ match: "5%", replace: () => "[five]" }],
        className: "mine",
        role: "log",
        "aria-live": "polite",
        ...(ON_HOST[name] ? {} : { ariaLive: "polite" }),
      });
      expect(m.host.textContent).toBe("up [five] today");
      const page = document.createElement("div");
      page.innerHTML = m.host.outerHTML;
      expect(page.querySelectorAll(".mine").length).toBe(1);
      // One live region: a second, nested one would be announced as well.
      expect(page.querySelectorAll('[role="log"][aria-live="polite"]').length).toBe(1);
      expect(page.querySelectorAll("[aria-live]").length).toBe(1);
      expect(m.host.innerHTML).not.toContain("[object Object]");
      m.unmount();
    });

    test("a new client is shown, and the old one released but not destroyed", async () => {
      const a = fakeClient([block("<p>a</p>")]);
      const b = fakeClient([block("<p>b</p>")]);
      const m = mount({ client: a.client });
      await m.set({ client: b.client });
      expect(m.host.textContent).toBe("b");
      expect(m.host.querySelectorAll(".brook-md").length).toBe(1);
      expect(a.listeners.size).toBe(0);
      m.unmount();
      expect(m.host.querySelector(".brook-md")).toBeNull();
      expect(a.client.destroyed + b.client.destroyed).toBe(0);
    });

    test("each option change remounts, and unstable objects are named once in dev", async () => {
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      try {
        const { client } = fakeClient();
        const m = mount({ client, components: {} });
        const root = m.host.querySelector(".brook-md");
        await m.set({ client, components: {} });
        await m.set({ client, components: {} });
        expect(m.host.querySelector(".brook-md")).not.toBe(root);
        // The element is assigned to, not re-rendered, so it has no such trap.
        if (name === "Element") return m.unmount();
        expect(warn.mock.calls.length).toBe(1);
        expect(String(warn.mock.calls[0][0])).toContain("`components` option changed identity");
        const before = m.host.querySelector(".brook-md");
        await m.set({ client, components: {}, highlightCode: false });
        expect(m.host.querySelector(".brook-md")).not.toBe(before);
        expect(warn.mock.calls.length).toBe(1);
        m.unmount();
      } finally {
        warn.mockRestore();
      }
    });

    test("100 updates with inline handlers and 100 patches never remount", async () => {
      const { client, show } = fakeClient([block('<p><a href="/x">x</a></p>')]);
      const clicks: number[] = [];
      const metrics: number[] = [];
      const props = (n: number) => ({
        client,
        onLinkClick: () => clicks.push(n),
        onRenderMetrics: () => metrics.push(n),
      });
      const m = mount(props(0));
      const root = m.host.querySelector(".brook-md");
      for (let i = 1; i <= 100; i++) {
        await m.set(props(i));
        show([block('<p><a href="/x">x</a></p>'), block(`<p>${i}</p>`, 2, true)]);
      }
      expect(m.host.querySelector(".brook-md")).toBe(root);
      root!.querySelector("a")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      expect(clicks).toEqual([100]); // the current handler, not the first
      expect(metrics.at(-1)).toBe(100);
      m.unmount();
    });
  });
}

// ── string-in ────────────────────────────────────────────────────────────────

let sent: ToWorker[] = [];

/** The shipped worker's core around the real parser, in-process. */
class InProcessWorker implements WorkerLike {
  private listener: ((ev: { data: FromWorker }) => void) | null = null;
  private core = new WorkerCore({
    makeParser: (config) => {
      const p = new BrookParser();
      configureParser(p, config);
      return p as ParserLike;
    },
    post: (m) => queueMicrotask(() => this.listener?.({ data: m })),
    memBytes: () => 0,
    schedule: (fn) => queueMicrotask(fn),
  });
  constructor() {
    this.core.markReady();
  }
  postMessage(msg: ToWorker) {
    sent.push(msg);
    this.core.handle(msg);
  }
  addEventListener(type: string, l: (ev: { data: FromWorker }) => void) {
    if (type === "message") this.listener = l;
  }
  terminate() {}
}
const settle = () => new Promise((r) => setTimeout(r, 5));

for (const name of ["Vue", "Solid", "Svelte"] as const) {
  describe(`${name} with content`, () => {
    parserTest("a growing string sends only what was added, and streaming: false finalizes", async () => {
      sent = [];
      g.Worker = InProcessWorker;
      __resetDefaultPool();
      try {
        const m = bindings[name]({ content: "# Hi", streaming: true, config: { gfmMath: true } });
        for (const content of ["# Hi\n\nthe $x$", "# Hi\n\nthe $x$ end", "# Hi\n\nthe $x$ end"]) {
          await m.set({ content, streaming: true });
        }
        await settle();
        const chunks = () => sent.flatMap((msg) => (msg.type === "append" ? [msg.chunk] : [])).join("|");
        expect(chunks()).toBe("# Hi|\n\nthe $x$| end");
        expect(sent.some((msg) => msg.type === "finalize")).toBe(false);
        expect(m.host.querySelector(".brook-open")).not.toBeNull();

        await m.set({ content: "# Hi\n\nthe $x$ end", streaming: false });
        await settle();
        expect(chunks()).toBe("# Hi|\n\nthe $x$| end");
        expect(m.host.querySelector(".brook-open")).toBeNull();
        expect(m.host.querySelector("h1")!.textContent).toBe("Hi");
        expect(m.host.querySelector("p .math-inline")!.textContent).toBe("x"); // config arrived
        m.unmount();
      } finally {
        __resetDefaultPool();
      }
    });

    test("omitting streaming never finalizes; the owned client is destroyed on unmount", () => {
      const set = spyOn(BrookClient.prototype, "setContent").mockImplementation(() => {});
      const destroy = spyOn(BrookClient.prototype, "destroy");
      try {
        const m = bindings[name]({ content: "x" });
        expect(set.mock.calls).toEqual([["x", { done: false }]]);
        expect(m.host.querySelector(".brook-md")).not.toBeNull();
        m.unmount();
        expect(destroy).toHaveBeenCalledTimes(1);
      } finally {
        set.mockRestore();
        destroy.mockRestore();
      }
    });

    test("onError receives client errors, through the latest handler", async () => {
      let client: BrookClient | null = null;
      const set = spyOn(BrookClient.prototype, "setContent").mockImplementation(function (this: BrookClient) {
        client = this;
      } as never);
      try {
        const seen: unknown[] = [];
        const m = bindings[name]({ content: "x", onError: () => seen.push("stale") });
        await m.set({ content: "x", onError: (e: Error & { fatal?: boolean }) => seen.push([e.message, e.fatal]) });
        (client as unknown as { reportError(m: string, f?: boolean): void }).reportError("boom", true);
        expect(seen).toEqual([["boom", true]]);
        m.unmount();
      } finally {
        set.mockRestore();
      }
    });
  });
}

for (const name of ["Vue", "Solid"] as const) {
  describe(`${name}: choosing between client and content`, () => {
    test("neither is an error that names both", () => {
      const warn = spyOn(console, "warn").mockImplementation(() => {}); // Vue's own
      try {
        expect(() => bindings[name]({})).toThrow(/Pass `content`.*or `client`/);
      } finally {
        warn.mockRestore();
      }
    });

    test("content that has not arrived yet is an empty document", async () => {
      const set = spyOn(BrookClient.prototype, "setContent").mockImplementation(() => {});
      try {
        const m = bindings[name]({ content: undefined });
        expect(m.host.querySelector(".brook-md")).not.toBeNull();
        await m.set({ content: "hello" });
        await m.set({ content: null });
        expect(set.mock.calls.map((c) => c[0])).toEqual(["", "hello", ""]);
        m.unmount();
      } finally {
        set.mockRestore();
      }
    });

    test("client wins over content, and releases a client the component owned", async () => {
      const set = spyOn(BrookClient.prototype, "setContent").mockImplementation(() => {});
      const destroy = spyOn(BrookClient.prototype, "destroy").mockImplementation(() => {});
      try {
        const { client } = fakeClient([block("<p>theirs</p>")]);
        const m = bindings[name]({ content: "mine" });
        await m.set({ content: "mine", client });
        expect(m.host.textContent).toBe("theirs");
        expect(destroy).toHaveBeenCalledTimes(1);
        expect(set).toHaveBeenCalledTimes(1);
        await m.set({ client: null });
        expect(m.host.textContent).toBe("theirs"); // cleared props keep what is shown
        m.unmount();
        expect(client.destroyed).toBe(0);
      } finally {
        set.mockRestore();
        destroy.mockRestore();
      }
    });
  });
}
