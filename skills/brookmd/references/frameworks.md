# brookmd — framework bindings & bundler setup

One Rust→WASM core, one framework-neutral DOM renderer, thin bindings on top.
Entries labelled **since X.Y.Z** need that release or later.

---

## React — `brookmd/react`

```tsx
import { BrookMarkdown, chatDefaults } from "brookmd/react";

<BrookMarkdown content={text} streaming={busy} config={chatDefaults} />; // a growing string
<BrookMarkdown stream={response} config={chatDefaults} />;               // a stream
```

The component owns the client in both. To get the client, for `outline()` or
`getMetrics()`, use the hooks:

```tsx
import { BrookMarkdown, useBrookMarkdownString, useBrookStream } from "brookmd/react";

const client = useBrookStream(stream);                        // or
const client = useBrookMarkdownString(text, { streaming });
<BrookMarkdown client={client} />;
```

`useBrookStream(stream, { config, onError })` owns a client with
`coalesce: true`. It `reattach()`es on mount, `destroy()`s on unmount, and aborts +
`reset()`s when the stream identity changes. A single-use stream (a `Response`,
a `ReadableStream`, an async generator) can only be consumed once. The hook keeps
the running pipe across React StrictMode's dev-only double mount, so the stream
renders whole. A real unmount tears down one macrotask later.

`useBrookMarkdownString(content, { config, streaming, onError })` drives
`client.setContent(content, { done: streaming === false })`.

