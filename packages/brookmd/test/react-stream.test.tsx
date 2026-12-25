import { test, expect, afterEach, beforeAll, spyOn } from "bun:test";
import { GlobalWindow } from "happy-dom";
import { createElement, act } from "react";
import type { FromWorker, ToWorker, WorkerLike } from "../src/types";
import { BrookClient, BrookPool } from "../src/client";
import { __resetWarnOnce } from "../src/warn";
import { BrookMarkdown, useBrookStream, useBrookMarkdownString } from "../src/react";

// Synchronous fake worker (same shape as the other suites).
class FakeWorker implements WorkerLike {
  sent: ToWorker[] = [];
  private listener: ((ev: { data: FromWorker }) => void) | null = null;
  postMessage(msg: ToWorker) {
    this.sent.push(msg);
  }
  addEventListener(_t: "message", l: (ev: { data: FromWorker }) => void) {
    this.listener = l;
  }
  terminate() {}
  fire(msg: FromWorker) {
    this.listener?.({ data: msg });
  }
}

// Every worker the shared default pool builds, captured file-wide so the
// liveness test can find a client's stream by its (monotonic) streamId even
// when the pool reuses a worker created by an earlier test.
const allWorkers: FakeWorker[] = [];

let win: GlobalWindow;
beforeAll(() => {
  win = new GlobalWindow();
  const g = globalThis as Record<string, unknown>;
  g.document = win.document;
  g.window = win;
  g.navigator = win.navigator;
  g.HTMLElement = win.HTMLElement;
  g.Node = win.Node;
  // The default pool builds `new Worker(...)`; capture them. Most tests assert
  // on the client's own append/finalize (prototype spies) — robust to the
  // pool reusing workers — but the liveness test needs the worker to fire a
  // patch back through.
  g.Worker = class extends FakeWorker {
    constructor() {
      super();
      allWorkers.push(this);
    }
  } as unknown;
  (g as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

// Find the worker + streamId of the most recently opened stream (highest
// streamId across ANY message — append/reset/dispose all carry it, so this
// works even when a single-use stream was consumed away under StrictMode and no
// append survived).
function latestStream(): { worker: FakeWorker; streamId: number } {
  let best: { worker: FakeWorker; streamId: number } | null = null;
  for (const w of allWorkers) {
    for (const m of w.sent) {
      const sid = (m as { streamId?: number }).streamId;
      if (typeof sid === "number" && (best === null || sid > best.streamId)) {
        best = { worker: w, streamId: sid };
      }
    }
  }
  if (!best) throw new Error("no stream opened on any default-pool worker");
  return best;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

// An unmount destroys its client one macrotask later. Let that run inside the test that
// caused it, or it lands in the call log of the next one.
afterEach(async () => {
  await tick();
});

async function mount(node: ReturnType<typeof createElement>) {
  const { createRoot } = await import("react-dom/client");
  const host = win.document.createElement("div");
  const root = createRoot(host as unknown as Element);
  await act(async () => {
    root.render(node);
  });
  return { host, root };
}

test("<BrookMarkdown stream> pipes an AsyncIterable: append per chunk, then finalize once", async () => {
  const appendSpy = spyOn(BrookClient.prototype, "append");
  const finalizeSpy = spyOn(BrookClient.prototype, "finalize");
  try {
    async function* gen() {
      yield "# Hi\n";
      yield "body";
    }
    await mount(createElement(BrookMarkdown, { stream: gen() }));
    await act(async () => {
      await tick(); // let pipeFrom drain the generator
    });
    const appended = appendSpy.mock.calls.map((c) => c[0]).join("");
    expect(appended).toContain("# Hi");
    expect(appended).toContain("body");
    expect(finalizeSpy.mock.calls.length).toBe(1);
  } finally {
    appendSpy.mockRestore();
    finalizeSpy.mockRestore();
  }
});

test("useBrookStream destroys its owned client on unmount, and only then", async () => {
  let captured: BrookClient | null = null;
  function Probe({ stream }: { stream: AsyncIterable<string> }) {
    captured = useBrookStream(stream);
    return createElement("div", null, "ok");
  }
  async function* gen() {
    yield "x";
  }
  const { root } = await mount(createElement(Probe, { stream: gen() }));
  await act(async () => {
    await tick();
  });
  expect(captured).not.toBeNull();
  const destroySpy = spyOn(captured!, "destroy");
  expect(destroySpy).not.toHaveBeenCalled(); // alive while mounted
  await act(async () => {
    root.unmount();
    // The teardown is one macrotask late on purpose, so StrictMode's simulated
    // unmount can cancel it.
    await tick();
  });
  expect(destroySpy).toHaveBeenCalledTimes(1); // destroyed exactly once, on unmount
});

test("<BrookMarkdown client> NEVER destroys the caller-owned client on unmount", async () => {
  const created: FakeWorker[] = [];
  const pool = new BrookPool(() => {
    const w = new FakeWorker();
    created.push(w);
    return w;
  }, 1);
  const client = new BrookClient({ pool });
  client.append(""); // force worker creation
  const destroySpy = spyOn(client, "destroy");
  const { root } = await mount(createElement(BrookMarkdown, { client }));
  await act(async () => {
    root.unmount();
  });
  expect(destroySpy).not.toHaveBeenCalled(); // ownership invariant
});

test("toggling between `client` and `stream` props does not violate the Rules of Hooks", async () => {
  const created: FakeWorker[] = [];
  const pool = new BrookPool(() => {
    const w = new FakeWorker();
    created.push(w);
    return w;
  }, 1);
  const caller = new BrookClient({ pool });
  caller.append("");
  async function* gen() {
    yield "a";
  }
  const { createRoot } = await import("react-dom/client");
  const host = win.document.createElement("div");
  const root = createRoot(host as unknown as Element);
  // Switch the SAME root across modes — a conditional hook would make React throw
  // 'rendered more/fewer hooks than during the previous render'.
  await act(async () => {
    root.render(createElement(BrookMarkdown, { client: caller }));
  });
  await act(async () => {
    root.render(createElement(BrookMarkdown, { stream: gen() }));
  });
  await act(async () => {
    await tick();
  });
  await act(async () => {
    root.render(createElement(BrookMarkdown, { client: caller }));
  });
  await act(async () => {
    root.unmount();
  });
  expect(true).toBe(true); // reaching here without a hooks-order throw is the assertion
});

test("React StrictMode double-mount never double-finalizes and never throws", async () => {
  const { StrictMode } = await import("react");
  const finalizeSpy = spyOn(BrookClient.prototype, "finalize");
  try {
    async function* gen() {
      yield "a";
      yield "b";
    }
    await mount(createElement(StrictMode, null, createElement(BrookMarkdown, { stream: gen() })));
    await act(async () => {
      await tick();
    });
    // The safety guarantee: a superseded effect run aborts WITHOUT finalizing,
    // so the stream finalizes at most once even under the dev double-mount.
    expect(finalizeSpy.mock.calls.length).toBeLessThanOrEqual(1);
  } finally {
    finalizeSpy.mockRestore();
  }
});

// LIVENESS (the regression the advisor caught): under StrictMode the dev
// double-mount destroys then remounts the SAME client; without reattach() its
// pool handler stays deleted and every patch is dropped → blank render. This
// asserts the client still RECEIVES patches after the StrictMode cycle.
test("React StrictMode: the owned client still receives patches (no blank render)", async () => {
  const { StrictMode } = await import("react");
  const { createRoot } = await import("react-dom/client");
  let client: BrookClient | null = null;
  function Probe({ stream }: { stream: AsyncIterable<string> }) {
    client = useBrookStream(stream);
    return createElement("div", null, "ok");
  }
  async function* gen() {
    yield "a";
  }
  const host = win.document.createElement("div");
  const root = createRoot(host as unknown as Element);
  await act(async () => {
    root.render(createElement(StrictMode, null, createElement(Probe, { stream: gen() })));
  });
  await act(async () => {
    await tick();
  });
  // Fire a patch back on the stream this client opened (highest streamId).
  const { worker: w, streamId: sid } = latestStream();
  await act(async () => {
    w.fire({
      type: "patch",
      streamId: sid,
      patch: JSON.stringify({
        newly_committed: [
          { id: 1, kind: { type: "Paragraph" }, start: 0, end: 0, html: "<p>a</p>", open: false, speculative: false },
        ],
        active: [],
      }),
      appendedBytes: 0, parseMicros: 0, retainedBytes: 0, wasmMemoryBytes: 0,
    });
  });
  // Without reattach() the StrictMode-destroyed handler would drop this patch
  // and the snapshot would stay empty (blank render). With it, the patch lands.
  expect(client!.getSnapshot().length).toBeGreaterThan(0);
  await act(async () => {
    root.unmount();
  });
});

test("#5: tag-level overrides apply to OPEN (streaming) blocks, not just settled ones", async () => {
  const created: FakeWorker[] = [];
  const pool = new BrookPool(() => {
    const w = new FakeWorker();
    created.push(w);
    return w;
  }, 1);
  const client = new BrookClient({ pool });
  client.append(""); // force worker creation + assign the stream id
  const sid = (created[0].sent[0] as { streamId: number }).streamId;
  // A tag-level <a> override that stamps a marker attribute.
  const components = { a: (p: Record<string, unknown>) => createElement("a", { ...p, "data-ovr": "1" }) };
  const { host } = await mount(createElement(BrookMarkdown, { client, components }));
  await act(async () => {
    created[0].fire({
      type: "patch",
      streamId: sid,
      patch: JSON.stringify({
        newly_committed: [],
        active: [
          { id: 1, kind: { type: "Paragraph" }, start: 0, end: 0, html: '<p>see <a href="/x">link</a></p>', open: true, speculative: false },
        ],
      }),
      appendedBytes: 0, parseMicros: 0, retainedBytes: 0, wasmMemoryBytes: 0,
    });
  });
  // Pre-#5, an OPEN block rendered via raw innerHTML so the override was invisible.
  expect(host.innerHTML).toContain("data-ovr");
});

test("#5: a supplied sanitize runs on component-rendered blocks (closes the bypass)", async () => {
  const created: FakeWorker[] = [];
  const pool = new BrookPool(() => {
    const w = new FakeWorker();
    created.push(w);
    return w;
  }, 1);
  const client = new BrookClient({ pool });
  client.append("");
  const sid = (created[0].sent[0] as { streamId: number }).streamId;
  const components = { a: (p: Record<string, unknown>) => createElement("a", p) };
  const sanitize = (html: string) => html.replace(/SECRET/g, "");
  const { host } = await mount(createElement(BrookMarkdown, { client, components, sanitize }));
  await act(async () => {
    created[0].fire({
      type: "patch",
      streamId: sid,
      patch: JSON.stringify({
        newly_committed: [
          { id: 1, kind: { type: "Paragraph" }, start: 0, end: 0, html: "<p>SECRET data</p>", open: false, speculative: false },
        ],
        active: [],
      }),
      appendedBytes: 0, parseMicros: 0, retainedBytes: 0, wasmMemoryBytes: 0,
    });
  });
  expect(host.innerHTML).not.toContain("SECRET"); // sanitize ran even with components
  expect(host.innerHTML).toContain("data"); // the rest survives
});

test("useBrookMarkdownString diffs a growing string into appends and finalizes when done", async () => {
  const appendSpy = spyOn(BrookClient.prototype, "append");
  const finalizeSpy = spyOn(BrookClient.prototype, "finalize");
  try {
    function Probe({ content, streaming }: { content: string; streaming: boolean }) {
      useBrookMarkdownString(content, { streaming });
      return createElement("div", null, "ok");
    }
    const { root } = await mount(createElement(Probe, { content: "# A\n", streaming: true }));
    await act(async () => {
      root.render(createElement(Probe, { content: "# A\nbody", streaming: false }));
    });
    const appended = appendSpy.mock.calls.map((c) => c[0]).join("");
    expect(appended).toContain("# A\n");
    expect(appended).toContain("body");
    expect(finalizeSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
    await act(async () => {
      root.unmount();
    });
  } finally {
    appendSpy.mockRestore();
    finalizeSpy.mockRestore();
  }
});

const firePatch = (worker: FakeWorker, streamId: number, id: number, html: string) =>
  worker.fire({
    type: "patch", streamId,
    patch: JSON.stringify({
      newly_committed: [{ id, kind: { type: "Paragraph" }, start: 0, end: 0, html, open: false, speculative: false }],
      active: [],
    }),
    appendedBytes: 0, parseMicros: 0, retainedBytes: 0, wasmMemoryBytes: 0,
  });

// FLAGSHIP integration: a transient worker death mid-stream heals invisibly —
// the view stays on screen, patches keep flowing on the fresh worker, and the
// caller's onError is NEVER called.
test("useBrookStream heals a transient worker death mid-stream (no blank, no onError)", async () => {
  const errors: Error[] = [];
  let client: BrookClient | null = null;
  function Probe({ stream }: { stream: AsyncIterable<string> }) {
    client = useBrookStream(stream, { onError: (e) => errors.push(e) });
    return createElement("div", null, "ok");
  }
  async function* gen() {
    yield "# Title\n\nbody";
  }
  const { root } = await mount(createElement(Probe, { stream: gen() }));
  await act(async () => {
    await tick(); // pipeFrom appends the chunk + finalizes (buffers the doc)
  });
  const s1 = latestStream();
  await act(async () => {
    firePatch(s1.worker, s1.streamId, 1, "<p>body</p>"); // render content
  });
  expect(client!.getSnapshot().length).toBeGreaterThan(0);

  // The worker dies — recovery re-feeds the buffered stream to a fresh worker.
  await act(async () => {
    s1.worker.fire({ type: "error", streamId: s1.streamId, message: "boom", fatal: true });
    await Promise.resolve(); // let the recovery microtask acquire + re-drive
  });
  expect(client!.getSnapshot().length).toBeGreaterThan(0); // never blanked
  expect(errors.length).toBe(0); // healed invisibly — onError not called
  expect(client!.failed).toBeNull();

  // The fresh worker keeps streaming the recovered document.
  const s2 = latestStream();
  expect(s2.worker).not.toBe(s1.worker);
  await act(async () => {
    firePatch(s2.worker, s2.streamId, 1, "<p>body more</p>");
  });
  expect(client!.getSnapshot().length).toBeGreaterThan(0);
  await act(async () => {
    root.unmount();
  });
});

// A TERMINAL fatal (recovery re-feed's replacement also dies) DOES reach onError,
// carrying the preserved `fatal` bit.
test("a terminal worker fatal reaches useBrookStream's onError with the fatal flag set", async () => {
  const errors: Array<Error & { fatal?: boolean }> = [];
  function Probe({ stream }: { stream: AsyncIterable<string> }) {
    useBrookStream(stream, { onError: (e) => errors.push(e) });
    return createElement("div", null, "ok");
  }
  async function* gen() {
    yield "hello";
  }
  const { root } = await mount(createElement(Probe, { stream: gen() }));
  await act(async () => {
    await tick();
  });
  // First fatal → transparent recovery (heals, no onError yet).
  // Both workers had started: one that never does is replaced by the embedded copy.
  const s1 = latestStream();
  await act(async () => {
    s1.worker.fire({ type: "ready" });
    s1.worker.fire({ type: "error", streamId: s1.streamId, message: "gone 1", fatal: true });
    await Promise.resolve(); // recovery microtask acquires the replacement
  });
  expect(errors.length).toBe(0);
  // The replacement ALSO dies → terminal → onError fires with the fatal bit.
  const s2 = latestStream();
  await act(async () => {
    s2.worker.fire({ type: "ready" });
    s2.worker.fire({ type: "error", streamId: s2.streamId, message: "gone 2", fatal: true });
  });
  expect(errors.length).toBe(1); // reported exactly once (not double via pipe catch)
  expect(errors[0].fatal).toBe(true); // the bridge preserved the fatal bit
  await act(async () => {
    root.unmount();
  });
});

test("useBrookMarkdownString: omitting `streaming` leaves it open; `streaming:false` finalizes", async () => {
  const finalizeSpy = spyOn(BrookClient.prototype, "finalize");
  try {
    function Probe({ content, streaming }: { content: string; streaming?: boolean }) {
      useBrookMarkdownString(content, streaming === undefined ? undefined : { streaming });
      return createElement("div", null, "ok");
    }
    // Omitted → never finalized (safe for a still-growing controlled string).
    const r1 = await mount(createElement(Probe, { content: "# A" }));
    expect(finalizeSpy.mock.calls.length).toBe(0);
    await act(async () => {
      r1.root.unmount();
    });
    // streaming:false → finalized, so the last block commits.
    finalizeSpy.mockClear();
    const r2 = await mount(createElement(Probe, { content: "# A", streaming: false }));
    expect(finalizeSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
    await act(async () => {
      r2.root.unmount();
    });
  } finally {
    finalizeSpy.mockRestore();
  }
});

// --------------------------------------------------------------------------
// Single-use sources: every chunk exactly once, whatever React does to effects.
// --------------------------------------------------------------------------

/** Text appended to each client, and how often each was finalized / destroyed. */
function recordClients() {
  const text = new Map<BrookClient, string>();
  const log: string[] = [];
  const proto = BrookClient.prototype;
  const original = { append: proto.append, finalize: proto.finalize, destroy: proto.destroy, reset: proto.reset };
  proto.append = function (this: BrookClient, chunk: string) {
    text.set(this, (text.get(this) ?? "") + chunk);
    if (chunk) log.push(`append:${chunk}`);
    return original.append.call(this, chunk);
  };
  for (const name of ["finalize", "destroy", "reset"] as const) {
    proto[name] = function (this: BrookClient) {
      log.push(name);
      return original[name].call(this);
    };
  }
  return { log, text, restore: () => void Object.assign(proto, original) };
}

/** A source whose chunks are pushed by the test. */
function manualSource() {
  const queue: string[] = [];
  let wake: (() => void) | null = null;
  let ended = false;
  let failure: Error | null = null;
  async function* gen() {
    for (;;) {
      while (queue.length > 0) yield queue.shift()!;
      if (failure) throw failure;
      if (ended) return;
      await new Promise<void>((resolve) => (wake = resolve));
    }
  }
  const poke = () => {
    wake?.();
    wake = null;
  };
  return {
    stream: gen(),
    push: (chunk: string) => (queue.push(chunk), poke()),
    end: () => ((ended = true), poke()),
    fail: (e: Error) => ((failure = e), poke()),
  };
}

const settle = () =>
  act(async () => {
    await tick();
    await tick();
  });

/** Unmount and let the one-macrotask teardown run, so it cannot leak into the next test. */
const unmount = (root: { unmount(): void }) =>
  act(async () => {
    root.unmount();
    await tick();
  });

test("StrictMode reads an async generator once: every chunk, one finalize", async () => {
  const { StrictMode } = await import("react");
  const rec = recordClients();
  try {
    async function* gen() {
      yield "# Title\n\n";
      await tick();
      yield "one ";
      await tick();
      yield "two";
    }
    const { root } = await mount(createElement(StrictMode, null, createElement(BrookMarkdown, { stream: gen() })));
    await settle();
    await settle();
    expect(rec.log).toEqual(["append:# Title\n\n", "append:one ", "append:two", "finalize"]);
    await unmount(root);
    expect(rec.log.filter((l) => l === "destroy").length).toBe(1);
  } finally {
    rec.restore();
  }
});

test("StrictMode reads a Response once: the whole body, one finalize", async () => {
  const { StrictMode } = await import("react");
  const rec = recordClients();
  try {
    const stream = new Response("# Title\n\nthe whole body");
    const { root } = await mount(createElement(StrictMode, null, createElement(BrookMarkdown, { stream })));
    await settle();
    expect([...rec.text.values()]).toEqual(["# Title\n\nthe whole body"]);
    expect(rec.log.filter((l) => l === "finalize").length).toBe(1);
    await unmount(root);
  } finally {
    rec.restore();
  }
});

test("swapping `stream` mid-flight resets once and drops the old source's late chunks", async () => {
  const rec = recordClients();
  try {
    const a = manualSource();
    const b = manualSource();
    const { root } = await mount(createElement(BrookMarkdown, { stream: a.stream }));
    a.push("old");
    await settle();
    await act(async () => root.render(createElement(BrookMarkdown, { stream: b.stream })));
    a.push("late");
    a.end();
    b.push("new");
    b.end();
    await settle();
    expect(rec.log).toEqual(["append:old", "reset", "append:new", "finalize"]);
    await unmount(root);
  } finally {
    rec.restore();
  }
});

test("a real unmount destroys once, and nothing is appended or reported afterwards", async () => {
  const rec = recordClients();
  const errors: Error[] = [];
  try {
    const src = manualSource();
    const { root } = await mount(
      createElement(BrookMarkdown, { stream: src.stream, onError: (e: Error) => errors.push(e) }),
    );
    src.push("a");
    await settle();
    await unmount(root);
    src.push("late");
    src.fail(new Error("late failure"));
    await settle();
    expect(rec.log).toEqual(["append:a", "destroy"]);
    expect(errors).toEqual([]);
  } finally {
    rec.restore();
  }
});

test("a source that fails right after the unmount is not reported", async () => {
  const errors: Error[] = [];
  const src = manualSource();
  const { root } = await mount(
    createElement(BrookMarkdown, { stream: src.stream, onError: (e: Error) => errors.push(e) }),
  );
  await settle();
  await act(async () => {
    root.unmount();
    src.fail(new Error("racing the teardown timer"));
    await tick();
  });
  await settle();
  expect(errors).toEqual([]);
});

test("`stream` going null stops reading, keeps the content, and does not destroy", async () => {
  const rec = recordClients();
  try {
    const src = manualSource();
    const { host, root } = await mount(createElement(BrookMarkdown, { stream: src.stream }));
    src.push("kept");
    await settle();
    const s = latestStream();
    await act(async () => firePatch(s.worker, s.streamId, 1, "<p>kept</p>"));
    await act(async () => {
      root.render(createElement(BrookMarkdown, { stream: null }));
      await tick();
    });
    src.push("late");
    await settle();
    expect(rec.log).toEqual(["append:kept"]);
    expect(host.innerHTML).toContain("<p>kept</p>");

    // The next conversation turn replaces it.
    const next = manualSource();
    await act(async () => root.render(createElement(BrookMarkdown, { stream: next.stream })));
    next.push("next");
    await settle();
    expect(rec.log).toEqual(["append:kept", "reset", "append:next"]);
    await unmount(root);
  } finally {
    rec.restore();
  }
});

test("`stream={null}` with nothing else renders an empty document instead of throwing", async () => {
  const { host } = await mount(createElement(BrookMarkdown, { stream: null }));
  expect(host.innerHTML).toBe('<div class="brook-md"></div>');
});

test("the same re-iterable `stream` returning after null starts over instead of duplicating", async () => {
  const rec = recordClients();
  try {
    const gates: Array<() => void> = [];
    const stream = {
      async *[Symbol.asyncIterator]() {
        for (const c of ["a ", "b ", "c "]) {
          yield c;
          await new Promise<void>((resolve) => gates.push(resolve));
        }
      },
    };
    const step = async () => {
      gates.splice(0).forEach((open) => open());
      await settle();
    };
    const { root } = await mount(createElement(BrookMarkdown, { stream }));
    await settle();
    await step();
    await act(async () => root.render(createElement(BrookMarkdown, { stream: null })));
    await step();
    await act(async () => root.render(createElement(BrookMarkdown, { stream })));
    await settle();
    for (let i = 0; i < 3; i++) await step();
    expect(rec.log).toEqual([
      "append:a ", "append:b ",
      "reset", "append:a ", "append:b ", "append:c ", "finalize",
    ]);
    await unmount(root);
  } finally {
    rec.restore();
  }
});

test("the same single-use `stream` returning after null keeps the text already read", async () => {
  const response = () => new Response("kept");
  async function* gen() {
    yield "kept";
  }
  // An iterator with no `return()` is not closed by the abort, so it resumes.
  let n = 0;
  const parts = ["kept", " more"];
  const resumable = {
    [Symbol.asyncIterator]() {
      return this;
    },
    next: async () => {
      if (n < parts.length) return { done: false as const, value: parts[n++] };
      return { done: true as const, value: undefined };
    },
  };
  for (const stream of [response(), response().body!, gen(), resumable]) {
    const rec = recordClients();
    try {
      const { root } = await mount(createElement(BrookMarkdown, { stream }));
      await settle();
      await act(async () => root.render(createElement(BrookMarkdown, { stream: null })));
      await settle();
      await act(async () => root.render(createElement(BrookMarkdown, { stream })));
      await settle();
      expect(rec.log).not.toContain("reset");
      expect([...rec.text.values()].join("")).toBe(stream === resumable ? "kept more" : "kept");
      await unmount(root);
    } finally {
      rec.restore();
    }
  }
});

// --------------------------------------------------------------------------
// Errors are never swallowed.
// --------------------------------------------------------------------------

async function* failing(): AsyncGenerator<string> {
  yield "partial";
  throw new Error("connection lost");
}

test("a rejecting stream with no handler reaches console.error exactly once", async () => {
  const consoleError = spyOn(console, "error").mockImplementation(() => {});
  try {
    await mount(createElement(BrookMarkdown, { stream: failing() }));
    await settle();
    expect(consoleError.mock.calls.map((c) => (c[0] as Error).message)).toEqual(["connection lost"]);
  } finally {
    consoleError.mockRestore();
  }
});

test("a rejecting stream goes to onError / onStreamError (onError wins), not the console", async () => {
  const consoleError = spyOn(console, "error").mockImplementation(() => {});
  try {
    const got: string[] = [];
    const onError = (e: Error) => got.push(`onError:${e.message}`);
    const onStreamError = (e: Error) => got.push(`onStreamError:${e.message}`);
    await mount(createElement(BrookMarkdown, { stream: failing(), onStreamError }));
    await settle();
    await mount(createElement(BrookMarkdown, { stream: failing(), onError, onStreamError }));
    await settle();
    expect(got).toEqual(["onStreamError:connection lost", "onError:connection lost"]);
    expect(consoleError).not.toHaveBeenCalled();
  } finally {
    consoleError.mockRestore();
  }
});

test("a `stream` that is not a stream is reported, and never takes the page down", async () => {
  const consoleError = spyOn(console, "error").mockImplementation(() => {});
  try {
    for (const stream of ["hello", false, 7]) {
      consoleError.mockClear();
      const bad = createElement(BrookMarkdown, { stream } as never);
      const { host, root } = await mount(createElement("div", null, "SIB", bad));
      await settle();
      expect(host.innerHTML).toBe('<div>SIB<div class="brook-md"></div></div>');
      expect(consoleError.mock.calls.length).toBe(1);
      const errors: Error[] = [];
      const handled = createElement(BrookMarkdown, { stream, onError: (e: Error) => errors.push(e) } as never);
      const second = await mount(handled);
      // The same value coming back after null takes the replay path.
      await act(async () => second.root.render(createElement(BrookMarkdown, { stream: null })));
      await act(async () => second.root.render(handled));
      await settle();
      expect(errors.length).toBe(2);
      expect(consoleError.mock.calls.length).toBe(1);
      await unmount(root);
      await unmount(second.root);
    }
  } finally {
    consoleError.mockRestore();
  }
});

test("dev: a failed or already-read Response warns with the status and never the URL", async () => {
  __resetWarnOnce();
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const failed = new Response("<h1>nope</h1>", { status: 502 });
    Object.defineProperty(failed, "url", { value: "https://api.test/?key=SECRET" });
    await mount(createElement(BrookMarkdown, { stream: failed }));
    await settle();
    const used = new Response("x");
    await used.text();
    await mount(createElement(BrookMarkdown, { stream: used }));
    await settle();
    const messages = warn.mock.calls.map((c) => String(c[0]));
    expect(messages.length).toBe(2);
    expect(messages[0]).toContain("502");
    expect(messages[1]).toContain("already been read");
    expect(messages.join()).not.toContain("SECRET");
  } finally {
    warn.mockRestore();
    __resetWarnOnce();
  }
});
