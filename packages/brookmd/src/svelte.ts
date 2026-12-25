import type { ActionReturn } from "svelte/action";
import { readable, type Readable } from "svelte/store";
import type { BrookClient } from "./client";
import { tailOpenBlockId, type MountOptions } from "./dom";
import { createMounter, createOwnedClient, type StringOptions } from "./mount-binding";

/**
 * Svelte action that mounts a streaming {@link BrookClient} into the host node.
 * Plain `.ts` — no `.svelte` compile step — so `use:` works unchanged in
 * Svelte 4 and 5. The action owns only lifecycle: it mounts on creation and
 * tears the mount down on destroy. The caller keeps ownership of the client
 * (the worker/stream); the action never calls `client.destroy()`.
 *
 * ```svelte
 * <div use:brookMarkdown={{ client, stickToBottom: true }} />
 * ```
 *
 * Every {@link MountOptions} field is accepted. One that changes identity remounts,
 * except `onLinkClick` and `onRenderMetrics`, which may be written inline.
 */
export interface BrookMarkdownParams extends MountOptions {
  client: BrookClient;
}

export function brookMarkdown(
  node: HTMLElement,
  params: BrookMarkdownParams,
): ActionReturn<BrookMarkdownParams> {
  const mounter = createMounter(node);
  mounter.update(params.client, params);

  return {
    // Svelte fires update on every params change, even for a fresh object literal
    // with identical field values; the mounter remounts only for a real change.
    update: (next) => mounter.update(next.client, next),
    // Only the mount is torn down. The caller owns the client.
    destroy: () => mounter.destroy(),
  };
}

/**
 * A fine-grained Svelte `Readable` store of the streaming **tail** block id — the
 * one block that may still re-render — driven by the client's own subscribe loop.
 * The store sets a new value only when the tail id changes, so a `$tail`
 * subscription or `derived(tail, …)` re-evaluates *only* for the tail, never for
 * the committed body. Subscribing renders nothing: {@link brookMarkdown} draws the
 * document; this mirrors `MountHandle.openBlockId` through Svelte's primitive for
 * any extra tail-scoped work. The client subscription is owned by the store and
 * torn down when the last subscriber leaves (Svelte's `readable` stop fn).
 *
 * ```svelte
 * const tail = tailBlockId(client); // $tail is the open block id, or null
 * ```
 */
export function tailBlockId(client: BrookClient): Readable<number | null> {
  return readable<number | null>(tailOpenBlockId(client.getSnapshot()), (set) => {
    // `set` is identity-checked by Svelte's store, so pure tail-html growth that
    // keeps the same open id never re-fires subscribers. The returned stop fn
    // unsubscribes from the client when no one is listening.
    const unsubscribe = client.subscribe(() => set(tailOpenBlockId(client.getSnapshot())));
    return unsubscribe;
  });
}

/**
 * Controlled-string sibling of {@link brookMarkdown}: instead of taking a
 * caller-owned client, this action OWNS a single {@link BrookClient} (constructed
 * from `config`) and drives it from a CONTROLLED full string — the bridge for
 * Svelte UIs that hold a streaming message as one growing `content` prop rather
 * than feeding the client by hand. Each update passes the whole document-so-far
 * and {@link BrookClient.setContent} diffs it: a prefix-extension appends only the
 * delta; any divergence resets and reparses.
 *
 * ```svelte
 * <div use:brookMarkdownString={{ content, streaming: !done }} />
 * ```
 *
 * Pass `streaming: false` once the content is final to finalize the stream and
 * commit its last block (only then does a finished code fence highlight + show
 * its copy button). When `streaming` is omitted or `true` the stream is left
 * OPEN — right for a still-growing string, but a *complete static* string keeps
 * its last block in the streaming state until you pass `{ streaming: false }`.
 * (Inferring "done" from an absent flag is deliberately avoided — it would
 * re-finalize on every token and trip an O(n²) reparse.)
 *
 * SSR-safe by construction: a Svelte action runs ONLY in the browser, and the
 * `BrookClient` constructor is worker-free — the first worker is spawned lazily by
 * `setContent`, which only runs here (never during a server render).
 *
 * Lifecycle differs from {@link brookMarkdown}: this action constructs the client
 * once (a later `config` change is ignored, like a created-once instance) and
 * `destroy()`s it on teardown — it OWNS the client. A changed mount option
 * remounts as in `brookMarkdown`, but reuses the SAME client so its `setContent`
 * diff baseline survives.
 */
export interface BrookMarkdownStringParams extends MountOptions, StringOptions {
  /** The full document-so-far. Diffed against the prior value on every update. */
  content: string;
}

export function brookMarkdownString(
  node: HTMLElement,
  params: BrookMarkdownStringParams,
): ActionReturn<BrookMarkdownStringParams> {
  let latest = params;
  const client = createOwnedClient(params.config, () => latest.onError);
  const mounter = createMounter(node);

  function apply(next: BrookMarkdownStringParams): void {
    latest = next;
    mounter.update(client, next);
    // Every time, whatever changed: setContent does nothing for an unchanged
    // string. The first call spawns the lazy Worker — browser-only, never SSR.
    client.setContent(next.content, { done: next.streaming === false });
  }
  apply(params);

  return {
    update: apply,
    destroy() {
      // This action OWNS the client (unlike brookMarkdown) — tear down the mount
      // AND destroy the client so its pool slot is freed.
      mounter.destroy();
      client.destroy();
    },
  };
}
