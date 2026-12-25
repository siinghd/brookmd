# brookmd — recipes

Copy-pasteable solutions to the things people actually build. Every map,
function and array below belongs at **module scope**: a fresh identity each
render busts the per-block memo and re-renders the whole document per patch.

Typechecked files: [../assets/examples/](../assets/examples/tsconfig.json). Whole apps:
[examples/](https://github.com/siinghd/brookmd/tree/main/examples) in the repository.

**Since 0.31.0** marks what needs that release or later.

---

## Vercel AI SDK `useChat`

`useChat` gives you a growing **string** per message (joined from
`message.parts`), not a stream. Pass it as `content`.

```tsx
import { memo, useEffect } from "react";
import { useChat } from "@ai-sdk/react";
import { BrookMarkdown, chatDefaults, createUrlPolicy } from "brookmd/react";
import { getDefaultPool } from "brookmd/client";

const urlTransform = createUrlPolicy(); // images from your own origin only

const Message = memo(function Message({ text, streaming }: { text: string; streaming: boolean }) {
  return (
    <BrookMarkdown
      content={text}
      streaming={streaming}
      config={chatDefaults}
      urlTransform={urlTransform}
      className="brook-caret"
    />
  );
});

export function Chat() {
  const { messages, status } = useChat();
  useEffect(() => { getDefaultPool().warm(); }, []);
  const lastId = messages.at(-1)?.id ?? null;

  return messages.map((m) => (
    <Message
      key={m.id}
      text={m.parts.filter((p) => p.type === "text").map((p) => p.text).join("")}
      streaming={status === "streaming" && m.id === lastId}
    />
  ));
}
```

Three things that are easy to get wrong:

1. **`streaming: false` on finish.** Omitted or `true` leaves the stream OPEN,
   so the last block never commits: a finished fence never highlights and never
   shows its Copy button. brookmd refuses to infer "done" from an absent flag
   because that would re-finalize on every token — an O(n²) reparse trap.
2. **Only the last message can be streaming.** Gate on the message id, or every
   older bubble stays open forever.
3. **`getDefaultPool().warm()`** in the chat shell moves WASM init off the
   first-token critical path.

Full file: [ai-sdk-chat.tsx](../assets/examples/ai-sdk-chat.tsx).

---

## An LLM event stream without an SDK

**Since 0.31.0.** Pass the `Response` and brookmd decodes it, if its type is `text/event-stream`:

```tsx
const [answer, setAnswer] = useState<Response | null>(null);
const ask = async () => {
  const response = await fetch("/api/chat", { method: "POST" });
  if (response.ok) setAnswer(response);
  else setError(`HTTP ${response.status}`);
};

<BrookMarkdown stream={answer} config={chatDefaults} onError={(e) => setError(e.message)} />;
```

**Keep the `ok` check.** Only an event stream with a failed status reaches `onError`. A JSON
or HTML error body is rendered as the answer.

To keep the text, or for a format of your own, read it with `textDeltas`:

```ts
import { textDeltas } from "brookmd/stream";

let text = "";
for await (const delta of textDeltas(response, { signal })) setText((text += delta));

// Your own events: return the text of one event, or null to skip it. Throw to report an error.
textDeltas(response, { format: ({ json }) => (json as { chunk?: string })?.chunk });
```

---

## Show text at an even pace

**Since 0.31.0.** Tokens arrive in bursts. In React:

```tsx
import { useSmoothText } from "brookmd/stream/react";

<BrookMarkdown {...useSmoothText(text, { streaming })} config={chatDefaults} />;
```

Elsewhere, `smoothText((text, done) => client.setContent(text, { done }))` and call its
`update(fullText, { done })` on every change. Pacing is off in hidden tabs and under
`prefers-reduced-motion`.

---

## Saved messages in the server's HTML

**Since 0.31.0.** `fallback` shows until the first block arrives, on the server too:

```tsx
<BrookMarkdown
  content={text}
  streaming={false}
  config={chatDefaults}
  fallback={<BrookMarkdownStatic content={text} config={chatDefaults} />}
/>
```

Give both the same `config`, or the text changes when the live one takes over. Without
`streaming={false}` a saved message stays open.

In Next.js render `<BrookMarkdownStatic>` in the Server Component, after
`await initBrook()`, and pass it down as a prop.

---

## KaTeX

With `gfmMath: true` (on in `chatDefaults`) brookmd marks math up and leaves the drawing to
KaTeX. `brookmd/enhance` (**since 0.31.0**) typesets each formula once its block has closed, on
whatever renderer produced it:

```tsx
import katex from "katex";
import "katex/dist/katex.min.css";
import { katexEnhancer } from "brookmd/enhance";
import { Enhance } from "brookmd/enhance/react";

const ENHANCERS = [katexEnhancer(katex, { onError: (error, tex) => console.warn(tex, error) })];

<Enhance with={ENHANCERS}>{messages.map(renderMessage)}</Enhance>; // once, around the thread
```

Without React: `const stop = enhance(element, ENHANCERS)`.

Copying a formula gives its LaTeX. The limits are strict because a model writes the
source: a formula that could freeze the page, or that defines a macro with parameters,
stays raw and goes to `onError`. Put shared macros in `options.macros`. Math in a long list
appears when the list closes.

For **display math only** you can use a component instead. `props.text` is the LaTeX:

```tsx
const MathBlock = memo((props: BlockComponentProps) => {
  const html = useMemo(
    () => (props.open ? null : katex.renderToString(props.text ?? "", {
      displayMode: true, throwOnError: false,
    })),
    [props.text, props.open],
  );
  return html
    ? <div className="math math-display" dangerouslySetInnerHTML={{ __html: html }} />
    : <pre>{props.text}</pre>;
});
```

---

## Mermaid

**Since 0.31.0.** Same wrapper. Mermaid 10 or later is loaded when the first diagram closes:

```tsx
import { mermaidEnhancer } from "brookmd/enhance";

const ENHANCERS = [mermaidEnhancer(() => import("mermaid"))];
```

It runs with `securityLevel: "strict"`. Links and images inside a diagram do not go through
`urlTransform`, so a URL policy does not cover them. A diagram that does not parse stays as
source.

A `components.Mermaid` override gets no `props.text`; the source is only in `props.html`.

---

## Shiki (or any async highlighter)

`components.CodeBlock` bypasses the built-in highlighter entirely (so does
`components.pre` or `components.code`). An async highlighter cannot run per
patch, so render plain while `open` and highlight once on close:

```tsx
const CodeBlock = memo((props: BlockComponentProps) => {
  const { text = "", language = "text", open } = props;
  const [html, setHtml] = useState<string | null>(null);

  useEffect(() => {
    if (open) { setHtml(null); return; }               // plain until the fence closes
    let live = true;
    codeToHtml(text, { lang: language, theme: "github-dark" })
      .then((out) => { if (live) setHtml(out); }, () => {});
    return () => { live = false; };
  }, [text, language, open]);

  return html
    ? <div dangerouslySetInnerHTML={{ __html: html }} />
    : <pre><code>{text}</code></pre>;
});
```

`props.meta` carries everything after the language word in the info string
(e.g. `title="src/main.ts"`), and it appears only once it can no longer change —
so a filename header never flickers through a half-typed value.

Trade-off: replacing the slot forfeits brookmd's incremental streaming
highlighter. If all you need is a missing language, `registerLanguage` keeps it.

---

## Register a language with the built-in highlighter

**Since 0.30.0.** Adds a language *inside* the incremental streaming
highlighter, so it keeps colouring the open fence as it grows.

```ts
import { registerLanguage } from "brookmd/highlight";

registerLanguage(["hcl", "tf"], {
  // Ordered [token class, sticky regex] pairs. At each cursor position the
  // FIRST match wins, so put longer forms first. Every regex MUST carry the
  // `y` flag — it is matched against the whole source with `lastIndex` at the
  // cursor, so `^`/`$` (with `m`), lookaheads and `\b` all still work.
  pats: [
    ["com", /#.+/y],
    ["str", /"(?:\\.|[^"\\\n])*"/y],
    ["num", /\b\d+(?:\.\d+)?/y],
    ["ident", /\w+/y],   // required for `kw` to have anything to promote
    ["pun", /[=[\]{}(),.]/y],
    ["ws", /\s+/y],
  ],
  kw: ["resource", "variable", "module", "output", "true", "false"],
});
```

`names` is one name or an array of aliases, lower-cased. Token classes are the
`t-*` set the bundled theme already colours — `kw`, `str`, `rx`, `num`, `lt`,
`com`, `fn`, `ty`, `mac`, `dec`, `attr`, `sel`, `tag`, `var`, `pun`, `txt` —
plus `ws` (whitespace, emitted raw with no span) and `ident`, the pseudo-class
whose matches are promoted to `kw` when they appear in the `kw` set. `kw`
without an `ident` pattern does nothing. A pattern must never match the empty
string (registration throws).

It throws a `TypeError` (naming the offending pattern index) for a non-sticky
regex or an unknown token class. Registering an existing name **replaces** its
table — including a built-in one, which is how you retune `yaml` or `json`
rather than living with the shipped taste.

Caveat: while the block is still streaming, a registered language is
re-tokenized from the top on each patch instead of growing a frozen prefix (the
frozen-prefix rule needs to know which forms can run past a newline, and a
caller-supplied table does not say). The size cap bounds that work, and nothing
about the settled markup differs.

Built in as of 0.30.0: js/javascript/jsx, ts/tsx/typescript, rust/rs,
py/python, go, bash/sh/shell, json, sql, html/xml, css, java, c, cpp/c++,
cs/csharp, swift, kt/kotlin, php, rb/ruby, yaml/yml, toml, diff, dockerfile.
`supportedLangs()` returns the live list, registrations included. An unknown
language, or code longer than 50 000 characters, renders as plain escaped text.

---

## Copy and download buttons on tables

**Since 0.31.0.** `tableToolbar()` adds them to every top-level table, as CSV and Markdown:

```tsx
import { tableToolbar } from "brookmd/enhance";

const ENHANCERS = [tableToolbar({ formats: ["csv", "tsv", "markdown"], fileName: "answer" })];
```

Cells that a spreadsheet would run as a formula get a leading `'`. For buttons of your own,
`toCsv(tableToRows(tableElement))` gives the same text.

---

## Copy, download, wrap and line numbers on code

**Since 0.32.0.** `codeToolbar()` puts Copy and Download on every closed code block. Its Copy
takes the place of the built-in one. The other features are opt-in:

```tsx
import { codeToolbar } from "brookmd/enhance";

const ENHANCERS = [codeToolbar({ wrap: true, maxHeight: 400, lineNumbers: true, fileName: "answer" })];
```

`lineNumbers` needs `brookmd/styles.css`. The numbers are never copied or selected.

---

## A table component from `blockData`

With `blockData: true` a `Table` block's `props.table` is
`{ headers, rows, aligns }` where every cell is `{ text, html }` — `text` is
inline-stripped plaintext for sort/filter/CSV/chart, `html` is the display
markup. No HTML re-parse, no AST walk.

```tsx
import { toCsv } from "brookmd/enhance";

const Table = memo((props: BlockComponentProps) => {
  const table = props.table;
  const [filter, setFilter] = useState("");

  // Guard: blockData may be off, or an open table may arrive before its data is
  // populated. Fall back to the block HTML instead of crashing.
  if (!table) return <div dangerouslySetInnerHTML={{ __html: sanitize(props.html) }} />;

  // Keep only UI state in React and DERIVE the rows, so the table keeps
  // reflecting rows that stream in (the override runs on open blocks too).
  const rows = filter
    ? table.rows.filter((r) => r.some((c) => c.text.toLowerCase().includes(filter.toLowerCase())))
    : table.rows;

  return (
    <div>
      <input value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter rows" />
      <button onClick={() => navigator.clipboard.writeText(
        toCsv([table.headers, ...table.rows].map((row) => row.map((c) => c.text))),
      )}>Copy CSV</button>
      {props.open && <span className="live-dot" title="streaming" />}
      <table>{/* render headers/rows from table.headers / rows, aligns[i] for text-align */}</table>
    </div>
  );
});
```

The block is keyed by its stable parser id, so this component's state survives
every streaming patch.

---

## Interactive task checkboxes

GFM task-list checkboxes are emitted `disabled` (byte-exact GFM). Override the
`input` **tag** to make them live. That is the element contract — attributes and
`children`, **no `block` prop** — so map back to the source via the block you
render it in, using `block.start` / `block.end`. React gets the tick as
`defaultChecked`, not `checked`.

```tsx
const COMPONENTS: Components = {
  input: (p: any) =>
    p.type === "checkbox"
      ? <input type="checkbox" checked={!!p.defaultChecked} onChange={onToggle} />
      : <input {...p} />,
};
```

The props include `disabled`: an override that spreads them needs `disabled={false}`
after the spread.

With `a11y: true` the core wraps the checkbox and its text in a `<label>`, which
is what you want for screen readers.

---

## Limit where images load from

**Since 0.31.0.** See [security.md](security.md#1-url-policy) for what it does not cover:

```tsx
const urlTransform = createUrlPolicy({ images: ["https://cdn.example.com"] });
```

---

## Lazy images and image proxying

```tsx
const COMPONENTS: Components = {
  img: (p: any) => <img {...p} loading="lazy" decoding="async" />,
};

// Proxy remote images. Output is re-sanitized, so it can't smuggle a scheme.
const URL_TRANSFORM: UrlTransform = (url, ctx) =>
  ctx.attr === "src" && /^https?:/i.test(url)
    ? `/img-proxy?u=${encodeURIComponent(url)}`
    : url;
```

`urlTransform` works standalone — it does not need a `components` map. The core
emits `<img src alt [title]>` and nothing else, so `loading`/`decoding`/sizing
are yours to add.

---

## Accessible chat

```tsx
<BrookMarkdown
  client={client}
  role="log"            // a running record of messages
  aria-live="polite"    // coalesced announcements, not per-token
  aria-atomic={false}
/>
```

`role`, `aria-live`, `aria-atomic`, `id` and `className` all land on the
`.brook-md` root, on React and on the DOM mount (and therefore on the web
component and the Vue/Svelte/Solid bindings). `a11y: true` in the client's
config (on in `chatDefaults`) adds `<label>`-wrapped task checkboxes and `scope="col"` on
table headers. If you SSR and hydrate, the
root's a11y attributes must match on both sides or React reports a hydration
mismatch.

Focus management (restoring focus after a stream replaces content, "skip to end
of message") belongs to your app shell — brookmd does not move focus.

---

## Persist and reopen a thread instantly

Re-feeding a long thread through the parser on reopen is O(source) and blocks
the first paint. Persist the rendered snapshot instead: restoring it is pure
JSON — **no worker, no WASM, no parse**.

```ts
import { BrookClient, sourceFingerprint } from "brookmd/client";

// On close / navigate away:
const snap = client.getPersistable(sourceText);   // { hydrateVersion, blocks, sourceLength, sourceHash, done }
localStorage.setItem(`thread:${id}`, JSON.stringify(snap));

// On reopen — must be an untouched client:
const client = new BrookClient();
const snap = JSON.parse(localStorage.getItem(`thread:${id}`)!);
if (snap.sourceHash === sourceFingerprint(sourceText)) {
  client.hydrate(snap, { source: sourceText });   // { source } only needed to resume
}
```

- A `done: true` snapshot is terminal: appending to it throws.
- A `done: false` snapshot needs `{ source }` to resume; the first
  `append`/`finalize` transparently restarts the parser from it.
- `getPersistable()` throws if you constructed the client with
  `recovery: false` and fed it manual `append`s — pass the source explicitly.
- `sourceHash` is a staleness check (FNV-1a), deliberately not a security
  primitive.

---

## Measure parse time

```ts
const m = client.getMetrics();
// { bytes, patches, meanParseMicros, totalParseMs, throughputKBs,
//   committedBlocks, activeBlocks, lastPatchAgoMs, retainedBytes,
//   wasmMemoryBytes, renderCount, rebuildCount }

console.log(`${m.bytes} B in ${m.totalParseMs.toFixed(1)} ms `
          + `(${m.meanParseMicros.toFixed(0)} µs/patch, ${m.throughputKBs.toFixed(0)} kB/s)`);
```

Per-block render churn:

```tsx
<BrookMarkdown
  client={client}
  onRenderMetrics={(blockId, m) => {
    // Fires only on an ACTUAL render — a memo-skipped committed block never does.
    if (m.renderCount > 50) console.warn("hot block", blockId, m.kind, m.renderCount);
  }}
/>
```

A committed block that keeps re-rendering means an unstable prop identity
(`components` / `decorators` / `urlTransform` / `sanitize` / `onBlockError`).

Note that `wasmMemoryBytes` and worker-level counters are shared across the
streams multiplexed onto one worker, so don't sum them across clients.

---

## Table of contents

```ts
const entries = client.outline();  // [{ level, text, id }, …] — id is the block id
```

`text` is plaintext with tags stripped and entities decoded; `id` is the stable
block id, usable as a scroll target and a React key. With `blockData: true` a
`Heading` block also carries `{ level, text, id }` where `id` is a GitHub-style
anchor slug — note `kind.data` for headings is a **union**: an object with
`blockData` on, a bare `number` (the level) with it off.

`client.toPlaintext()` gives the whole document as plain text.
