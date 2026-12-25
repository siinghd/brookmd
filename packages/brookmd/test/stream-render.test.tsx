import { test, expect, beforeAll, afterAll, afterEach, describe } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { GlobalWindow } from "happy-dom";
import { StrictMode, act, createElement, useState } from "react";
import { BrookClient, BrookPool, __resetDefaultPool } from "../src/client";
import { BrookMarkdown } from "../src/react";
import { smoothStream, textDeltas, type SmoothClock } from "../src/stream";
import { useSmoothText } from "../src/stream-react";
import { WorkerCore, type ParserLike } from "../src/worker-core";
import type { FromWorker, ToWorker, WorkerLike } from "../src/types-core";

// Event streams through the real client, worker reducer and WASM parser to the page.

const wasmUrl = new URL("../src/wasm/brook_md_core_bg.wasm", import.meta.url);
const haveWasm = existsSync(wasmUrl);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let BrookParser: any;

class InProcessWorker implements WorkerLike {
  private listener: ((ev: { data: FromWorker }) => void) | null = null;
  private core = new WorkerCore({
    makeParser: (): ParserLike => {
      const p = new BrookParser();
      p.setWireDelta(true);
      return p;
    },
    post: (msg) => this.listener?.({ data: msg }),
    memBytes: () => 0,
    schedule: queueMicrotask,
  });
  constructor() {
    this.core.markReady();
  }
  postMessage(msg: ToWorker) {
    this.core.handle(msg);
  }
  addEventListener(_t: "message", l: (ev: { data: FromWorker }) => void) {
    this.listener = l;
  }
  terminate() {}
}

