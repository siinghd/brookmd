# brookmd — API reference

Everything here is verified against the package source. Entries labelled
**since X.Y.Z** need that release or later.

---

## 1. Subpath exports

`brookmd` ships compiled ESM (`dist/*.js` + `.d.ts`) plus the WASM binary. There
is no default export; import from the narrowest subpath you need.

| Subpath | Exports | SSR-safe? |
|---|---|---|
| `brookmd` | `BrookClient`, `BrookPool`, `getDefaultPool`, `sourceFingerprint`, `BrookMarkdown`, `useBrookStream`, `useBrookMarkdownString`, `chatDefaults`, `createUrlPolicy` (both **since 0.31.0**), `highlight`, `registerLanguage`, `supportedLangs`, `htmlToReact`, `parseTrustedHtml`, `safeUrl`, `wrapLink` + all public types | yes |
| `brookmd/client` | `BrookClient`, `BrookPool`, `getDefaultPool`, `sourceFingerprint`, `chatDefaults`, `createUrlPolicy`, `applyPatch`, `emptyBlockStore`; types `BlockStore`, `OutlineEntry`, `PersistableSnapshot` | yes: the constructor never touches `Worker` |
| `brookmd/react` | `BrookMarkdown`, `useBrookStream`, `useBrookMarkdownString`, `chatDefaults`, `createUrlPolicy`, `blockKindProps`, `blocksEqual`; types `BlockErrorInfo`, `UrlPolicyOptions` | yes |
| `brookmd/server` | `isBrookReady`, `initBrookSync`, `initBrook`, `parseToBlocks`, `renderToString`, `chatDefaults`, `createUrlPolicy` | server-only by design; React-free |
| `brookmd/server/react` | `BrookMarkdownStatic` (hookless, RSC-safe) | server / RSC |
| `brookmd/stream` (**since 0.31.0**) | `textDeltas`, `smoothStream`, `smoothText`; types `StreamFormat`, `StreamEvent`, `StreamError`, `TextDeltasOptions`, `SmoothOptions`, `SmoothText` | yes |
| `brookmd/stream/react` (**since 0.31.0**) | `useSmoothText` | yes |
| `brookmd/enhance` (**since 0.31.0**) | `enhance`, `katexEnhancer`, `mermaidEnhancer`, `tableToolbar`, `codeToolbar` and `confirmLinks` (both **since 0.32.0**), `tableToRows`, `toCsv`, `toTsv`, `toMarkdownTable`; types `Enhancer`, `EnhanceContext`, … | import-safe; `enhance` needs a DOM |
| `brookmd/enhance/react` (**since 0.31.0**) | `Enhance` | yes |
| `brookmd/standalone` (**since 0.31.0**) | one bundled file: registers `<brook-markdown>`; exports `BrookClient`, `BrookPool`, `getDefaultPool`, `mountBrookMarkdown`, `defineBrookMarkdown`, `chatDefaults`, `createUrlPolicy` | browser |
| `brookmd/in-process` (**since 0.31.0**) | `createInProcessPool`, `createInProcessWorker`: parse on the current thread | yes |
| `brookmd/dom` | `mountBrookMarkdown`, `tailOpenBlockId`, `createUrlPolicy`, `MOUNT_OPTION_KEYS`, `pickMountOptions`; types `MountHandle`, `MountOptions`, `DomComponents`, `DomBlockComponent` | import-safe; `mountBrookMarkdown` throws without `document` |
| `brookmd/element` | `defineBrookMarkdown`, `parseTriBool`; type `LinkClickHandler` | import-safe; `defineBrookMarkdown` is a no-op without `customElements` |
| `brookmd/element/jsx` (**since 0.31.0**) | types only: `<brook-markdown>` in React TSX | type-only |
| `brookmd/vue` | `useBrookMarkdown`, `useTailBlockId`, `BrookMarkdown`, `useBrookMarkdownString` | yes |
| `brookmd/svelte` | `brookMarkdown`, `tailBlockId`, `brookMarkdownString` | yes |
| `brookmd/solid` | `BrookMarkdown`, `mountSolid`, `setupTailBlockId`, `createTailBlockId`, `setupBrookMarkdownString`, `createBrookMarkdownString` | yes |
| `brookmd/highlight` | `highlight`, `supportedLangs`, `escapeHtml`, `stepHighlight`, `registerLanguage` (**since 0.30.0**) | yes (pure strings) |
| `brookmd/languages` (**since 0.31.0**) | 18 `LanguageDef` tables for `registerLanguage`: `dart`, `elixir`, `graphql`, `haskell`, `hcl`, `ini`, `lua`, `makefile`, `nix`, `perl`, `powershell`, `protobuf`, `r`, `scala`, `scss`, `svelte`, `vue`, `zig`; `registerAllLanguages()` registers them all with their usual aliases | yes |
| `brookmd/html-to-react` | `htmlToReact`, `parseTrustedHtml`, `wrapLink`, `safeUrl`, `decodeEntities` | yes |
| `brookmd/block-props` | `blockProps`, `extractLang`, `htmlAttrs` | yes |
| `brookmd/worker-core` | `WorkerCore`; types `ParserLike`, `WorkerCoreDeps` | yes |
| `brookmd/types` | every public type (`RenderMetrics`, `RenderMetricsHook`, `ListItemData`, `WireHtmlDelta`, `WireActiveBlock`, …) | type-only |
| `brookmd/styles.css` | the optional default theme | n/a |

