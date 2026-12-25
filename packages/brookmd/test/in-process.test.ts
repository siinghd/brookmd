import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BrookClient, __resetDefaultPool, applyPatch, emptyBlockStore, getDefaultPool } from "../src/client";
import { createInProcessPool, createInProcessWorker } from "../src/in-process";
import type { Block, FromWorker, ParserConfig } from "../src/types";
import { createBrookCore } from "../src/worker-shell";

// Parsing with no Worker, on the real WASM.
const wasmPath = join(import.meta.dir, "..", "src", "wasm", "brook_md_core_bg.wasm");
const wasmTest = test.skipIf(!existsSync(wasmPath));

const DOC = `# Title

Some *text* with \`code\`, a [link](https://example.com) and an emoji 👩‍🚀.

| a | b |
|---|---|
| 1 | 2 |

- one
- two
  - nested

\`\`\`ts
const x = 1;
\`\`\`

> [!NOTE]
> An alert.

The end`;

const g = globalThis as { Worker?: unknown };
const realWorker = g.Worker;
beforeEach(() => {
  g.Worker = undefined;
  __resetDefaultPool();
});
afterEach(() => {
  g.Worker = realWorker;
  __resetDefaultPool();
});

const settle = async (client: BrookClient) => {
  await client.whenReady();
  await new Promise((r) => setTimeout(r, 0));
};

/** What the web worker produces for the same messages: its own core, fed directly. */
async function workerBlocks(chunks: string[], config: ParserConfig): Promise<Block[]> {
  const out: FromWorker[] = [];
  const { core, load } = createBrookCore((m) => out.push(m));
  await load(() => readFileSync(wasmPath));
  chunks.forEach((chunk, i) => core.handle({ type: "append", streamId: 1, chunk, config: i === 0 ? config : undefined }));
  core.handle({ type: "finalize", streamId: 1 });
  const store = emptyBlockStore();
  for (const m of out) if (m.type === "patch") applyPatch(store, JSON.parse(m.patch));
  return store.snapshot;
}

wasmTest("with no Worker the default pool still renders, with the worker's blocks", async () => {
  const config = { gfmFootnotes: true, blockData: true };
  // Uneven chunks, one of them inside the emoji.
  const chunks = DOC.match(/[\s\S]{1,7}/g)!;
  const client = new BrookClient({ config });
  for (const chunk of chunks) client.append(chunk);
  client.finalize();
  expect(client.getSnapshot()).toEqual([]); // delivered later, as a worker would
  await settle(client);
  const strip = (blocks: readonly Block[]) => blocks.map(({ kind, html, open }) => ({ kind, html, open }));
  expect(strip(client.getSnapshot())).toEqual(strip(await workerBlocks(chunks, config)));
  expect(client.getSnapshot().map((b) => b.kind.type)).toContain("Table");
  expect(client.getSnapshot().at(-1)!.html).toBe("<p>The end</p>");
});

wasmTest("raw HTML is escaped in process too", async () => {
  const client = new BrookClient({ pool: createInProcessPool() });
  client.append('<img src=x onerror="alert(1)">\n\n[x](javascript:alert(1))\n');
  client.finalize();
  await settle(client);
  const html = client.getSnapshot().map((b) => b.html).join("");
  expect(html).not.toContain("<img");
  expect(html).not.toContain("javascript:");
});

wasmTest("workers that start at the same time share one WASM instance", async () => {
  // A second init() finishing late would swap the instance under live parsers.
  const clients = Array.from({ length: 4 }, () => new BrookClient({ pool: createInProcessPool() }));
  clients.forEach((c, i) => c.append(`# Doc ${i}\n\ntext`));
  await Promise.all(clients.map(settle));
  clients.forEach((c, i) => {
    c.append(` more ${i}`);
    c.finalize();
  });
  await Promise.all(clients.map(settle));
  expect(clients.map((c) => c.toPlaintext())).toEqual([0, 1, 2, 3].map((i) => `Doc ${i}\n\ntext more ${i}`));
});

wasmTest("terminate() silences a worker, whether or not it had started", async () => {
  const heard: FromWorker[] = [];
  const early = createInProcessWorker();
  early.addEventListener("message", (ev) => heard.push(ev.data));
  early.terminate();

  const late = createInProcessWorker();
  await new Promise<void>((resolve) => late.addEventListener("message", (ev) => ev.data.type === "ready" && resolve()));
  late.addEventListener("message", (ev) => heard.push(ev.data));
  late.postMessage({ type: "append", streamId: 1, chunk: "x" });
  late.terminate();
  await new Promise((r) => setTimeout(r, 5));
  expect(heard).toEqual([]);
});

wasmTest("warm() works without a Worker", async () => {
  await getDefaultPool().warm();
  expect(getDefaultPool().workerCount).toBe(1);
});