const GLOBALS = ["document", "window", "navigator", "HTMLElement", "Node", "Worker", "IS_REACT_ACT_ENVIRONMENT"];
const saved = new Map<string, PropertyDescriptor | undefined>();
const win = new GlobalWindow();
beforeAll(async () => {
  if (haveWasm) {
    const glue = "../src/wasm/brook_md_core.js"; // runtime specifier: no collection-time failure
    const mod = await import(glue);
    mod.initSync({ module: readFileSync(wasmUrl) });
    BrookParser = mod.BrookParser;
  }
  const w = win as unknown as Record<string, unknown>;
  for (const key of GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value = key === "Worker" ? InProcessWorker : key === "window" ? win : key.startsWith("IS_") ? true : w[key];
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  // The default pool belongs to the process: an earlier file may have filled it with
  // its own fake workers, and a later one must not get ours.
  __resetDefaultPool();
});
afterAll(() => {
  __resetDefaultPool();
  for (const [key, d] of saved) {
    if (d) Object.defineProperty(globalThis, key, d);
    else delete (globalThis as Record<string, unknown>)[key];
  }
});

const enc = new TextEncoder();
const MARKDOWN = "# Title\n\nHello **world** 👍\n\n- one\n- two\n";

function events(text: string): string {
  const deltas = text.match(/[\s\S]{1,5}/g)!;
  return deltas.map((content) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content } }] })}\n\n`).join("") + "data: [DONE]\n\n";
}

function respond(body: string, init: ResponseInit = {}, contentType = "text/event-stream; charset=utf-8"): Response {
  const bytes = enc.encode(body);
  let at = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(ctrl) {
      if (at >= bytes.length) ctrl.close();
      else ctrl.enqueue(bytes.slice(at, (at += 37)));
    },
  });
  return new Response(stream, { headers: { "content-type": contentType }, ...init });
}

const newClient = () => new BrookClient({ pool: new BrookPool(() => new InProcessWorker(), 1) });
const html = (c: BrookClient) => c.getSnapshot().map((b) => b.html).join("");
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function expected(text: string): Promise<string> {
  const c = newClient();
  c.append(text);
  c.finalize();
  await wait(0);
  return html(c);
}

describe.skipIf(!haveWasm)("pipeFrom", () => {
  test("decodes a text/event-stream Response by itself", async () => {
    const c = newClient();
    await c.pipeFrom(respond(events(MARKDOWN)));
    await wait(0);
    expect(html(c)).toBe(await expected(MARKDOWN));
    expect(html(c)).toContain("<strong>world</strong>");
  });

  test("other content types, a bare body and mislabelled plain text render as before", async () => {
    const frames = "data: x\n\n";
    const cases: [Response | ReadableStream<Uint8Array>, string][] = [
      [respond(MARKDOWN, {}, "text/plain"), MARKDOWN],
      [respond(frames, {}, "text/plain"), frames],
      [respond(frames).body!, frames],
      [respond(MARKDOWN), MARKDOWN],
      [respond("\n\n" + MARKDOWN), "\n\n" + MARKDOWN],
    ];
    for (const [source, text] of cases) {
      const c = newClient();
      await c.pipeFrom(source);
      await wait(0);
      expect(html(c)).toBe(await expected(text));
    }
  });

  test("an error event and a failed status reject, and the text before stays", async () => {
    const c = newClient();
    const body = events("before").replace("data: [DONE]\n\n", 'data: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n');
    await expect(c.pipeFrom(respond(body))).rejects.toThrow("Overloaded");
    await wait(0);
    expect(html(c)).toContain("before");
    await expect(newClient().pipeFrom(respond("{}", { status: 503 }))).rejects.toThrow("503");
  });

  test("only an event stream rejects for its status: another body renders, and `textDeltas` rejects", async () => {
    // The README tells people to check `response.ok` because of this.
    const limited = () => respond('{"error":"rate limited"}', { status: 429 }, "application/json");
    const c = newClient();
    await c.pipeFrom(limited());
    await wait(0);
    expect(html(c)).toContain("rate limited");
    await expect(newClient().pipeFrom(textDeltas(limited()))).rejects.toMatchObject({ status: 429 });
  });

  test("a block that starts after a tool call is parsed as one, and a stream it cannot read rejects", async () => {
    const parts = [
      { type: "text-start", id: "1" }, { type: "text-delta", id: "1", delta: "Let me check." }, { type: "text-end", id: "1" },
      { type: "tool-input-available", toolCallId: "c", toolName: "t", input: {} },
      { type: "text-start", id: "2" }, { type: "text-delta", id: "2", delta: "# Result\n- a" }, { type: "text-end", id: "2" },
    ];
    const frames = (list: object[]) => list.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
    const c = newClient();
    await c.pipeFrom(respond(frames(parts)));
    await wait(0);
    expect(html(c)).toBe(await expected("Let me check.\n\n# Result\n- a"));
    expect(html(c)).toContain("<h1");
    const custom = frames([{ type: "start" }, { type: "token", content: "Hi" }, { type: "finish" }]);
    await expect(newClient().pipeFrom(respond(custom))).rejects.toThrow("format");
  });

  test("an abort cancels the response at once, whether it is idle or not started", async () => {
    for (const delay of [null, 5]) {
      let cancelled = false;
      const body = new ReadableStream<Uint8Array>({
        start: (ctrl) => ctrl.enqueue(enc.encode(events("hi").replace("data: [DONE]\n\n", ""))),
        cancel: () => void (cancelled = true),
      });
      const c = newClient();
      let finalized = false;
      const finalize = c.finalize.bind(c);
      c.finalize = () => ((finalized = true), finalize());
      const ac = new AbortController();
      const pipe = c.pipeFrom(new Response(body, { headers: { "content-type": "text/event-stream" } }), { signal: ac.signal });
      if (delay !== null) await wait(delay);
      ac.abort();
      await pipe;
      expect([cancelled, finalized]).toEqual([true, false]);
    }
  });

  test("two clients cannot share one event stream, as with any Response", async () => {
    const res = respond(events(MARKDOWN));
    const first = newClient();
    const [a, b] = await Promise.allSettled([first.pipeFrom(res), newClient().pipeFrom(res)]);
    expect([a.status, b.status]).toEqual(["fulfilled", "rejected"]);
    await wait(0);
    expect(html(first)).toBe(await expected(MARKDOWN));
  });
});

let root: { render(n: unknown): void; unmount(): void } | null = null;
afterEach(async () => {
  await act(async () => {
    root?.unmount();
    await wait(1);
  });
  root = null;
});

async function mount(node: unknown): Promise<HTMLElement> {
  const { createRoot } = await import("react-dom/client");
  const host = win.document.createElement("div") as unknown as HTMLElement;
  root = createRoot(host) as never;
  await act(async () => {
    root!.render(node);
  });
  return host;
}

describe.skipIf(!haveWasm)("<BrookMarkdown>", () => {
  for (const [name, stream] of [
    ["the Response itself", (r: Response) => r],
    ["textDeltas(response)", (r: Response) => textDeltas(r)],
    ["smoothStream(textDeltas(response))", (r: Response) => smoothStream(textDeltas(r), { maxLagMs: 60 })],
  ] as const) {
    test(`stream={${name}} written inline survives StrictMode and parent re-renders`, async () => {
      const res = respond(events(MARKDOWN));
      let rerender!: (n: number) => void;
      function Message() {
        const [n, set] = useState(0);
        rerender = set;
        return createElement("div", { "data-n": n }, createElement(BrookMarkdown, { stream: stream(res) }));
      }
      const host = await mount(createElement(StrictMode, null, createElement(Message)));
      for (let i = 1; i < 6; i++) {
        await act(async () => {
          rerender(i);
          await wait(i === 1 ? 0 : 30);
        });
      }
      for (let i = 0; i < 100 && host.querySelectorAll("li").length < 2; i++) await act(async () => wait(20));
      expect(host.querySelector("h1")?.textContent).toBe("Title");
      expect(host.querySelector("strong")?.textContent).toBe("world");
      expect(host.querySelectorAll("li").length).toBe(2);
      expect(host.textContent).toContain("👍");
      expect(host.textContent).not.toContain("data:");
    });
  }

  test("a provider error reaches onError", async () => {
    const errors: string[] = [];
    const res = respond('data: {"type":"error","errorText":"No credit"}\n\n');
    await mount(createElement(BrookMarkdown, { stream: res, onError: (e: Error) => void errors.push(e.message) }));
    await act(async () => wait(20));
    expect(errors).toEqual(["No credit"]);
  });
});

describe("useSmoothText", () => {
  let now = 0;
  let timers: (() => void)[] = [];
  const clock: SmoothClock = {
    now: () => now,
    setTimeout: (run) => (timers.push(run), run),
    clearTimeout: (run) => void (timers = timers.filter((t) => t !== run)),
  };
  const advance = (ms: number) =>
    act(async () => {
      for (const end = now + ms; now < end; ) {
        now += 16;
        const due = timers;
        timers = [];
        for (const run of due) run();
      }
    });

  function setup(strict: boolean, first: string | null, streaming?: boolean) {
    const seen: { content: string; streaming?: boolean }[] = [];
    function Probe(props: { text: string | null; streaming?: boolean }) {
      seen.push(useSmoothText(props.text, { streaming: props.streaming, clock }));
      return null;
    }
    const view = (text: string | null, s?: boolean) => {
      const probe = createElement(Probe, { text, streaming: s });
      return strict ? createElement(StrictMode, null, probe) : probe;
    };
    return {
      seen,
      start: () => mount(view(first, streaming)),
      set: (text: string | null, s?: boolean) => act(async () => root!.render(view(text, s))),
    };
  }

  for (const strict of [false, true]) {
    test(`paces a growing string and ends in the same render as the source${strict ? " (StrictMode)" : ""}`, async () => {
      const t = setup(strict, null, true);
      await t.start();
      const text = "several words that arrive in one burst ".repeat(4);
      await t.set(text, true);
      expect(t.seen.at(-1)!.content).toBe("");
      await advance(160);
      const half = t.seen.at(-1)!.content;
      expect(half.length).toBeGreaterThan(20);
      expect(half.length).toBeLessThan(text.length - 20);
      expect(text.startsWith(half)).toBe(true);
      const renders = t.seen.length;
      await t.set(text + "end", false);
      expect(t.seen[renders]).toEqual({ content: text + "end", streaming: false });
      expect(t.seen.at(-1)).toEqual({ content: text + "end", streaming: false });
      expect(timers.length).toBe(0);
    });
  }

  test("text present on the first render, and text that replaces it, show at once", async () => {
    const t = setup(true, "restored so far", true);
    await t.start();
    expect(t.seen.every((s) => s.content === "restored so far")).toBe(true);
    const renders = t.seen.length;
    await t.set("another message", true);
    expect(t.seen.slice(renders).every((s) => s.content === "another message")).toBe(true);
    await t.set("", true);
    expect(t.seen.at(-1)!.content).toBe("");
    await t.set("a new one", true);
    await advance(400);
    expect(t.seen.at(-1)!.content).toBe("a new one");
  });
});