Full prop list: [api.md](api.md#2-brookmarkdown-react--props).
Examples: [basic-stream.tsx](../assets/examples/basic-stream.tsx),
[full-featured.tsx](../assets/examples/full-featured.tsx).

---

## Vanilla DOM — `brookmd/dom`

```ts
import { BrookClient } from "brookmd/client";
import { mountBrookMarkdown } from "brookmd/dom";

const client = new BrookClient();
const handle = mountBrookMarkdown(client, container, options);
// handle: { destroy(), refresh(), openBlockId(): number | null }
```

`mountBrookMarkdown` throws if `document` is undefined. Import it anywhere, but
call it only in the browser. The mount never destroys the client: you own the
worker/stream lifecycle.

`MountOptions`:

| Option | Default | Notes |
|---|---|---|
| `components` | — | `DomComponents`: block-kind / component-tag keys only, values `(props) => HTMLElement \| string`. **No lowercase tag-level overrides** (React-only). |
| `sanitize` | — | Applied to every generic block's HTML, including the open tail. |
| `virtualize` | `false` | `content-visibility: auto` on closed blocks. |
| `stickToBottom` | `false` | Emits the snap sentinel; you add `scroll-snap-type`. |
| `highlightCode` | `true` | Suppressed when `components.CodeBlock` is supplied. |
| `streamingHighlight` | `"wavefront"` | `true` \| `"wavefront"` \| `"eager"` \| `false`. |
| `batch` | `true` | One DOM write per `requestAnimationFrame`. |
| `morphOpenBlocks` | `false` | Morph a growing generic block's subtree in place, so only changed parts repaint and focus/selection in the tail survives. |
| `reveal` | `false` | **Since 0.32.0.** Fade new text in as it streams. Same as the React prop; `reveal` is also the attribute on the element. |
| `decorators`, `urlTransform` | — | Parity with the React props. |
| `onLinkClick` | — | **Since 0.30.0.** `(event: MouseEvent, link: LinkClickInfo) => void`. One listener on the root, removed by `handle.destroy()`. |
| `className`, `id`, `role`, `ariaLive`, `ariaAtomic` | — | Set on the root. |
| `onRenderMetrics` | — | Per-block render probe. |

Also exported: `tailOpenBlockId(snapshot): number | null`.

Example: [vanilla-dom.ts](../assets/examples/vanilla-dom.ts).

---

## Web Component `<brook-markdown>` — `brookmd/element`

```ts
import { defineBrookMarkdown } from "brookmd/element";
defineBrookMarkdown(); // or defineBrookMarkdown("my-markdown")
```

The call is idempotent, and a no-op where `customElements` is undefined (so it is
SSR-import-safe). The element renders in light DOM, so your
markdown CSS reaches the content.

**Content priority:** `src` (fetch + stream) > `markdown` attribute > text
content. The `markdown` attribute is one-shot: it re-parses the whole document
on change. Never point it at a string that grows per token.

**Config attributes are tri-state:** absent = library default; `""` / `"true"` /
`"1"` = true; `"false"` / `"0"` = false. To turn off a default-on flag, set it to
`"false"` or `"0"`; there is no other way.

| Attribute group | Attributes |
|---|---|
| Content | `markdown`, `src` |
| Lists | `component-tags`, `allow-schemes` |
| Parser flags | `gfm-autolinks`, `gfm-alerts`, `gfm-tagfilter`, `gfm-footnotes`, `gfm-math`, `dir-auto`, `lenient-lists`, `soft-breaks`, `a11y`, `unsafe-html`, `block-html`, `retain-committed-html`, `cjk-friendly` (**since 0.31.0**) |
| Text | `footnote-id-prefix` (**since 0.31.0**) |
| Renderer flags | `stick-to-bottom`, `virtualize` (both **since 0.30.0**), `highlight-code`, `streaming-highlight` (also `wavefront` / `eager`), `batch`, `morph-open-blocks`, `reveal` (**since 0.32.0**) |

There is no attribute for `inline-component-tags`, `html-allowlist`,
`drop-html-tags` or `block-data`. Set those on a caller-owned client.

**Properties** (objects and functions cannot be attributes): `client`,
`components`, `sanitize`, `decorators`, `urlTransform`, `onRenderMetrics`,
`onLinkClick` (**since 0.30.0**).
**Methods:** `append(chunk)`, `finalize()`, `reset()`, `getClient()`.

A self-owned element (`src` / `markdown` / inline text / `append()`) destroys its
client on disconnect; a caller-supplied `client` is left alone. `src` reads plain markdown,
not an LLM event stream: for that, `el.client.pipeFrom(response)`.

In React TSX, `import type {} from "brookmd/element/jsx"` (**since 0.31.0**) types the element.

Angular uses the same element. Add `CUSTOM_ELEMENTS_SCHEMA` and call
`defineBrookMarkdown()` once at bootstrap.

Example: [web-component.html](../assets/examples/web-component.html).

---

## Vue 3 — `brookmd/vue`

```vue
<script setup lang="ts">
import { BrookClient } from "brookmd/client";
import { BrookMarkdown } from "brookmd/vue";
const client = new BrookClient();
</script>

<template>
  <BrookMarkdown :client="client" :stick-to-bottom="true" />
  <!-- or a growing string: <BrookMarkdown :content="text" :streaming="busy" /> -->
</template>
```

Component props: `client` or `content` (with `streaming`, `config`, `onError`),
plus every mount option except `id`, `role`, `ariaLive` and `ariaAtomic`, which
stay on the wrapper `<div>`. `className` goes to the inner `.brook-md` root.

- `useBrookMarkdown(getOpts)` returns `{ container }`. Bind it as the `ref` of the
  element to fill. `getOpts` must read fields lazily so the watcher sees live
  identities. A change to `client` or any option remounts, except `onLinkClick`
  and `onRenderMetrics`, which may be inline functions.
- `useBrookMarkdownString(getContent, getOptions?)` returns the owned client
  (destroyed on unmount). `setContent` runs only in `onMounted` and a
  non-immediate `watch`, so nothing spawns a worker during SSR.
- `useTailBlockId(client)` returns a ref of the open block's id.

---

## Svelte 4 & 5 — `brookmd/svelte`

```svelte
<script lang="ts">
  import { BrookClient } from "brookmd/client";
  import { brookMarkdown, tailBlockId } from "brookmd/svelte";
  const client = new BrookClient();
  const tail = tailBlockId(client);
</script>

<div use:brookMarkdown={{ client, stickToBottom: true }}></div>
```

For a growing string: `<div use:brookMarkdownString={{ content: text, streaming: busy }}></div>`.

These are plain `.ts` actions with no `.svelte` compile step, so `use:` works
unchanged in 4 and 5. `brookMarkdown` owns only the mount; the caller owns the
client. It takes every mount option. It remounts only when `client` or an option
changes identity; `onLinkClick` and `onRenderMetrics` never cause a remount.

`brookMarkdownString(node, { content, streaming?, config?, ...mountOptions })`
owns its client, which is constructed once from `config` and destroyed on
teardown. The client is reused across remounts, so the `setContent` diff baseline
survives.

`tailBlockId(client)` is a `Readable<number | null>` that changes only when the
tail id changes.

---

## Solid — `brookmd/solid`

```tsx
import { BrookClient } from "brookmd/client";
import { BrookMarkdown } from "brookmd/solid";

<BrookMarkdown client={client} class="chat" stickToBottom />;
```

`BrookMarkdownProps extends MountOptions` plus `client` or `content` (with
`streaming`, `config`, `onError`), `class` and `style`. Every mount option is
forwarded, and a change to one, or to `client`, remounts.
`BrookMarkdown` returns `undefined` when `document` is undefined, so SSR is safe.

Also: `mountSolid`, `setupTailBlockId`, `createTailBlockId`,
`setupBrookMarkdownString`, `createBrookMarkdownString`.

---

## Server / SSR / RSC — `brookmd/server` + `brookmd/server/react`

```ts
import { initBrook, renderToString } from "brookmd/server";
await initBrook();                    // in each server entry; repeats are free
const html = renderToString(markdown); // sync, no worker
```

```tsx
import { initBrook } from "brookmd/server";
import { BrookMarkdownStatic } from "brookmd/server/react";

await initBrook();
<BrookMarkdownStatic content={md} config={{ gfmMath: true }} components={COMPONENTS} />;
```

`brookmd/server` is React-free (the build asserts it imports no React), so it
works with no `react` installed. `BrookMarkdownStatic` is hookless and RSC-safe.

**SSR invariants.**

- The `BrookClient` constructor never touches `Worker`. The pool is acquired lazily
  on the first worker-bound operation.
- Every entrypoint cold-imports on a server with
  `window`/`document`/`navigator`/`Worker` deleted.
- The controlled-string helpers never feed the parser on the server.
- `BrookMarkdown` does not hydrate `BrookMarkdownStatic`'s markup. To show saved
  messages in the server's HTML, pass the static one as
  `<BrookMarkdown fallback={…}>` (**since 0.31.0**).

Example: [server-render.ts](../assets/examples/server-render.ts).

---

## Bundlers

### Vite — one recommended line

In `vite dev`, Vite 5 to 7 pre-bundle dependencies into `.vite/deps/`, where the worker
cannot find its WASM. brookmd then downloads the copy embedded in the package, with a
console warning. Exclude brookmd to avoid that:

```ts
// vite.config.ts
export default defineConfig({
  optimizeDeps: { exclude: ["brookmd"] },
});
```

`vite build` never needed it, and neither does Vite 8. No other bundler does either.

### Next.js App Router

Verified on Next 16 with Turbopack (`next build`, `next start`, `next dev`). Two rules:

1. **`'use client'`.** `<BrookMarkdown>` uses hooks and spawns a Web Worker on
   mount, so it cannot be a Server Component. It is still SSR-safe: on the
   server it renders an empty shell and starts streaming after hydration.
2. **Open the stream in client code.** A `Response` is not serializable, so
   passing one from a Server Component throws *"Only plain objects can be passed
   to Client Components."* React 19 can pass a `ReadableStream` or an
   `AsyncIterable`; older versions cannot. Pass a URL or the messages, and fetch on
   the client. This works in every version.

You need no `transpilePackages` and no asset/loader config: brookmd has shipped
compiled ESM since 0.17.0, and Turbopack emits the `.wasm` itself. The Vite
`optimizeDeps` workaround does not apply.

`brookmd/styles.css` is global CSS. The App Router can import it anywhere; the
Pages Router only allows it from `pages/_app`.

In dev, open the app on `localhost`. Next dev blocks cross-origin dev resources
from other hosts (e.g. `127.0.0.1`) unless you list them in `allowedDevOrigins`.

Example: [nextjs-app-router.tsx](../assets/examples/nextjs-app-router.tsx).

### webpack 5 / Rollup / Parcel

The worker and WASM are referenced with the web-standard
`new URL(asset, import.meta.url)` pattern, so any bundler with asset-module
support resolves them. These three are not machine-verified in the brookmd repo;
Vite and Node ESM/RSC are.

### Plain ESM / CDN, no bundler

`brookmd/standalone` (**since 0.31.0**) is one file with the worker and the WASM inside. Loading it
registers `<brook-markdown>`. Pin the version in production:

```html
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/brookmd/dist/styles.css">
<script type="module" src="https://cdn.jsdelivr.net/npm/brookmd/dist/standalone.js"></script>
<brook-markdown># Hello **world**</brook-markdown>
```

The other entries also work from another origin: their worker file cannot start
there, so they load the embedded copy.

### React Native

Install `brookmd-react-native`, not `brookmd`. It runs the same Rust core natively
over JSI, with no Web Worker (RN ≥ 0.76, new architecture). Under Metro, `brookmd`
maps `dist/asset-urls.js` to `dist/asset-urls.native.js`, and that shim throws with
"use the brookmd-react-native package".

---

## Content Security Policy

Checked in Chromium by `web/delivery.smoke.mjs`:

- Same-origin module worker: `worker-src 'self'`, and
  `script-src 'self' 'wasm-unsafe-eval'` to instantiate the WASM module.
- Embedded worker (another origin, `brookmd/standalone`, or a worker file that
  cannot load): `worker-src blob:`. Only these cases need it.
- No worker allowed: use `createInProcessPool()` from `brookmd/in-process`.
- `'unsafe-eval'` is never required.