`react`, `vue`, `svelte` and `solid-js` are optional peer dependencies. The bare
`brookmd` entry re-exports the React surface, so it pulls in `react`. For a
framework-free core, import from `brookmd/client`.

---

## 2. `<BrookMarkdown>` (React) — props

`BrookMarkdownProps` is not exported as a type; use the prop names directly.
One of `client`, `stream` or `content` (or string children) is required. The first one with
a value wins, in that order. If they are all `null`, the root is empty. Naming none throws.
`content`, `streaming`, `config`, `onError` and `fallback` are there **since 0.31.0**.

| Prop | Type | Default | Meaning |
|---|---|---|---|
| `client` | `BrookClient` | — | Caller-owned client. The component never destroys it. |
| `stream` | `AsyncIterable<string> \| ReadableStream<Uint8Array> \| Response \| null` | — | The component owns a client and reads the stream. Keep its identity stable. A `text/event-stream` `Response` is decoded. Check `response.ok` first: any other error body is rendered. `null` stops reading and keeps the text. |
| `content` | `string \| null` | — | The whole text so far; only the added part is parsed. Children (text only) are the same, and `content` wins. |
| `streaming` | `boolean` | — | With `content`: `false` finalizes. Never inferred. |
| `config` | `ParserConfig` | — | For `stream` and `content`, read once at mount. Alias `streamConfig`. |
| `onError` | `(err: Error & { fatal?: boolean }) => void` | `console.error` | For `stream` and `content`: source errors, parse errors, and worker fatals carrying `err.fatal`. Alias `onStreamError`. A `client` reports to its own `onError`. |
| `fallback` | `ReactNode` | — | Shown until the first block arrives, on the server too. Not a loading spinner: an answer that stays empty keeps it. |
| `components` | `Components` | — | Override map. It has **two prop contracts**: see §5. |
| `virtualize` | `boolean` | `false` | `content-visibility: auto` wrapper on closed blocks only. |
| `stickToBottom` | `boolean` | `false` | Emits `<div class="brook-bottom-anchor" style="scroll-snap-align:end">`; you add `scroll-snap-type: y proximity` to the scroller. |
| `sanitize` | `(html: string) => string` | — | Runs before every `innerHTML` injection, including the open tail. Built-in code/math/mermaid renderers bypass it. |
| `decorators` | `Decorator[]` | — | Post-parse inline TEXT-node matcher. **Output is trusted / unsanitized.** |
| `urlTransform` | `UrlTransform` | — | Rewrites every URL (see §6); output is re-sanitized. |
| `onLinkClick` | `(event: React.MouseEvent<HTMLElement>, link: LinkClickInfo) => void` | — | **Since 0.30.0.** One delegated listener on the `.brook-md` root. `event.preventDefault()` cancels navigation. Streaming links with no href yet (`<a data-brook-pending>`) never fire it. |
| `childMemo` | `boolean` | `false` | Reuse unchanged top-level children of an open block (only on the `components`/`sanitize` walk path). |
| `streamingHighlight` | `boolean \| "wavefront" \| "eager"` | `true` ⇒ `"wavefront"` | Highlight an open fence. `"eager"` recolours the tail per patch; `false` = plain until close. |
| `reveal` | `boolean` | `false` | **Since 0.32.0.** Fade new text in as it streams, without touching the DOM (CSS Custom Highlight API). Code, math and documents that arrive whole do not fade. No-op with `prefers-reduced-motion`, on the server, or without the API. |
| `deferTail` | `boolean` | `false` | Routes the block list through `useDeferredValue`; adds `brook-deferred` to the root while deferring. |
| `className` | `string` | — | Appended to the root class, which is always `brook-md`. |
| `id`, `role` | `string` | — | Set on the root. |
| `aria-live` | `"off" \| "polite" \| "assertive"` | off | Live region. |
| `aria-atomic` | `boolean` | off | Pair with `aria-live`. |
| `onRenderMetrics` | `RenderMetricsHook` | — | Fires only when a block actually renders; also advances `client.getMetrics().renderCount`. |
| `onBlockError` | `(error, info: BlockErrorInfo) => void` | — | Per-block error boundary. `BlockErrorInfo = { blockId, kind, componentKeys, html }`. |

