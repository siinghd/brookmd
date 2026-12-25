import { test, expect, beforeAll } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { GlobalWindow } from "happy-dom";
import { act, createElement } from "react";
import type { Decorator } from "../src/types";
import { BrookClient } from "../src/client";
import { createInProcessPool } from "../src/in-process";
import { BrookMarkdown } from "../src/react";
import { mountBrookMarkdown } from "../src/dom";

// Emphasis that is still being typed is shown as emphasis by the core. These run the
// real parser behind the real renderers, one character at a time, and look at what a
// reader sees after every one.

const wasmTest = test.skipIf(!existsSync(join(import.meta.dir, "../src/wasm/brook_md_core_bg.wasm")));

let win: GlobalWindow;
beforeAll(() => {
  win = new GlobalWindow();
  const g = globalThis as Record<string, unknown>;
  g.document = win.document;
  g.window = win;
  g.navigator = win.navigator;
  g.HTMLElement = win.HTMLElement;
  g.Node = win.Node;
  (g as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

const DOC =
  "- **Term**: some *text* here\n- **Next** one\n  1. __deep__ and ***both***\n\n" +
  "> **Note** _this_ is ~~not~~ it\n\n| **a** | b |\n|---|---|\n| *c* | **d** e |\n\n## A **big** end";

const mark: Decorator = { match: /text|deep|big/g, replace: (word) => word.toUpperCase() };

for (const blockData of [false, true]) {
  for (const decorators of [undefined, [mark]]) {
    const name = `${blockData ? "keyed lists" : "whole blocks"}${decorators ? " and decorators" : ""}`;

    wasmTest(`React shows no delimiter with ${name}`, async () => {
      const { createRoot } = await import("react-dom/client");
      const host = win.document.createElement("div");
      const root = createRoot(host as unknown as Element);
      const client = new BrookClient({ pool: createInProcessPool(), config: { blockData } });
      await act(async () => root.render(createElement(BrookMarkdown, { client, decorators })));
      await type(client, () => host.textContent ?? "", async (f) => act(async () => f()));
      const streamed = host.innerHTML;
      expect(host.querySelectorAll("strong").length).toBe(8);
      await act(async () => root.unmount());
      client.destroy();
      expect(streamed).toContain("<strong>Term</strong>");
    });

    wasmTest(`the DOM renderer shows no delimiter with ${name}`, async () => {
      const host = win.document.createElement("div");
      const client = new BrookClient({ pool: createInProcessPool(), config: { blockData } });
      const view = mountBrookMarkdown(client, host as unknown as HTMLElement, { batch: false, decorators });
      await type(client, () => host.textContent ?? "", async (f) => f());
      expect(host.querySelectorAll("strong").length).toBe(8);
      (view as { destroy(): void }).destroy();
      client.destroy();
    });
  }
}

async function type(client: BrookClient, seen: () => string, run: (f: () => unknown) => Promise<unknown>) {
  for (const ch of DOC) {
    await run(async () => {
      client.append(ch);
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(seen()).not.toMatch(/[*~_]/);
  }
  await run(async () => {
    client.finalize();
    await new Promise((r) => setTimeout(r, 0));
  });
  expect(seen()).toContain("Term: some ");
}
