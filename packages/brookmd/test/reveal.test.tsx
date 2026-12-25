import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import { renderToStaticMarkup } from "react-dom/server";
import { BrookClient, BrookPool } from "../src/client";
import { mountBrookMarkdown } from "../src/dom";
import { BrookMarkdown } from "../src/react";
import { loadReveal } from "../src/reveal-load";
import type { Block, WorkerLike } from "../src/types";

// What can be checked without the Custom Highlight API, which only a browser has.
// Whether text fades once, and only once, is checked by web/reveal.smoke.mjs.

const g = globalThis as Record<string, unknown>;
const before = { document: g.document, Highlight: g.Highlight, CSS: g.CSS };
beforeAll(() => {
  g.document = new GlobalWindow().document;
});
afterAll(() => {
  Object.assign(g, before);
});

const block = (html: string, open: boolean): Block => ({
  id: 1, kind: { type: "Paragraph" }, start: 0, end: html.length, html, open, speculative: false,
});

test("without the Custom Highlight API nothing is loaded and rendering is the same", async () => {
  expect(loadReveal()).toBeNull();
  const fake = { getSnapshot: () => [block("<p>hi</p>", true)], subscribe: () => () => {} } as unknown as BrookClient;
  const [on, off] = [true, false].map((reveal) => {
    const host = document.createElement("div");
    const handle = mountBrookMarkdown(fake, host, { reveal, batch: false });
    handle.refresh();
    const html = host.innerHTML;
    handle.destroy();
    return html;
  });
  expect(on).toBe(off);
});

test("server markup is the same with and without `reveal`", () => {
  const fake = { getSnapshot: () => [block("<p>hi</p>", true)], subscribe: () => () => {} } as unknown as BrookClient;
  expect(renderToStaticMarkup(<BrookMarkdown client={fake} reveal />)).toBe(
    renderToStaticMarkup(<BrookMarkdown client={fake} />),
  );
});

test("a client counts as streaming until finalize(), not until the last patch lands", () => {
  const idle: WorkerLike = { postMessage() {}, addEventListener() {}, terminate() {} };
  const c = new BrookClient({ pool: new BrookPool(() => idle, 1) });
  expect(c.__isStreaming()).toBe(false); // nothing rendered yet
  (c as unknown as { store: { snapshot: Block[] } }).store.snapshot = [block("<p>hi</p>", true)];
  expect(c.__isStreaming()).toBe(true);
  // A chunk that ends in a blank line leaves no block open.
  (c as unknown as { store: { snapshot: Block[] } }).store.snapshot = [block("<p>hi</p>", false)];
  expect(c.__isStreaming()).toBe(true);
  c.finalize();
  expect(c.__isStreaming()).toBe(false);
});