`LinkClickInfo = { href: string; text: string; element: HTMLAnchorElement }`.

`onLinkClick` is delegated, so a fresh closure each render re-renders no blocks.
Every other non-primitive prop (`components`, `decorators`, `urlTransform`,
`sanitize`, …) must be hoisted or memoized.

### Hooks

```ts
useBrookStream(stream, options?): BrookClient
// options: { config?: ParserConfig; onError?: (err: Error & { fatal?: boolean }) => void }
```
Owns a client (`coalesce: true`). Reattaches on mount, destroys on unmount, and
aborts + `reset()`s when the stream identity changes.

```ts
useBrookMarkdownString(content, options?): BrookClient
// options: { config?: ParserConfig; streaming?: boolean; onError?: ... }
```
Drives `client.setContent(content, { done: streaming === false })`. If the new
text extends the old, only the delta is appended. If it diverges, the document
resets and reparses.

**Pass `streaming: false` once the content is final.** Omitted or `true` leaves
the stream open, so the last block never commits: a finished fence never
highlights and never shows its Copy button. brookmd does not infer "done" from an
absent flag. For callers who grow the string without the flag, that would
re-finalize on every token, an O(n²) reparse.

---

## 3. `BrookClient`

```ts
new BrookClient(options?)
```

| Option | Default | Meaning |
|---|---|---|
| `pool` | `getDefaultPool()` | Worker pool. Pass your own `BrookPool` for a custom worker factory. |
| `config` | — | `ParserConfig`, applied once when the stream's parser is created and immutable for that stream (a `reset()` keeps it). |
| `onError` | — | `(err: { message: string; fatal?: boolean }) => void`. |
| `onBlock` | — | `(block: Block) => void`, once per commit. |
| `coalesce` | `false` | rAF-batch store notifications. The finalize patch always flushes synchronously. |
| `recovery` | `true` | One transparent re-feed after a fatal worker death, so the view never blanks. New text after the re-feed allows another one. |

