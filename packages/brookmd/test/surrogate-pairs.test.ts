import { test, expect, beforeAll } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { BrookClient, BrookPool } from "../src/client";
import { WorkerCore, type ParserLike } from "../src/worker-core";
import type { FromWorker, ToWorker, WorkerLike } from "../src/types-core";

// End to end over the real WASM: BrookClient → WorkerCore → BrookParser, with
// source text cut at every UTF-16 unit. The parser takes UTF-8, so a half
// surrogate pair handed across the boundary becomes U+FFFD permanently.

const wasmUrl = new URL("../src/wasm/brook_md_core_bg.wasm", import.meta.url);
const haveWasm = existsSync(wasmUrl);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let BrookParser: any;
beforeAll(async () => {
  if (!haveWasm) return;
  const glue = "../src/wasm/brook_md_core.js"; // runtime specifier: no collection-time failure
  const mod = await import(glue);
  mod.initSync({ module: readFileSync(wasmUrl) });
  BrookParser = mod.BrookParser;
});

/** A worker that runs the real reducer and the real parser in this thread. */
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
    schedule: (fn) => fn(), // one parser append per message: the worst split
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

const newClient = () => new BrookClient({ pool: new BrookPool(() => new InProcessWorker(), 1) });
const html = (c: BrookClient) => c.getSnapshot().map((b) => b.html);

const DOC = "Great job \u{1F44D} done\n\n- \u{1F468}\u200D\u{1F469}\u200D\u{1F467} family\n\n\u{1F680}";

function oneShot(doc: string): string[] {
  const c = newClient();
  c.append(doc);
  c.finalize();
  return html(c);
}

test.skipIf(!haveWasm)("append(): one UTF-16 unit at a time renders the same as one shot", () => {
  const c = newClient();
  for (let i = 0; i < DOC.length; i++) {
    c.append(DOC[i]);
    expect(html(c).join("")).not.toContain("\uFFFD");
  }
  c.finalize();
  expect(html(c)).toEqual(oneShot(DOC));
});

test.skipIf(!haveWasm)("setContent(): a slice(0, i) typewriter renders the same as one shot", () => {
  const c = newClient();
  for (let i = 1; i <= DOC.length; i++) {
    c.setContent(DOC.slice(0, i));
    expect(html(c).join("")).not.toContain("\uFFFD");
  }
  c.setContent(DOC, { done: true });
  expect(html(c)).toEqual(oneShot(DOC));
});

test.skipIf(!haveWasm)("a half pair left at the end finalizes to one replacement character", () => {
  const c = newClient();
  c.append("cut \uD83D");
  c.finalize();
  expect(html(c)).toEqual(["<p>cut \uFFFD</p>"]);
});

test.skipIf(!haveWasm)("reset() mid pair starts the next document clean", () => {
  const c = newClient();
  c.append("old \uD83D");
  c.reset();
  c.append("new");
  c.finalize();
  expect(html(c)).toEqual(["<p>new</p>"]);
});
