# brookmd — troubleshooting

Each heading is a symptom, followed by its cause and fix.

---

## The container is empty: `<div class="brook-md">` with nothing in it and no console output

**Cause.** The parser could not start. Since 0.31.0, a worker file that is missing or on
another origin is replaced by a copy embedded in the package, and only a failure of both
leaves the page blank: usually a Content-Security-Policy (see below), or a tab from before a
deploy whose files are all gone. On 0.30.2 and older, any 404 of the worker does it.

**Fix.**
- Use 0.24.0 or later. The client then listens for `error` / `messageerror` on the worker
  and gives each worker a **boot deadline (default 20 000 ms)**.
- Render a fallback when the client reports a failure:

```ts
const client = new BrookClient({
  onError: (err) => { if (err.fatal) showReloadPrompt(); },
});
// …or poll the getter:
if (client.failed) showReloadPrompt();
```

- `recovery` defaults to **true**: the first fatal worker death is repaired invisibly, by
  feeding the buffered document to a new worker. `failed` stays `null` and `onError` does
  **not** fire.
  If the new worker also dies before any new text arrives, the failure is terminal: `failed`
  is set and `onError` fires. Once the document has grown past the point of the last recovery,
  or `setContent` has changed it, a later death is repaired again. Long-lived tabs should
  prompt a reload on a terminal failure.
- Tune or disable the boot deadline with `new BrookPool(factory, cap, { bootTimeoutMs })`
  (`0` disables it) and pass the pool as `new BrookClient({ pool })`.
- `recovery: false` saves the memory of the buffer on very large documents. In return,
  `getPersistable()` throws unless you pass the source explicitly, and a worker death
  restarts the document with a dev warning instead of recovering it.

---

## Vite dev: WASM 404, "magic word", or a warning about the embedded copy

**Cause.** Vite 5 to 7 pre-bundle dependencies into `.vite/deps/` in development, and the
worker cannot find its WASM from there. brookmd then runs the worker embedded in the
package, so markdown still renders, after a failed request and an extra download.

**Fix.**

```ts
// vite.config.ts
export default defineConfig({
  optimizeDeps: { exclude: ["brookmd"] },
});
```

`vite build` and Vite 8 do not need it, nor does any other bundler. On 0.30.2 and older
there is no embedded copy, so there the line is required.

---

## Next.js: "Only plain objects can be passed to Client Components", or a hooks error

**Cause (a).** The component is a Server Component. `<BrookMarkdown>` uses hooks
and spawns a Web Worker on mount.
**Fix.** Put `'use client'` at the top of the file.

**Cause (b).** A `Response` was passed as a prop from a Server Component. React cannot
serialize it. React 19 can pass a `ReadableStream` or an `AsyncIterable`; older versions cannot.
**Fix.** Pass a URL or the messages from the server and open the stream in client code. This
works in every version. On React 19 you can also pass `response.body`, or
`textDeltas(response)` for an LLM event stream, because the body alone has lost its
`Content-Type`.

You do **not** need `transpilePackages` (not since 0.17.0) or any
asset/loader config, and the Vite `optimizeDeps` workaround does not apply.

---

## React hydration mismatch on the root

**Cause.** The root's `className` / `role` / `aria-live` / `aria-atomic` / `id`
differ between the server markup and the client render.

**Fix.** Pass identical root a11y props on both sides. Do not server-render
`<BrookMarkdownStatic>` and hydrate it with `<BrookMarkdown>`: the client renderer's markup
(Copy button, math and Mermaid slots) does not match the static renderer's. Pass the static
one as `fallback` to `<BrookMarkdown>` instead.

---

## Everything re-renders on every patch

**Cause.** `components`, `decorators`, `urlTransform`, `sanitize` or `onBlockError` is
written inline, so it is a new object, array or function on every render. That defeats the
per-block memo: every committed block re-renders on every patch, which is quadratic over a
stream.

**Fix.** Define them at module scope, or `useMemo`/`useCallback` with a stable
dependency list. In development brookmd emits a one-shot warning when
`decorators` or `urlTransform` change identity. `onLinkClick` can be inline: it is
delegated to the root, so a new closure re-renders nothing.

To confirm, use `onRenderMetrics`: with this problem, the `renderCount` of a committed block
keeps climbing.

---

## `can't access property "kind", block is undefined` and the page blanks

**Cause.** The `components` **two-contract collision**: a component read `props.block`
without checking it, and its name can appear in two positions. As a block it receives
`BlockComponentProps` (with `block`). As an element it receives attributes + `children`
only (**no `block`**).

**Fix.** Check `block` first:

```tsx
const Thinking = ({ block, children }: any) =>
  block ? <Panel data={block.kind.data}>{children}</Panel> : <span>{children}</span>;
```

Type block-kind keys to `BlockComponentProps` (the `Components` mapped type does
this for you, so the mismatch becomes a compile error), and never read
`props.block` in an override for an element. The per-block error boundary limits the crash
to one block; pass `onBlockError` to see it.

---

## Code renders uncoloured

**Cause.** `brookmd/styles.css` was not imported. The highlighter emits
`<span class="t-…">` and ships no colours of its own.

