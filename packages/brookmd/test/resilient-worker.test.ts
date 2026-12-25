import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { __resetWorkerFallback, createResilientWorker } from "../src/resilient-worker";
import type { FromWorker, ToWorker, WorkerLike } from "../src/types-core";
import * as realFallback from "../src/worker-fallback";

// Which worker runs, and what it is sent, when the first one cannot start. Fake
// workers only; web/delivery.smoke.mjs does the same with real ones in a browser.

class FakeWorker implements WorkerLike {
  sent: ToWorker[] = [];
  terminated = false;
  private listeners = new Map<string, (ev: { data: FromWorker; message?: string }) => void>();
  postMessage(msg: ToWorker) {
    this.sent.push(msg);
  }
  addEventListener(type: string, l: (ev: { data: FromWorker; message?: string }) => void) {
    this.listeners.set(type, l);
  }
  terminate() {
    this.terminated = true;
  }
  fire(type: string, ev: object = {}) {
    this.listeners.get(type)?.(ev as { data: FromWorker });
  }
  post(data: FromWorker) {
    this.fire("message", { data });
  }
}

const append = (chunk: string): ToWorker => ({ type: "append", streamId: 1, chunk });
const settle = () => new Promise((r) => setTimeout(r, 0));

/** A resilient worker with everything it says recorded. */
function start(primary: (() => WorkerLike) | null, startFallback?: () => WorkerLike) {
  const fallback = new FakeWorker();
  const causes: Array<string | null> = [];
  const worker = createResilientWorker(primary, async () => ({
    ...realFallback,
    startFallbackWorker: async (cause: string | null) => {
      causes.push(cause);
      return startFallback ? startFallback() : fallback;
    },
  }));
  const messages: FromWorker[] = [];
  const errors: string[] = [];
  worker.addEventListener("message", (ev) => messages.push(ev.data));
  worker.addEventListener("error", (ev) => errors.push(ev.message ?? ""));
  return { worker, fallback, causes, messages, errors };
}

afterEach(() => __resetWorkerFallback());

test("a worker that starts is passed through, and the fallback is never loaded", async () => {
  const primary = new FakeWorker();
  const t = start(() => primary);
  t.worker.postMessage(append("a"));
  expect(primary.sent).toEqual([append("a")]); // at once, not after ready
  primary.post({ type: "ready" });
  t.worker.postMessage(append("b"));
  expect(primary.sent.length).toBe(2);
  primary.fire("error", { message: "crashed later" }); // the pool's business
  await settle();
  expect(t.messages).toEqual([{ type: "ready" }]);
  expect(t.errors).toEqual(["crashed later"]);
  expect(t.causes).toEqual([]);
});

for (const [how, fail] of [
  ["an error event", (w: FakeWorker) => w.fire("error", { message: "boom" })],
  ["a WASM failure", (w: FakeWorker) => w.post({ type: "error", streamId: -1, message: "boom", fatal: true })],
] as const) {
  test(`${how} before the first answer replays everything into the fallback`, async () => {
    const primary = new FakeWorker();
    const t = start(() => primary);
    t.worker.postMessage(append("a"));
    fail(primary);
    t.worker.postMessage(append("b")); // while the fallback loads
    await settle();
    t.worker.postMessage(append("c"));
    expect(primary.terminated).toBe(true);
    expect(t.fallback.sent).toEqual([append("a"), append("b"), append("c")]);
    expect(t.causes).toEqual(["boom"]);
    t.fallback.post({ type: "ready" });
    fail(primary); // a late second failure of the replaced worker
    expect(t.messages).toEqual([{ type: "ready" }]);
    expect(t.errors).toEqual([]);
  });
}

test("a constructor that throws falls back, and later workers skip the attempt", async () => {
  let attempts = 0;
  const primary = () => {
    attempts++;
    throw new Error("cross-origin");
  };
  const first = start(primary);
  first.worker.postMessage(append("a"));
  await settle();
  expect(first.causes).toEqual(["cross-origin"]);
  expect(first.fallback.sent).toEqual([append("a")]);
  // Not remembered until the fallback has proved itself.
  start(primary);
  expect(attempts).toBe(2);
  first.fallback.post({ type: "ready" });
  const third = start(primary);
  await settle();
  expect(attempts).toBe(2);
  // ...and forgotten if it then fails, so the worker file gets another chance.
  third.fallback.fire("error");
  start(primary);
  expect(attempts).toBe(3);
});