**Methods.** `append(chunk)`, `finalize()` (there is **no `done()`**),
`pipeFrom(src, { signal })` (an abort skips finalize), `setContent(content, { done })`,
`reset()`, `destroy()`, `reattach()` (StrictMode), `subscribe(fn) => unsub`,
`getSnapshot(): Block[]`, `whenReady(): Promise<void>`,
`getPersistable(source?): PersistableSnapshot`, `hydrate(snapshot, { source }?)`,
`outline(): OutlineEntry[]`, `toPlaintext(): string`, `getMetrics()`.

`subscribe` and `getSnapshot` are arrow properties, so they are safe to pass
unbound to `useSyncExternalStore`.

**Getters.** `ready: boolean`, `failed: Error | null`.

`getMetrics()` returns `{ bytes, patches, meanParseMicros, totalParseMs,
throughputKBs, committedBlocks, activeBlocks, lastPatchAgoMs, retainedBytes,
wasmMemoryBytes, renderCount, rebuildCount }`.

**Persistence.** `getPersistable()` captures `{ hydrateVersion, blocks,
sourceLength, sourceHash, done }`; `hydrate()` restores it into an untouched
client with no worker, no WASM and no parse. Validate
`snap.sourceHash === sourceFingerprint(mySource)` before hydrating. A `done: true`
snapshot is terminal (appending throws); a `done: false` one needs `{ source }`
to resume.

**Pool.** `new BrookPool(factory, cap, { bootTimeoutMs = 20000, setTimeout, clearTimeout })`
with `acquire`/`release`/`reattach`/`send`/`whenWorkerReady`/`warm`/`disposeAll`
and getters `workerCount` / `handlerCount`. The default pool's cap is
`min(navigator.hardwareConcurrency || 4, 8)`. `getDefaultPool()` is browser-only
and a per-page singleton. Don't rely on it in SSR/RSC.

---

## 4. `ParserConfig`

Applied once per stream and immutable for that stream's lifetime. Use a new client
for different flags.

| Field | Type | Default | What it does |
|---|---|---|---|
| `gfmAutolinks` | `boolean` | **`true`** | Bare `www.` / `http(s)://` / `ftp://` / email autolinks. |
| `gfmAlerts` | `boolean` | **`true`** | `> [!NOTE]` → callouts. |
| `gfmTagfilter` | `boolean` | `false` | With `unsafeHtml` on, escapes the nine GFM-disallowed tags. |
| `gfmFootnotes` | `boolean` | `false` | `[^1]` + `[^1]:` → a footnote section. |
| `gfmMath` | `boolean` | `false` | `$…$` / `\(…\)` inline and `$$…$$` / `\[…\]` display → KaTeX-ready `.math` markup. |
| `dirAuto` | `boolean` | `false` | `dir="auto"` on block-level text elements (per-block bidi). |
| `lenientLists` | `boolean` | `false` | A marker followed by ≥6 columns of SPACE padding yields item text instead of indented code. |
| `softBreaks` | `boolean` | `false` | A bare `\n` inside inline content renders as `<br>`. |
| `a11y` | `boolean` | `false` | `<label>`-wrapped task checkboxes, `scope="col"` on `<th>`. |
| `unsafeHtml` | `boolean` | `false` | Pass raw HTML through unescaped. **Never for untrusted input.** |
| `componentTags` | `string[]` | off | Allowlist of block component tags; inner content parsed as markdown, attributes sanitized. Case-sensitive. |
| `inlineComponentTags` | `string[]` | off | Same, for inline positions (chips, citations, mentions). |
| `htmlAllowlist` | `string[]` | unset = off | Engages the safe raw-HTML sanitizer even when `[]` (= allow all but a dangerous set). A non-empty array renders only those tags. |
| `dropHtmlTags` | `string[]` | unset = off | Tags removed entirely (inner text stays). Also engages the sanitizer. |
| `blockHtml` | `boolean` | `false` | Extends the sanitizer to CommonMark HTML block types 6 and 7. Needs `htmlAllowlist`/`dropHtmlTags` to do anything. |
| `htmlAttributes` | `boolean` | `true` | **Since 0.31.0.** `false` renders the sanitizer's tags without attributes. Off in `chatDefaults`: a `class` from the model can cover the page in an app with utility CSS. |
| `cjkFriendly` | `boolean` | `false` | **Since 0.31.0.** `**`, `*` and `~~` work beside Chinese, Japanese and Korean text, and a bare URL ends at `。`. On in `chatDefaults`. |
| `footnoteIdPrefix` | `string` | none | **Since 0.31.0.** Goes into footnote ids (`fn-m1-1`), so that several documents can share a page. `[A-Za-z0-9_-]`, up to 64 characters. |
| `allowSchemes` | `string[]` | `[]` | Un-blocklist for overridable-blocked schemes (currently only `file`). Bare names, no colon. |
| `blockData` | `boolean` | `false` | Populate `block.kind.data` with typed table/heading/code/math/list/container data. |
| `retainCommittedHtml` | `boolean` | `false` on the worker path | Keep every committed block's HTML inside the parser. The server renderers pin it on. |