**Fix.** `import "brookmd/styles.css";`, or define the `--brook-t-*` variables /
`.t-*` rules yourself if you bring your own theme.

A big fence can also render unhighlighted for a moment after it closes, because the
highlighting is split across tasks. The final markup is byte-identical to a direct
`highlight()` call.

---

## A finished code fence never highlights and shows no Copy button

**Cause.** The stream was never finalized. With `useBrookMarkdownString` /
`brookMarkdownString` / `useBrookMarkdown`-string helpers, omitting `streaming`
(or leaving it `true`) keeps the stream open forever.

**Fix.** Pass `streaming: false` when the content is final, or call
`client.finalize()` / `client.setContent(text, { done: true })` directly.

---

## Math is not typeset while streaming

**Cause.** This is by design. An open block holds partial LaTeX, and KaTeX throws on it
on almost every patch.

**Fix.** Use `katexEnhancer` and `mermaidEnhancer` from `brookmd/enhance`, which wait for the
block to close. In your own component, gate on `!props.open`. A formula that stays raw
after that was refused for a reason: pass `onError` to see it. See [recipes.md](recipes.md#katex).

---

## A stream ends in a `StreamError`, or shows `data: {…}` as text

**Cause.** An LLM event stream reached brookmd without its type, or in a format it does not
know. It decodes a `Response` whose `Content-Type` is `text/event-stream`; a bare
`ReadableStream` is read as plain text.

**Fix.** Pass the whole `Response`. For another format, or a body without the header, use
`textDeltas(source, { format })` from `brookmd/stream`, where `format` can be a function that
returns the text of one event.

---

## Prices show as math, or math shows as text

**Cause.** `gfmMath` is on (`chatDefaults` turns it on). Prices such as `$5 and $6` are
recognised, better since 0.31.0, but telling a price from a formula is a guess.

**Fix.** Escape a literal dollar as `\$`, or use `\(…\)` for math. Turn it off with
`{ ...chatDefaults, gfmMath: false }`.

---

## Footnote links jump to the wrong message

**Cause.** Every message numbers its footnotes from 1, so the ids collide.

**Fix.** Set `footnoteIdPrefix` in the config to something unique per message.

---

## `componentTags` / `blockData` / `gfmMath` silently stop working mid-session

**Cause.** The stream's config was latched and not resent when the parser was
rebound to a new worker. Fixed in 0.24.0 / 0.25.0.

**Fix.** Upgrade. Remember that `ParserConfig` is applied once and is
**immutable** for a stream's lifetime. `reset()` keeps it, so use a new client for
different flags.

---

## Duplicate React keys, or the document shrinks after an error

**Cause.** After a worker restart, blocks from the old and the new parser were merged under
the same ids. Fixed in 0.25.0: a restart now starts the document clean and warns.

**Fix.** Upgrade to 0.25.0 or later. In development you will see "the parser was rebuilt on a new
worker … document restarted".

---

## A missed final render, or a frame-late "done"

**Cause.** Updates are grouped into one per animation frame (`coalesce: true` on the React
hooks' internal client, `batch: true` on the DOM mount).

**Fix.** None needed: the finalize patch always flushes **synchronously**, and
`reset()` cancels the pending frame. If you own the client and need every patch
synchronously, construct it with `coalesce: false` (the constructor default).

---

## First-token latency spike

**Cause.** The first stream has to wait for the WASM to initialize.

**Fix.** Warm the pool when the user enters the route:

```tsx
useEffect(() => { getDefaultPool().warm(); }, []);
```

---

## Content Security Policy

Checked in Chromium by `web/delivery.smoke.mjs`:

- In a bundled app the worker is a **same-origin ES module worker**, so you need
  `worker-src 'self'` and `script-src 'self' 'wasm-unsafe-eval'` (the second one to
  instantiate the WASM).
- **`worker-src blob:` is needed only for the embedded worker**: when brookmd is
  loaded from another origin, from `brookmd/standalone`, or the worker file cannot
  load. `'unsafe-eval'` is never needed.
- Where no worker is allowed at all, pass `createInProcessPool()` from
  `brookmd/in-process` to the client. It still needs `'wasm-unsafe-eval'`.

---

## React Native: "use the brookmd-react-native package"

**Cause.** Metro resolved `brookmd`'s `react-native` field, which maps the asset
resolver to a shim that throws, because the Web Worker path cannot work on Hermes.

**Fix.** Install **`brookmd-react-native`**, which runs the same Rust core
natively over JSI (RN ≥ 0.76, new architecture).

---

## Memory grows on very long streams

- `retainCommittedHtml` is **off** on the worker path by default, which is what
  you want: the client receives each committed block once and stores it itself.
  Turn it on only if you need the parser to still hold the whole document.
  The server renderers pin it on regardless.
- `virtualize` applies `content-visibility: auto` to **closed** blocks (hundreds
  of blocks and up). It never defers the tail. Be careful with `flex`/`grid` parents.
- `stickToBottom` is CSS-only: it renders a snap target, and you must add
  `scroll-snap-type: y proximity` to your scroll container. Safari re-snap is
  best-effort.
- To confirm, read `getMetrics().retainedBytes` / `wasmMemoryBytes`. Worker-level numbers
  are shared by every stream on that worker.