test("when both fail, one error names both causes and the policy to change", async () => {
  const primary = new FakeWorker();
  const t = start(() => primary);
  primary.fire("error"); // a 404: browsers give no message
  await settle();
  t.fallback.fire("error"); // a blob: refused by a CSP: no message either
  await settle();
  expect(t.fallback.terminated).toBe(true);
  expect(t.errors.length).toBe(1);
  expect(t.errors[0]).toContain("the worker file could not be loaded; the copy embedded in the package failed too");
  expect(t.errors[0]).toContain("'wasm-unsafe-eval'");
  expect(t.errors[0]).toContain("worker-src blob:");
  expect(t.errors[0]).not.toContain("optimizeDeps");
});

test("a failure that is not about policy does not blame it", () => {
  expect(realFallback.explainFailure(null, "out of memory")).toBe("the copy embedded in the package failed: out of memory.");
});

test("a fallback that cannot be loaded is reported, not thrown", async () => {
  const worker = createResilientWorker(null, () => Promise.reject(new Error("chunk 404")));
  const errors: string[] = [];
  worker.addEventListener("error", (ev) => errors.push(ev.message ?? ""));
  worker.postMessage(append("a"));
  await settle();
  expect(errors).toEqual(["loading its replacement failed too: chunk 404. It may need a page reload."]);
});

test("terminate() while the fallback is loading stops it", async () => {
  const t = start(null);
  t.worker.postMessage(append("a"));
  t.worker.terminate();
  await settle();
  expect(t.fallback.sent).toEqual([]);
  expect(t.errors).toEqual([]);
});

test("the Vite hint is printed on a page with no `process`, and only where Vite pre-bundled", async () => {
  // Vite's dev output substitutes NODE_ENV, and a page has no `process`. The hint
  // comes from where the module is served, so run it there.
  const bundle = (nodeEnv?: string) => build({
    stdin: {
      contents: `import { startFallbackWorker } from "./worker-fallback";
globalThis.Worker = class { addEventListener() {} };
console.warn = (m) => console.log(m);
delete globalThis.process;
await startFallbackWorker("404");
console.log("started");`,
      resolveDir: join(import.meta.dir, "../src"),
      loader: "ts",
    },
    bundle: true,
    write: false,
    format: "esm",
    platform: "neutral", // else esbuild defines NODE_ENV by itself
    define: nodeEnv ? { "process.env.NODE_ENV": JSON.stringify(nodeEnv) } : {},
    plugins: [
      {
        name: "embedded",
        setup(b) {
          b.onResolve({ filter: /\/embedded$/ }, () => ({ path: "embedded", namespace: "stub" }));
          b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
            contents: `export const workerCode = "x"; export const wasmBase64 = async () => "";`,
          }));
        },
      },
    ],
  });
  const dir = mkdtempSync(join(tmpdir(), "brook-vite-hint-"));
  const run = async (sub: string, nodeEnv?: string) => {
    const out = await bundle(nodeEnv);
    mkdirSync(join(dir, sub), { recursive: true });
    const file = join(dir, sub, "worker-fallback.mjs");
    writeFileSync(file, out.outputFiles![0]!.text);
    const proc = Bun.spawn(["node", file], { stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    expect(stderr).toBe("");
    return stdout;
  };
  try {
    expect(await run("node_modules/.vite/deps", "development")).toContain('optimizeDeps: { exclude: ["brookmd"] }');
    const elsewhere = await run("assets", "development");
    expect(elsewhere).toContain("the worker file did not start (404)");
    expect(elsewhere).not.toContain("Vite");
    expect(await run("assets", "production")).toBe("started\n");
    // Not bundled at all: `process` is missing, which must not throw.
    expect(await run("assets")).toBe("started\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