`chatDefaults` (**since 0.31.0**) is a frozen `ParserConfig`: `softBreaks`, `cjkFriendly`,
`dirAuto`, `a11y`, `blockData`, `gfmMath`, `htmlAllowlist: ["br", "sub", "sup"]`,
`blockHtml`, `htmlAttributes: false`. If you add a tag that needs an attribute, set
`htmlAttributes: true`. React Native applies `cjkFriendly`, `footnoteIdPrefix`,
`htmlAttributes` and `retainCommittedHtml` **since 0.32.0** (`brookmd-react-native` 0.1.11);
earlier versions of that package ignore them. After you upgrade it, rebuild the app: a
JS-only update on an older native build cannot create a parser.

`streamingHighlight` is a renderer option (React prop / `MountOptions`), not
part of `ParserConfig`.

---

## 5. `components` — the two prop contracts

The same map is read by two dispatchers, and they pass different props.

**Block contract.** A capitalized block-kind key (`BlockKindTag`:
`Paragraph`, `Heading`, `CodeBlock`, `MathBlock`, `Mermaid`, `List`,
`Blockquote`, `Alert`, `Table`, `Rule`, `Html`, `Component`), or a
`componentTags` tag matched at block level, receives `BlockComponentProps`.

**Tag contract.** The same key is also matched by element name while a block's
HTML is converted to React. `a` / `code` / `table` / `img` overrides work this
way. So do `inlineComponentTags` chips and component tags nested in a list item or
blockquote. That call passes the element's attributes and `children` only:
**there is no `block` prop.**

So a component registered for a name that can appear in both positions must not
assume `block` exists:

```tsx
const Thinking = ({ block, children }: any) =>
  block ? <Panel data={block.kind.data}>{children}</Panel> : <span>{children}</span>;
```

Block-kind keys are typed to `BlockComponentProps` in the `Components` mapped
type, so the mismatch is a compile error, not a runtime `undefined` deref.
brookmd does not dispatch a raw element whose name collides with a block-kind
key. It also wraps every block in an error boundary, so a throwing override costs
one block, not the document.

Dispatch order for a `Component` block: `components[tag]` → `components.Component`
→ `components[kind]`. The built-in `CodeBlock` / `MathBlock` / `Mermaid`
renderers are bypassed by `components.CodeBlock`, `components.pre`, or
`components.code`.

On the React path `attrs` are renamed `class` → `className` and `for` →
`htmlFor`, so `{...attrs}` spreads cleanly. The DOM path keeps the literal HTML
names.

The DOM renderer (`brookmd/dom`, and therefore `<brook-markdown>`) has only the
block contract: `DomComponents = Record<string, (props: BlockComponentProps) => HTMLElement | string>`.
Tag-level overrides are React-only.

### `BlockComponentProps`

