---
name: brookmd
description: >-
  Render streaming markdown with brookmd: a Rust→WASM parser in a Web Worker that
  handles an LLM token stream incrementally and never re-renders finished blocks.
  Use when installing or setting up brookmd (`npm i brookmd`); rendering streaming
  AI/LLM markdown in React, Vue, Svelte, Solid, a `<brook-markdown>` Web Component
  or vanilla DOM; wiring a chat UI to the Vercel AI SDK, `useChat`, SSE event streams
  or a growing string; SSR, Next.js App Router, RSC or Vite; `components`,
  `decorators`, `blockData` or component tags; math, KaTeX, Mermaid, table export;
  syntax highlighting, Shiki or `registerLanguage`; security with `sanitize`,
  `htmlAllowlist`, `createUrlPolicy`, `urlTransform` or `onLinkClick`; styling,
  Tailwind, dark mode or the streaming caret; performance with `virtualize`,
  `stickToBottom`, `hydrate`, `warm()` or `getMetrics()`; or troubleshooting a blank
  `.brook-md`, a worker/WASM load failure, or blocks that re-render on every patch.
---

# brookmd

Streaming markdown for the browser. A Rust core (CommonMark 0.31 + GFM,
byte-exact), compiled to WASM, runs in a small pool of Web Workers that streams
share, and emits patches over a versioned JSON wire. Parsing is off the main
thread. Only the active tail is re-parsed, so committed blocks never re-reconcile.

Zero runtime dependencies. `react` / `vue` / `svelte` / `solid-js` are optional
peers. You only need the one whose binding you import.

## Quick setup

```bash
npm i brookmd
```

```ts
import "brookmd/styles.css"; // optional theme; skip it to bring your own CSS
```

**Vite 5 to 7:** add one recommended line. In `vite dev`, pre-bundling moves the worker
away from its WASM file. brookmd still renders, from a copy embedded in the package, but
with an extra download and a console warning. This line avoids both. `vite build` and
Vite 8 do not need it:

```ts
// vite.config.ts
export default defineConfig({ optimizeDeps: { exclude: ["brookmd"] } });
```

**Next.js App Router** needs no `transpilePackages` and no loader config. The
component must be `'use client'`, because it uses hooks and spawns a Worker. The
stream should be created in client code: a `Response` is not serializable across
the RSC boundary, and a `ReadableStream` is serializable only from React 19 on.

**No build step:** `brookmd/standalone` is one file that registers `<brook-markdown>`.
It, and everything below marked **since 0.31.0**, needs that release or later.

## Basic usage

**From a growing string**, which most chat UIs (`useChat` included) already hold:

```tsx
import { BrookMarkdown, chatDefaults } from "brookmd/react";

<BrookMarkdown content={text} streaming={isStreaming} config={chatDefaults} />;
```

If the new text extends the old, only the delta is parsed. If it diverges, the document
resets and reparses. The text can also be the children.

**From a stream.** The component pipes it, supersedes it if it changes, and cleans up on
unmount:

```tsx
// AsyncIterable<string> | ReadableStream<Uint8Array> | Response | null
<BrookMarkdown stream={response} config={chatDefaults} />;
```

A `text/event-stream` `Response` from OpenAI, Anthropic, Gemini or the AI SDK is decoded
for you. Check `response.ok` first: any other error body is rendered as the answer. Keep
`stream` in state: a new identity replaces the document.

**When you need the client** (`outline()`, `getMetrics()`), call
`useBrookStream(stream, options)` or `useBrookMarkdownString(text, options)`, then
render `<BrookMarkdown client={client} />`.

> **Pass `streaming={false}` once the content is final.** Omitted or `true`
> leaves the stream open, so the last block never commits: a finished code
> fence never highlights and never shows its Copy button. brookmd does not infer
> "done" from an absent flag. For callers who grow the string without the flag,
> that would re-finalize on every token, an O(n²) reparse.

## Chat UI defaults

The library's defaults are strict CommonMark. `chatDefaults` (**since 0.31.0**) is a frozen
`ParserConfig` for model output: `softBreaks`, `cjkFriendly`, `dirAuto`, `a11y`,
`blockData`, `gfmMath`, and the raw tags `br`, `sub` and `sup` without attributes. Extend it
with a spread at module scope. In a Server Component, import it from `brookmd/server`.

```tsx
const CONFIG = { ...chatDefaults, componentTags: ["think"] };

// 1. HOIST the components map (and decorators / urlTransform / sanitize) to module
//    scope. A fresh identity each render busts the per-block memo, so every
//    committed block re-renders on every patch.
const COMPONENTS: Components = { /* … */ };

// 2. Warm the pool on route entry so WASM init is off the first-token path.
useEffect(() => { getDefaultPool().warm(); }, []);
```

