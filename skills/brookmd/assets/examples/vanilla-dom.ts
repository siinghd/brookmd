/**
 * Framework-free: `BrookClient` + `mountBrookMarkdown`. No React, no Vue — the
 * `brookmd/client` and `brookmd/dom` subpaths pull no framework peer at all.
 *
 * The DOM renderer's `components` map has ONE contract: block-kind (and
 * component-tag) keys only, values `(props) => HTMLElement | string`. There is
 * no lowercase tag-level override path here (that is React-only).
 */
import "brookmd/styles.css";
import { BrookClient, chatDefaults, createUrlPolicy, getDefaultPool } from "brookmd/client";
import { mountBrookMarkdown, type MountHandle, type MountOptions } from "brookmd/dom";

// Hoisted: a stable identity keeps the renderer off the rebuild path.
const OPTIONS: MountOptions = {
  components: {
    // Block contract: `props` has the rendered `html`, the typed data and `open`, true
    // while the block is still streaming. For KaTeX, Mermaid and table buttons see
    // `brookmd/enhance`.
    Rule: (): HTMLElement => {
      const el = document.createElement("div");
      el.className = "divider";
      el.setAttribute("role", "separator");
      return el;
    },
  },
  // Images load from your own origin only.
  urlTransform: createUrlPolicy(),
  className: "brook-caret",
  stickToBottom: true,
  virtualize: true,
  role: "log",
  ariaLive: "polite",
  // "wavefront" (the default) colours the frozen prefix and leaves the line
  // being typed plain; "eager" recolours the tail on every patch.
  streamingHighlight: "wavefront",
  // One DOM write per animation frame; finalize() always flushes synchronously.
  batch: true,
  // Morph a growing block's subtree in place so selection/focus in the tail survives.
  morphOpenBlocks: true,
};

export async function renderChat(container: HTMLElement, url: string): Promise<MountHandle> {
  // Boot WASM before the first token.
  getDefaultPool().warm();

  const client = new BrookClient({
    config: chatDefaults,
    // Default true: one transparent re-feed if the worker dies (e.g. a stale
    // hashed worker URL after a deploy). A second death before new
    // text arrives is terminal.
    recovery: true,
    onError: (err) => {
      if (err.fatal) container.classList.add("brook-dead");
      console.error("brookmd:", err.message);
    },
  });

  const handle = mountBrookMarkdown(client, container, OPTIONS);

  // pipeFrom accepts a Response, a ReadableStream<Uint8Array>, or an
  // AsyncIterable<string>. It decodes an event-stream Response, and calls finalize() at
  // the end (an abort does not).
  const ac = new AbortController();
  const response = await fetch(url, { signal: ac.signal });
  if (response.ok) await client.pipeFrom(response, { signal: ac.signal });
  else container.textContent = `The request failed with status ${response.status}.`; // not its body

  return {
    destroy() {
      ac.abort();
      handle.destroy();
      client.destroy(); // caller-owned client: the mount never destroys it
    },
    refresh: handle.refresh,
    openBlockId: handle.openBlockId,
  };
}

/**
 * Already holding a growing string instead of a stream? Skip the append loop and
 * call `setContent` — the same primitive the framework helpers wrap. Pass
 * `{ done: true }` once the text is final so the last block commits.
 */
export function renderControlledString(container: HTMLElement) {
  const client = new BrookClient({ config: chatDefaults });
  const handle = mountBrookMarkdown(client, container, OPTIONS);
  return {
    update(fullText: string, done: boolean) {
      client.setContent(fullText, { done });
    },
    destroy() {
      handle.destroy();
      client.destroy();
    },
  };
}