| Prop | Type | When |
|---|---|---|
| `block` | `Block` | always (block contract) |
| `html` | `string` | always; for a `Component` block this is the inner rendered HTML |
| `children` | `unknown` | React only, when a `components` map is supplied; cast to `ReactNode` |
| `open` | `boolean` | always; true while the block is still streaming |
| `speculative` | `boolean` | always; true while a later chunk may still revise the block. The parser gives it the same value as `open` |
| `text` | `string?` | decoded source for `CodeBlock` / `MathBlock` (populated even with `blockData` off). **Not set for `Mermaid`**: use `mermaidEnhancer`, or the text of `html` |
| `language` | `string?` | info-string language for `CodeBlock` (always on) |
| `meta` | `string?` | everything after the language word, trimmed (always on); appears only once it can no longer change |
| `tag` | `string?` | component tag name for `Component` blocks |
| `attrs` | `Record<string, string>?` | sanitized attributes for `Component` blocks |
| `table` | `TableData?` | `Table` + `blockData` |
| `heading` | `HeadingData?` | `Heading` + `blockData` |
| `code` | `CodeBlockData?` | `CodeBlock` + `blockData` |
| `math` | `MathBlockData?` | `MathBlock` + `blockData` |
| `list` | `ListData?` | `List` + `blockData` |
| `container` | `ContainerData?` | `Blockquote` / `Alert` + `blockData` |

`Block = { id: number; kind: BlockKind; start: number; end: number; html: string; open: boolean; speculative: boolean }`
and `BlockKind = { type: BlockKindTag; data?: unknown }`. `start`/`end` are
offsets into the source. They can fall in the middle of a line: after a closing `$$` or a
closing component tag that has text behind it.

### `blockData` shapes

| Kind | `kind.data` with `blockData: true` | with it off |
|---|---|---|
| `Table` | `{ headers: TableCell[]; rows: TableCell[][]; aligns: Align[] }`, cell = `{ text, html }` | `undefined` |
| `Heading` | `{ level, text, id }` | a bare `number` (the level). It is a union: guard before reading |
| `CodeBlock` | `{ lang, meta?, code }`; `code` is the decoded source | `{ lang }` (+ `meta`) |
| `MathBlock` | `{ latex }`: decoded LaTeX | no data |
| `List` | `{ ordered, start?, items?: ListItemData[] }`; `ListItemData = { html, start? }` where `start` is the document-absolute marker offset, absent for nested items | `{ ordered }` |
| `Blockquote` / `Alert` | `{ nested: NestedBlock[] }` (Alert also carries `{ kind }`) | Blockquote none; Alert `{ kind }` |

`Align = "left" | "center" | "right" | null`.

`props.list` is set only when `typeof data.start === "number"`. `props.heading` is
set only when the data is an object. `blockData` also enables keyed streaming fast
paths for open `Table` / `List` / `Blockquote`-`Alert` blocks, so a growing
container re-renders only its open last inner block.

---

## 6. Other types

```ts
interface Decorator {
  match: RegExp | string;                                  // tested per inline TEXT node
  replace: (matchText: string, groups: string[]) => BrookNode; // PURE
  skipInside?: string[];                                   // default ['a','code','pre','kbd','math'] (math = class `math`)
}

type UrlTransform = (url: string, ctx: { tag: string; attr: "href" | "src" | "poster" }) => string;
// `ping`, `srcset`, `background` and `attributionsrc` are passed too, as attr "src".

interface UrlPolicyOptions {            // createUrlPolicy(options?): UrlTransform
  images?: string[] | "same-origin" | false;  // default "same-origin"
  links?: string[] | "same-origin";            // default: anywhere
  dataImages?: boolean;                         // default true
  baseUrl?: string;                             // the page's URL, on a server
  onBlocked?: (url: string, ctx: { tag: string; attr: string }) => void;
}

interface OutlineEntry { level: number; text: string; id: number }
```