## Key `<BrookMarkdown>` props

| Prop | Type | Default | Meaning |
|---|---|---|---|
| `content` or children | `string \| null` | — | **Since 0.31.0.** The whole text so far. |
| `streaming` | `boolean` | open | **Since 0.31.0.** `false` finalizes `content`. |
| `stream` | `AsyncIterable<string> \| ReadableStream<Uint8Array> \| Response \| null` | — | One of `client`, `stream`, `content` is required; the first given wins. |
| `client` | `BrookClient` | — | A client you own. |
| `config` (alias `streamConfig`) | `ParserConfig` | — | For `content` and `stream`; read once at mount. |
| `fallback` | `ReactNode` | — | **Since 0.31.0.** Shown until the first block, on the server too. |
| `onError` (alias `onStreamError`) | `(err) => void` | `console.error` | Pipe errors; worker fatals carry `err.fatal`. |
| `components` | `Components` | — | Overrides, with **two prop contracts**: see "Common gotchas" 1. |
| `sanitize` | `(html: string) => string` | — | Runs before every injection, including the open tail. |
| `decorators` | `Decorator[]` | — | Inline TEXT-node matcher. Output is **trusted**. |
| `urlTransform` | `UrlTransform` | — | Rewrites every URL; output is re-sanitized. `createUrlPolicy()` (**since 0.31.0**) makes one that limits image and link origins. |
| `onLinkClick` | `(event, { href, text, element }) => void` | — | *Since 0.30.0.* One delegated listener on the root; `preventDefault()` cancels. |
| `virtualize` | `boolean` | `false` | `content-visibility: auto` on closed blocks. |
| `stickToBottom` | `boolean` | `false` | Emits a snap sentinel; you add `scroll-snap-type: y proximity`. |
| `streamingHighlight` | `boolean \| "wavefront" \| "eager"` | `"wavefront"` | Highlight an open fence. |
| `reveal` | `boolean` | `false` | **Since 0.32.0.** Fade new text in as it streams. |
| `className`, `id`, `role`, `aria-live`, `aria-atomic` | | — | Land on the `.brook-md` root. |
| `onBlockError` | `(error, info) => void` | — | Per-block error boundary hook. |
| `onRenderMetrics` | `RenderMetricsHook` | — | Fires only when a block actually renders. |
| `childMemo`, `deferTail` | `boolean` | `false` | `childMemo` reuses children of an open block; `deferTail` routes the block list through `useDeferredValue`. |

## `ParserConfig` — real defaults

| Field | Default | | Field | Default |
|---|---|---|---|---|
| `gfmAutolinks` | **`true`** | | `unsafeHtml` | `false` |
| `gfmAlerts` | **`true`** | | `componentTags` | off |
| `gfmTagfilter` | `false` | | `inlineComponentTags` | off |
| `gfmFootnotes` | `false` | | `htmlAllowlist` | unset = off |
| `gfmMath` | `false` | | `dropHtmlTags` | unset = off |
| `dirAuto` | `false` | | `blockHtml` | `false` |
| `lenientLists` | `false` | | `allowSchemes` | `[]` |
| `softBreaks` | `false` | | `blockData` | `false` |
| `a11y` | `false` | | `retainCommittedHtml` | `false` (worker path) |
| `cjkFriendly` (**since 0.31.0**) | `false` | | `footnoteIdPrefix` (**since 0.31.0**) | none |
| | | | `htmlAttributes` (**since 0.31.0**) | **`true`** |

Config is applied once, when the stream's parser is created, and is immutable for
that stream's lifetime. `reset()` keeps it. Use a new client for different flags.
`streamingHighlight` is a renderer option, not part of `ParserConfig`.

## Framework bindings

```tsx
import { BrookMarkdown } from "brookmd/react";     // <BrookMarkdown stream={s} />
```
```ts
import { mountBrookMarkdown } from "brookmd/dom";  // mountBrookMarkdown(client, el, opts)
import { defineBrookMarkdown } from "brookmd/element"; // <brook-markdown src="…" gfm-math>
import { BrookMarkdown } from "brookmd/vue";       // <BrookMarkdown :client="client" />
import { brookMarkdown } from "brookmd/svelte";    // <div use:brookMarkdown={{ client }} />
import { BrookMarkdown } from "brookmd/solid";     // <BrookMarkdown client={client} />
import { renderToString } from "brookmd/server";   // sync, worker-free, React-free
import { BrookMarkdownStatic } from "brookmd/server/react"; // hookless, RSC-safe

// New, each a separate import:
import { textDeltas, smoothText } from "brookmd/stream";   // LLM event streams, even pacing
import { useSmoothText } from "brookmd/stream/react";
import { katexEnhancer, mermaidEnhancer, tableToolbar, codeToolbar, confirmLinks } from "brookmd/enhance";
import { Enhance } from "brookmd/enhance/react";           // wrap the thread once
import { createInProcessPool } from "brookmd/in-process";  // no Worker allowed
```

On React Native, use the `brookmd-react-native` package instead. It runs the same
Rust core over JSI, with no Web Worker.

## Common gotchas

1. **`components` has two prop contracts.** A capitalized block-kind key gets
   `BlockComponentProps` (with `block`); a lowercase tag key gets the element's
   attributes and `children` only, with **no `block` prop**. A name reachable from
   both must guard: `block ? … : …`. Reading `props.block` unconditionally
   yields `can't access property "kind", block is undefined`.
2. **Inline object identity is the most common performance mistake.** Hoist `components`,
   `decorators`, `urlTransform`, `sanitize`, `onBlockError`: a fresh identity
   re-renders every committed block on every patch. (`onLinkClick` is exempt: it
   is delegated to the root.)
3. **There is no `done()`.** Call `finalize()`. `beginResume` is private.
4. **The root class is `brook-md`** (hyphenated). `className` is appended to it.
5. **`stickToBottom` is CSS-only.** You must add `scroll-snap-type: y proximity`
   to your scroll container.
6. **Blank `.brook-md` with no console output:** the worker never booted, often
   because of a stale hashed URL after a deploy. Watch `client.failed` / `onError`.
   `recovery` (default true) heals the first death invisibly. If the new worker also
   dies before any new text arrives, the failure is fatal.
7. **Uncoloured code:** `brookmd/styles.css` was not imported.
8. **Use `brookmd/enhance` for KaTeX and Mermaid.** It runs once per closed block. If you
   write your own, skip open blocks: a half-typed formula or diagram throws on every patch.
9. **Images leak data.** A model can be made to write an image URL that carries the user's
   text. Pass `urlTransform={createUrlPolicy()}`, and send a CSP `img-src` too.
10. **Next.js:** add `'use client'`, and build the stream client-side.
11. **`getDefaultPool()` is browser-only** and a per-page singleton. Don't rely
    on it in SSR/RSC.
12. **Don't SSR `BrookMarkdownStatic` and hydrate with `BrookMarkdown`.** Pass the
    static one as `fallback` instead.
13. **Footnotes in a thread** need a `footnoteIdPrefix` per message, or every link jumps to
    the first message.
14. **`Block.start` / `end` can fall mid-line.** Don't map blocks to source lines.

## References

- [references/api.md](references/api.md): subpath export map, every
  `<BrookMarkdown>` prop, `BrookClient` methods and options, full `ParserConfig`,
  the `components` two-contract rules, `BlockComponentProps` and the per-kind
  `blockData` shapes, the server API.
- [references/frameworks.md](references/frameworks.md): React (incl.
  `useBrookStream`), Vue, Svelte, Solid, the Web Component's attributes and
  properties, vanilla `mountBrookMarkdown` + `MountHandle`, `brookmd/server`,
  Next.js, Vite, webpack/Rollup/Parcel, plain ESM, React Native, CSP.
- [references/styling.md](references/styling.md): `styles.css`, the `--brook-*`
  variables, dark mode, the `brook-block` / `brook-open` / `brook-speculative` /
  `brook-streaming` class contract, the opt-in caret, code-block chrome, Tailwind
  (and why `prose` users should skip the theme import).
- [references/security.md](references/security.md): the URL policy and
  never-allowed schemes, `allowSchemes`, raw-HTML tiers, the `sanitize` hook,
  trusted surfaces, `createUrlPolicy`, `onLinkClick` interstitials.
- [references/recipes.md](references/recipes.md): Vercel AI SDK `useChat`,
  event streams, pacing, KaTeX, Mermaid, Shiki, `registerLanguage`, table and code toolbars,
  interactive checkboxes, lazy images, accessible chat, persist/hydrate,
  `getMetrics()`.
- [references/troubleshooting.md](references/troubleshooting.md): symptom,
  cause and fix for every failure above.
- [assets/examples/](assets/examples/tsconfig.json): `basic-stream.tsx`,
  `ai-sdk-chat.tsx`, `full-featured.tsx`, `vanilla-dom.ts`, `web-component.html`,
  `server-render.ts`, `nextjs-app-router.tsx`. All typechecked.