`decorators` run post-parse on real inline TEXT nodes only, once per committed
block. They never see URLs, code or markup. A value split by inline markup
(`$2.<em>5</em>B`) is two text nodes, so a match cannot span it.

---

## 7. Streams and enhancers (**since 0.31.0**)

```ts
import { textDeltas, smoothStream, smoothText } from "brookmd/stream";

textDeltas(response, { format?, signal? }): AsyncIterable<string>
// format: "auto" | "openai" | "anthropic" | "gemini" | "ai-sdk"
//       | (event: { event?, data, json? }) => string | null | undefined
smoothStream(deltas, { maxLagMs?, charsPerSecond?, unit? }): AsyncIterable<string>
smoothText(onText: (text, done) => void, options?): { update(text, { done? }?), dispose() }
useSmoothText(text, { streaming, ...options }): { content, streaming } // brookmd/stream/react
```

`textDeltas` throws a `StreamError` (`status?`, `type?`) for an error event, a status that is
not ok, or a stream with no text it can find. `stream` and `pipeFrom` do so only for a
`text/event-stream` `Response`; another body is rendered whatever its status. Reasoning and
tool calls are skipped.

```ts
import { enhance, katexEnhancer, mermaidEnhancer, tableToolbar } from "brookmd/enhance";

const stop = enhance(element, [katexEnhancer(katex), mermaidEnhancer(() => import("mermaid"))]);
```

- `katexEnhancer(katex, { options?, onError? })`, `mermaidEnhancer(mermaid | loader, { config?, onError? })`
- `tableToolbar({ formats?, copy?, download?, fileName?, labels?, csvFormulaGuard?, onCopy?, onError? })`
- **Since 0.32.0:** `codeToolbar({ copy?, download?, fileName?, wrap?, wrapped?, maxHeight?, lineNumbers?, labels?, onCopy?, onError? })`.
  Copy and download are on by default. Its Copy replaces the renderer's own.
- **Since 0.32.0:** `confirmLinks({ allow?, labels? })` returns `{ onLinkClick, middleClick, close }`: a
  handler for any renderer's `onLinkClick`, an enhancer for middle clicks, and a function
  that closes the open dialog. See
  [security.md](security.md).
- An `Enhancer` is `{ name, selector, key?, apply(el, ctx), connect?(root) }`; `apply` may
  return a cleanup, and `ctx.replace(output)` shows `output` in place of the element.
- Works on blocks that have closed and sit in a `.brook-block` wrapper.

---

## 8. Server API

```ts
import { initBrook, initBrookSync, isBrookReady, parseToBlocks, renderToString } from "brookmd/server";
import { BrookMarkdownStatic } from "brookmd/server/react";
```

- `initBrook(opts?)`: async, idempotent. Await it in each server entry that renders.
  Node reads the co-located `.wasm` off disk; a bundled server that cannot reach it
  uses an embedded copy; the web path fetches the bundler-resolved asset. To supply
  bytes or a compiled module yourself, call `initBrook({ wasm })`. A failed init is
  not cached, so it can be retried.
- `initBrookSync(bytes)`: for edge runtimes with no filesystem.
- `renderToString(md, { config, urlTransform })`: synchronous HTML string, no React.
  `urlTransform` (**since 0.32.0**) takes `createUrlPolicy()` too; it needs no DOM.
- `parseToBlocks(md, { config })`: the block array.
- `<BrookMarkdownStatic content config components urlTransform decorators className id role aria-live aria-atomic />`:
  hookless, RSC-safe, render-once. No error boundary, no Mermaid. Code is
  highlighted, with an inert Copy button. `BrookMarkdown` does not hydrate its
  markup; pass it as `fallback`.

**Document assembly rule.** A `Block.html` never ends with a newline. Insert a
`\n` before a block only when the output does not already end with one, and end
the document with a single `\n`. An unconditional `"\n".join(...)` doubles the
newline a raw HTML block serializes for itself.

See [../assets/examples/server-render.ts](../assets/examples/server-render.ts).
