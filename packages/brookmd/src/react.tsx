"use client";

import {
  Component,
  createElement,
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  useDeferredValue,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type ElementType,
  type ReactElement,
  type ReactNode,
} from "react";
import type { Align, Block, BlockComponentProps, Components, ListData, ListItemData, NestedBlock, TableData } from "./types";
import { BrookClient } from "./client";
import type { Decorator, LinkClickInfo, ParserConfig, RenderMetricsHook, UrlTransform } from "./types-core";
import { blockKindProps } from "./block-kind-props";
import { CodeBlock } from "./renderers/CodeBlock";
import { MathBlock } from "./renderers/Math";
import { Mermaid } from "./renderers/Mermaid";
import { htmlToReact } from "./html-to-react";
import { useHtmlSplice } from "./react-splice";
import { useReveal } from "./react-reveal";
import { warnOnce } from "./warn";

// Moved to a module server code can load; still exported here for existing imports.
export { blockKindProps };
export { chatDefaults } from "./presets";
export { createUrlPolicy } from "./url-policy";
export type { UrlPolicyOptions } from "./url-policy";

/**
 * Render a streaming markdown document from a BrookClient. Each block is its
 * own memoized React node keyed by its stable parser-assigned ID, so React
 * only reconciles the blocks whose HTML actually changed since the last
 * patch. Heavy renderers (Shiki, KaTeX, Mermaid) defer work until a block
 * is closed.
 *
 * ## Custom components
 *
 * Pass `components` to override rendering (see {@link Components}):
 *
 * ```tsx
 * <BrookMarkdown
 *   client={client}
 *   components={{
 *     table: (p) => <table className="my-table" {...p} />, // tag-level
 *     a: (p) => <a target="_blank" rel="noreferrer" {...p} />,
 *     CodeBlock: (p) => <MyCodeBlock {...p} />,             // block-kind
 *   }}
 * />
 * ```
 *
 * Rules:
 *   - **Tag-level** keys (`table`, `a`, `code`, `h1`…) replace that element
 *     wherever it appears inside a block. Applied by converting the block's
 *     trusted HTML to a React tree.
 *   - **Block-kind** keys ({@link BlockKindTag}: `CodeBlock`, `Mermaid`,
 *     `Table`…) replace the whole block; the component gets
 *     {@link BlockComponentProps}.
 *   - **Open / speculative** blocks always render via `innerHTML` (their HTML
 *     is partial); a tag-level override takes effect once the block commits.
 *   - With no `components` prop the renderer takes the original fast
 *     `innerHTML` path — output is byte-identical to before.
 *   - **Memoize `components`** (or hoist it) if you define it inside a
 *     component — a fresh object identity each render busts the block memo and
 *     forces every block to re-parse on every patch.
 *   - For code blocks the built-in highlighter is the default; it is bypassed
 *     (so your override wins) when you provide `components.CodeBlock`,
 *     `components.pre`, or `components.code`.
 */

/** What JSX text plus `{expressions}` can evaluate to, minus elements. */
type MarkdownText = string | number | boolean | null | undefined | readonly MarkdownText[];

interface BrookMarkdownProps {
  /**
   * A caller-owned client (you drive `append`/`finalize` and own its lifecycle —
   * the component never destroys it). Wins over `stream` and `content`.
   */
  client?: BrookClient;
  /**
   * A stream to render directly. Pass a `Response` (an LLM event stream is decoded
   * to its text), a
   * `ReadableStream<Uint8Array>`, or an `AsyncIterable<string>` (e.g. SSE
   * deltas) and the component owns an internal client, pipes the stream, and
   * destroys it on unmount. A new `stream` identity supersedes the old, so keep
   * it stable across renders. `null` renders an empty document, or, after a
   * stream, stops reading and keeps what is on screen. Wins over `content`.
   */
  stream?: AsyncIterable<string> | ReadableStream<Uint8Array> | Response | null;
  /**
   * The whole markdown document so far. Pass the growing string on every render:
   * only the added text is parsed. `null` / `undefined` is an empty document.
   *
   * Pair it with {@link BrookMarkdownProps.streaming}.
   */
  content?: string | null;
  /** The same as `content`, which wins if both are given. Text only: `# Hi {name}` works, elements are ignored. */
  children?: MarkdownText;
  /**
   * `content` mode: whether the text is still growing. **Pass `false` once it is
   * final** — only then does the last block close (a finished code block shows
   * its Copy button). It is never inferred, so omitting it leaves the document
   * open.
   */
  streaming?: boolean;
  /**
   * Parser config for the internally created client (`stream` and `content`
   * modes). Read once, when the component mounts. See `chatDefaults`.
   */
  config?: ParserConfig;
  /** Alias of `config`, which wins if both are given. */
  streamConfig?: ParserConfig;
  /**
   * `stream` and `content` modes: the stream source failed, a parse error, or a
   * terminal worker failure (`err.fatal` set). Defaults to `console.error`. A
   * `client` you own reports to its own `onError`.
   */
  onError?: (err: Error & { fatal?: boolean }) => void;
  /** Alias of `onError`, which wins if both are given. */
  onStreamError?: (err: Error & { fatal?: boolean }) => void;
  /**
   * Rendered in place of the root until the first block arrives, on the server
   * too. Pass `<BrookMarkdownStatic content={text} />` from a Server Component to
   * put real HTML in the first paint. Once blocks have rendered it never comes
   * back, even if the document is cleared. A document that never produces a
   * block keeps it.
   */
  fallback?: ReactNode;
  components?: Components;
  /**
   * Skip layout/paint for off-screen blocks via CSS `content-visibility: auto`
   * — for very long documents (hundreds+ of blocks). Off by default. Applies
   * only to *closed* blocks (the streaming tail always renders fully). Keeps
   * nodes in the DOM; it cuts rendering cost, not node count.
   */
  virtualize?: boolean;
  /**
   * Render a bottom snap target so the view follows the streaming tail. This is
   * CSS-only: it emits a sentinel with `scroll-snap-align: end`; **you** add
   * `scroll-snap-type: y proximity` to your scroll container. The view then
   * follows the bottom as content streams in and releases when the user scrolls
   * up (and re-locks when they scroll back near the bottom). Off by default.
   */
  stickToBottom?: boolean;
  /**
   * Optional HTML sanitizer applied to every block's HTML before it is injected
   * via `innerHTML` — **including the streaming (open/speculative) tail**, the
   * path that raw `innerHTML` would otherwise expose. Pass a real sanitizer
   * (e.g. DOMPurify's `sanitize`) when rendering untrusted / LLM HTML with
   * `unsafeHtml` on. brookmd stays zero-dep — you bring the sanitizer. The
   * built-in code/math renderers operate on already-escaped content and are not
   * run through it. When omitted, rendering is byte-identical and zero-cost.
   *
   * **Memoize / hoist this** (same trap as `components`): a fresh closure each
   * render busts the per-block memo, so every block re-sanitizes and re-parses
   * on every patch instead of only the streaming tail.
   */
  sanitize?: (html: string) => string;
  /**
   * Wrap or replace matched inline **text** while streaming, in O(n) — e.g. to
   * bold financial figures (`$2.5B`, `10-15%`, `FY2024`) or linkify tickers. Each
   * {@link Decorator} runs POST-PARSE on real inline TEXT nodes only (never URLs,
   * code, or markup), once per committed block, so a long document stays linear.
   *
   * **Trusted surface.** A decorator's `replace` output is spliced straight into
   * the tree and is **NOT** sanitized (React renders a `javascript:` href without
   * complaint). Treat this exactly like `components`: build only trusted nodes,
   * and route any link href through the exported `safeUrl` / the `wrapLink`
   * helper. Matching is per-text-node — a value split by inline markup like
   * `$2.<em>5</em>B` is two text nodes and won't match across them.
   *
   * **HOIST / memoize this array.** A fresh identity each render busts the block
   * memo, forcing every committed block to re-parse + re-decorate every patch
   * (O(n²)); a one-time dev warning fires if the identity changes. Enabling
   * decorators routes a block through the walk path (off the `innerHTML` fast
   * path) — expected, and still O(n) per block.
   */
  decorators?: Decorator[];
  /**
   * Rewrite URLs as blocks render — proxy images, add UTM params, etc. (see
   * {@link UrlTransform} for the attributes it covers). It also applies to the
   * `children` and `attrs` a component-tag override receives, but never to the raw
   * `html` string: an override that injects `html` itself bypasses it. The output is re-sanitized (`safeUrl(urlTransform(safeUrl(v)))`)
   * so it can never introduce a `javascript:` / `data:text/html` URL. **HOIST /
   * memoize** for the same reason as `decorators`.
   */
  urlTransform?: UrlTransform;
  /**
   * Opt-in: when an OPEN (streaming) block re-renders each patch, reuse the
   * React nodes of its top-level children whose HTML is unchanged and re-parse
   * only the new trailing content, instead of re-parsing the block's whole HTML
   * every tick. Only takes effect when `components` (or `sanitize`) routes a
   * block through the parser; the no-`components` fast path (`innerHTML`) is
   * untouched. Off by default and byte-identical to default rendering — enable
   * it for documents with a long, slowly-growing streamed block under a custom
   * `components` map. Closed blocks are already wholesale memo-skipped, so this
   * applies only to the streaming tail.
   */
  childMemo?: boolean;
  /**
   * Highlight a code fence **while it is still streaming**, instead of showing
   * plain escaped text until it closes. On by default.
   *
   * An open block keeps a frozen prefix and re-tokenizes only its tail on each
   * patch, so this stays linear in the block's size (it does not re-highlight
   * the whole fence per chunk). The settled markup is byte-identical either way
   * — only the tail's colours are provisional, and they may shift as bytes
   * arrive (`"hello` is a stray quote plus an identifier until its closing quote
   * lands).
   *
   * - `true` / omitted — `"wavefront"`.
   * - `"wavefront"` — the frozen prefix is coloured; the speculative tail (in
   *   practice the line being typed) renders as plain text until its line
   *   completes. The tail is one text node updated through its character data,
   *   which is what keeps the option's cost at the DOM near zero.
   * - `"eager"` — colour the tail on every patch too, by rebuilding its span
   *   markup each time. Sub-line colour latency, ~all of the option's
   *   style/layout cost.
   * - `false` — the pre-0.27 behaviour: plain body until close.
   *
   * No effect on SSR (the server renders closed blocks only), and none at all
   * when `components.CodeBlock` / `components.pre` / `components.code` take over
   * the block — an override bypasses the built-in highlighter entirely.
   */
  streamingHighlight?: boolean | "wavefront" | "eager";
  /**
   * Fade new text in as it streams. Off by default. No effect on the
   * server or on hydration.
   *
   * Uses the CSS Custom Highlight API, so the document itself is not changed. Text
   * that was already shown never fades again, and neither does a document that
   * arrives whole. Code, math and diagrams appear as they do without it. Where the
   * browser has no Custom Highlight API, or the user prefers reduced motion, text
   * just appears.
   */
  reveal?: boolean;
  /**
   * @internal TEST-ONLY. Turn off the incremental apply paths (the open code
   * block's frozen/tail mirror and the open generic block's delta splice) so
   * every patch re-renders the whole block through React, exactly as it did
   * before they existed. The DOM-parity fuzz renders one tree with it on and one
   * with it off and asserts their markup matches after every commit. Not part of
   * the supported API.
   */
  __fullRebuild?: boolean;
  /** Appended to the root's `className` (the `brook-md` class is always present). */
  className?: string;
  /** Set on the root element. */
  id?: string;
  /** Set on the root element (e.g. `"article"`, `"log"`). */
  role?: string;
  /**
   * Make the root a live region so screen readers announce streamed content.
   * `"polite"` (recommended) coalesces rapid updates and announces when the
   * reader is idle — it does **not** read every token. Off by default.
   */
  "aria-live"?: "off" | "polite" | "assertive";
  /** Live-region atomicity; pair with `aria-live`. Off by default. */
  "aria-atomic"?: boolean;
  /**
   * Optional render-churn probe. Fires once per ACTUAL render of a block —
   * never for a committed block that memo-skips on a tail-only patch. The
   * callback gets the block id and a {@link RenderMetrics} sample (per-block
   * `renderCount`, `speculativeToggleCount`, `lastRenderMs`, `kind`). Zero
   * overhead when omitted. **Memoize / hoist this** (same trap as `components`):
   * a fresh closure each render busts the per-block memo, forcing every block to
   * re-render on every patch.
   */
  onRenderMetrics?: RenderMetricsHook;
  /**
   * **Opt-in, off by default.** Render the block list through React's
   * `useDeferredValue`, so a burst of patches can yield to higher-priority
   * updates and the streaming tail commits at a lower priority. When a deferred
   * render is in flight the root carries an extra `brook-deferred` class (style it
   * however you like). This is a *no-op on a single patch*, has no effect during
   * SSR (`useDeferredValue` is a client-only concern), and **does not change
   * output** — only commit timing. Leaving it unset is recommended; rAF
   * coalescing (the DOM adapter's batched path) is the preferred way to absorb
   * high-frequency patches. Provided for callers who specifically want React's
   * concurrent deferral of the visible tail.
   */
  deferTail?: boolean;
  /**
   * Called when a single block's render THROWS — almost always from inside a
   * `components` override, not from brookmd itself.
   *
   * Every block is wrapped in its own error boundary, so a throwing override
   * costs you that one block instead of unmounting the whole document (React's
   * default for an uncaught render error is to unmount the entire tree — a blank
   * page). The failed block renders nothing; the rest of the stream keeps going,
   * and later patches retry it.
   *
   * Without this hook the failure still goes to `console.error` with the block
   * id, kind, override keys, and an HTML excerpt. Wire it to your error reporter
   * to get the same detail in production.
   *
   * **HOIST / memoize this** (same trap as `components` / `onRenderMetrics`): a
   * fresh closure each render busts every block's memo and re-renders the whole
   * document on every patch.
   *
   * The most common cause by far: an override registered for a *block-kind* or
   * *component-tag* key reading `props.block.…`, invoked on the tag path (the
   * same tag nested inside another block, or used inline), where `block` is not
   * supplied. Guard with `if (!block) return <>{children}</>`.
   */
  onBlockError?: (error: Error, info: BlockErrorInfo) => void;
  /**
   * Called when a rendered link is clicked — for in-app routing, analytics, or
   * an "open citations in a drawer" affordance.
   *
   * DELEGATED: exactly ONE `onClick` sits on the `.brook-md` root and the anchor
   * is resolved from the event target. No per-anchor prop is ever added, so this
   * is invisible to the per-block memo — unlike `components` / `decorators`, a
   * fresh closure each render re-renders NO blocks (hoisting is tidy, but costs
   * you nothing here).
   *
   * The handler gets React's synthetic event, so `event.preventDefault()`
   * cancels the navigation. A still-streaming anchor (`data-brook-pending`:
   * label rendered, URL not yet arrived) is never reported.
   */
  onLinkClick?: (event: ReactMouseEvent<HTMLElement>, link: LinkClickInfo) => void;
}

/** Context handed to {@link BrookMarkdownProps.onBlockError}. */
export interface BlockErrorInfo {
  /** The block's stable parser-assigned id (also its React key). */
  blockId: number;
  /** The block kind that failed, e.g. `"Component"` / `"Table"`. */
  kind: string;
  /** The override keys in play — the shortlist of suspects. */
  componentKeys: string[];
  /** First 200 chars of the block's rendered HTML, to identify the content. */
  html: string;
}

// Stable reference fed to useDeferredValue when deferral is OFF (the default):
// passing the SAME value every render means React never schedules a low-priority
// catch-up pass, so the default path renders exactly once per patch instead of
// twice. (We can't conditionally call the hook, so we make its input constant.)
const NO_DEFER_BLOCKS: Block[] = [];
// Stable empty array so the boundary's `componentKeys` prop keeps its identity
// when there are no overrides.
const EMPTY_KEYS: string[] = [];

// A snapshot entry that is null/undefined or carries no `kind` cannot be
// rendered. The store's invariants say this cannot happen; if it ever does,
// drop that one position instead of throwing out of the map callback (which
// would unmount the document).
function skipBadBlock(index: number): null {
  try {
    if (process.env.NODE_ENV !== "production") {
      warnOnce(
        "bad-block",
        `brookmd: snapshot position ${index} has no block kind and was skipped. ` +
          `This indicates a corrupted block store — please report it.`,
      );
    }
  } catch {} // no `process`: see warn.ts
  return null;
}

// Track which prop names have already warned so the tripwire fires at most once
// per session (a console spam guard). Module-scoped on purpose.
const warnedUnstable = new Set<string>();

// Dev-only: warn ONCE if a referentially-identity-sensitive prop (decorators /
// urlTransform) changes identity across renders, which busts the per-block memo
// and forces every committed block to re-parse + re-transform each patch. No-op
// in production and when the value is undefined / stable. Always calls the hook
// (Rules of Hooks) — the ref read is cheap and the body short-circuits.
function useUnstablePropWarning(name: string, value: unknown): void {
  const ref = useRef(value);
  if (ref.current !== value) {
    const prevDefined = ref.current !== undefined && ref.current !== null;
    const nextDefined = value !== undefined && value !== null;
    ref.current = value;
    // The gate MUST be the literal `process.env.NODE_ENV` member expression:
    // bundlers substitute that free identifier and can then fold this whole
    // branch (and its message) away. `globalThis.process?.env` — what this used
    // to read — is a different member path that esbuild/Vite/Next all leave
    // alone, so the branch survived AND evaluated to "dev" in production
    // browser builds, printing a dev warning to real users. See src/warn.ts.
    try {
      if (process.env.NODE_ENV !== "production") {
        if (prevDefined && nextDefined && !warnedUnstable.has(name)) {
          warnedUnstable.add(name);
          // eslint-disable-next-line no-console
          console.warn(
            `<BrookMarkdown>: the \`${name}\` prop changed identity between renders. ` +
              `Hoist it to module scope or wrap it in useMemo — a fresh identity each ` +
              `render busts the per-block memo and re-parses every block on every patch.`,
          );
        }
      }
    } catch {} // no `process`: see warn.ts
  }
}

// Test-only: reset the one-time unstable-prop warning latch so a test can assert
// the warning fires. Not part of the public API (underscore-prefixed).
export function __resetUnstableWarnings(): void {
  warnedUnstable.clear();
}

// The original render path: subscribe to a (required, caller- or hook-owned)
// client and render its blocks. NEVER creates or destroys a client.
function BrookMarkdownFromClient({
  client,
  components,
  virtualize,
  stickToBottom,
  sanitize,
  childMemo,
  streamingHighlight,
  __fullRebuild,
  className,
  id,
  role,
  "aria-live": ariaLive,
  "aria-atomic": ariaAtomic,
  onRenderMetrics,
  deferTail,
  decorators,
  urlTransform,
  onBlockError,
  onLinkClick,
  reveal,
  fallback,
}: BrookMarkdownProps & { client: BrookClient }) {
  const blocks = useSyncExternalStore(client.subscribe, client.getSnapshot, client.getSnapshot);
  // Dev-only stability tripwire: an unstable `decorators` / `urlTransform`
  // identity busts every block's memo (O(n²) re-decorate). Warn once so the
  // user hoists/memoizes it (same trap as components/sanitize closures).
  useUnstablePropWarning("decorators", decorators);
  useUnstablePropWarning("urlTransform", urlTransform);
  // Opt-in (off by default): defer the tail through React's concurrent priority
  // so a burst of patches can yield. `useDeferredValue` is a no-op on the server
  // (it returns its argument during SSR) and a no-op on a single patch, so the
  // default (`deferTail` unset) path is byte- and timing-identical to before.
  // When off, feed it a STABLE value so React schedules no deferred catch-up
  // render — the default path then renders once per patch, not twice.
  const deferred = useDeferredValue(deferTail ? blocks : NO_DEFER_BLOCKS);
  const rendered = deferTail ? deferred : blocks;
  const isDeferring = deferTail ? rendered !== blocks : false;
  // Normalize "no overrides" to a stable `undefined` so memo comparisons and
  // the fast path don't churn on an empty object identity. Memoized on
  // [components] so the Object.keys scan runs only when the prop changes, not
  // on every tail patch (identity is unchanged, so blocksEqual still holds).
  const comps = useMemo(
    () => (components && Object.keys(components).length > 0 ? components : undefined),
    [components],
  );
  // Wrap the user hook so each fire also advances the client's aggregate
  // renderCount. Memoized on (client, hook) so its identity stays stable across
  // tail patches — a fresh closure would bust every block's memo. When no hook
  // is supplied this stays `undefined` and the whole probe path is skipped.
  // The override keys, for the boundary's diagnostic. Memoized on [comps] so a
  // failing block reports the suspects without an Object.keys scan per patch.
  const componentKeys = useMemo(() => (comps ? Object.keys(comps) : EMPTY_KEYS), [comps]);
  const onMetrics = useMemo<RenderMetricsHook | undefined>(
    () =>
      onRenderMetrics
        ? (id, m) => {
            client.__noteRender();
            onRenderMetrics(id, m);
          }
        : undefined,
    [client, onRenderMetrics],
  );
  // Delegated link clicks. The listener lives on the ROOT only — `onLinkClick`
  // is deliberately NOT threaded down to BlockView, so its identity is invisible
  // to the per-block memo and enabling it adds no per-block work. The anchor is
  // resolved from the event target on the (rare) click, not at render time.
  const rootRef = useRef<HTMLDivElement>(null);
  useReveal(rootRef, client, reveal === true);
  const handleLinkClick = onLinkClick
    ? (e: ReactMouseEvent<HTMLElement>): void => {
        const root = rootRef.current;
        const el = e.target as Element | null;
        // The target can be a text node in an exotic host; guard rather than
        // throw out of a handler the app installed.
        if (!root || !el || typeof el.closest !== "function") return;
        const a = el.closest("a[href]");
        // A `data-brook-pending` anchor (label rendered, URL still streaming)
        // is excluded twice over: it carries no href, so `a[href]` already
        // misses it, and the marker is checked explicitly.
        if (!a || !root.contains(a) || a.hasAttribute("data-brook-pending")) return;
        onLinkClick(e, {
          href: a.getAttribute("href") ?? "",
          text: a.textContent ?? "",
          element: a as HTMLAnchorElement,
        });
      }
    : undefined;
  // The fallback stands in for a document that has not arrived yet, so it is
  // spent once this client has shown blocks: a later reset() leaves the view
  // empty instead of bringing old history back.
  const fallbackSpentFor = useRef<BrookClient | null>(null);
  const hasBlocks = rendered.length > 0;
  useEffect(() => {
    if (hasBlocks) fallbackSpentFor.current = client;
  }, [hasBlocks, client]);
  if (
    !hasBlocks &&
    fallback != null &&
    typeof fallback !== "boolean" &&
    fallbackSpentFor.current !== client
  ) {
    return <>{fallback}</>;
  }
  const rootClass = isDeferring
    ? className
      ? `brook-md brook-deferred ${className}`
      : "brook-md brook-deferred"
    : className
      ? `brook-md ${className}`
      : "brook-md";
  return (
    <div
      ref={rootRef}
      className={rootClass}
      id={id}
      role={role}
      aria-live={ariaLive}
      aria-atomic={ariaAtomic}
      onClick={handleLinkClick}
    >
      {rendered.map((b, i) =>
        // The guard runs BEFORE `key={b.id}` is evaluated: a malformed entry
        // must not throw here (it would take the whole document down), and the
        // store's density invariant is not something a renderer should bet on.
        b == null || b.kind == null ? (
          skipBadBlock(i)
        ) : (
          <BlockView
            key={b.id}
            block={b}
            components={comps}
            virtualize={virtualize}
            sanitize={sanitize}
            childMemo={childMemo}
            streamingHighlight={streamingHighlight}
            __fullRebuild={__fullRebuild}
            onRenderMetrics={onMetrics}
            decorators={decorators}
            urlTransform={urlTransform}
            componentKeys={componentKeys}
            onBlockError={onBlockError}
          />
        ),
      )}
      {stickToBottom && <div aria-hidden="true" style={{ scrollSnapAlign: "end" }} className="brook-bottom-anchor" />}
    </div>
  );
}

// Dev-only: a failed or already-read Response pipes without error, so the only
// symptom is an error page rendered as markdown, or nothing at all. Reports the
// status and never the URL, which can carry credentials.
function warnUnusableResponse(stream: object): void {
  try {
    if (process.env.NODE_ENV !== "production") {
      // An untyped caller can pass a string or `false`. `in` would throw here,
      // inside an effect, and unmount the app; pipeFrom rejects it to `onError`.
      if (typeof stream !== "object" || !("body" in stream)) return;
      const { ok, status, bodyUsed } = stream as Response;
      if (ok === false) {
        warnOnce(
          `stream-status-${status}`,
          `brookmd: the \`stream\` Response has status ${status}, so its body is an error, not the ` +
            `answer, and may be rendered as markdown. Check \`response.ok\` before passing it.`,
        );
      }
      if (bodyUsed) {
        warnOnce(
          "stream-body-used",
          "brookmd: the body of the `stream` Response has already been read, so there is nothing " +
            "left to render. Pass a Response nothing else consumes, or `response.clone()`.",
        );
      }
    }
  } catch {} // no `process`: see warn.ts
}

// The same `stream` can be piped again after a null. A re-iterable source then
// starts from its first chunk, so what it rendered before has to go. A single-use
// one is spent, or an iterator that carries on where it stopped, and its text must
// stay. Resetting on the first replayed chunk, not up front, also keeps the text
// when a source that looks re-iterable turns out to have nothing left.
function restartOnReplay<T extends AsyncIterable<string> | ReadableStream<Uint8Array> | Response>(
  source: T,
  signal: AbortSignal,
  reset: () => void,
): T | AsyncIterable<string> {
  if (typeof source !== "object") return source; // not a stream: pipeFrom rejects it
  if ("getReader" in source || "body" in source || "next" in source) return source;
  return (async function* () {
    let first = true;
    for await (const chunk of source as AsyncIterable<string>) {
      if (first && !signal.aborted) reset();
      first = false;
      yield chunk;
    }
  })();
}

/**
 * Own a {@link BrookClient} for the lifetime of a component and drive it from a
 * `stream` (a `Response`, `ReadableStream<Uint8Array>`, or
 * `AsyncIterable<string>`). Returns the client (read `outline()` / `getMetrics()`
 * off it, or pass it to `<BrookMarkdown client={…} />`). The client is created
 * once and destroyed on unmount; a new `stream` identity supersedes the old
 * (the prior pipe is aborted, the parser is reset, the new stream is piped).
 *
 * Safe under React **StrictMode**: its dev-only unmount/remount keeps the pipe
 * that is already running, so a single-use source (a `Response`, a
 * `ReadableStream`, an async generator) is read once and rendered whole. The
 * price is that a real unmount tears down one macrotask later.
 *
 * Passing `null` aborts the current pipe and keeps what has been rendered. If the
 * same source comes back afterwards, a re-iterable one starts over and replaces
 * that text; a single-use one cannot be read again, so the text stays.
 *
 * Pass `onError` to hear about a source that failed, a parse error, or a
 * terminal worker failure (`err.fatal` set); defaults to `console.error`.
 */
export function useBrookStream(
  stream: AsyncIterable<string> | ReadableStream<Uint8Array> | Response | null | undefined,
  options?: { config?: ParserConfig; onError?: (err: Error & { fatal?: boolean }) => void },
): BrookClient {
  // Read onError through a ref so its identity never re-subscribes the stream
  // (and so the once-created client's error bridge always sees the latest one).
  const onErrorRef = useRef(options?.onError);
  onErrorRef.current = options?.onError;
  // One client per hook instance. (React StrictMode double-invokes this
  // initializer in DEV; the discarded client never acquires a worker slot.)
  // Coalesce store emits to one notify per frame (rAF) by default — matches the
  // framework-neutral DOM adapter's `batch` default and collapses streaming
  // patch bursts into a single React render per frame (fewer commits under load /
  // many concurrent streams). Falls back to synchronous when rAF is unavailable
  // (SSR / tests), and `finalize()` always flushes synchronously so stream
  // completion is never deferred. Callers who own their own BrookClient keep full
  // control of `coalesce`.
  // Wire the client's onError so a WORKER-level fatal (a stale/404 worker script,
  // WASM-init failure) reaches the caller via the same `onError` option as a
  // pipe error, defaulting to console.error. Routed through the ref so a changing
  // callback identity never recreates the client.
  const [client] = useState(
    () =>
      new BrookClient({
        config: options?.config,
        coalesce: true,
        onError: (err) => {
          // Carry the `fatal` bit onto the Error so callers can tell a dead
          // worker (view frozen) from a recoverable per-stream parse error.
          const e = Object.assign(new Error(err.message), { fatal: err.fatal });
          if (onErrorRef.current) onErrorRef.current(e);
          // eslint-disable-next-line no-console
          else console.error(e);
        },
      }),
  );
  // `stream` is the last non-null source, `ac` its pipe (null once aborted by a
  // null `stream`), `teardown` the pending unmount.
  const run = useRef<{
    stream: typeof stream;
    ac: AbortController | null;
    teardown: ReturnType<typeof setTimeout> | null;
  }>({ stream: undefined, ac: null, teardown: null });

  // One effect owns both the client's pool attachment and the pipe, because one
  // decision covers both: is this cleanup an unmount, or a re-run? React cannot
  // say, and a consumed source cannot be read again, so cleanup only SCHEDULES
  // the teardown. StrictMode's remount and a changed `stream` both re-run the
  // effect synchronously, before the timer, and cancel it.
  useEffect(() => {
    const r = run.current;
    if (r.teardown !== null) {
      clearTimeout(r.teardown);
      r.teardown = null;
    }
    client.reattach(); // no-op unless a teardown already ran (a late remount)

    if (stream == null) {
      r.ac?.abort();
      r.ac = null;
    } else if (r.ac === null || r.stream !== stream) {
      r.ac?.abort();
      const ac = new AbortController();
      let source = stream;
      if (r.stream === stream) {
        source = restartOnReplay(stream, ac.signal, () => client.reset());
      } else {
        if (r.stream != null) client.reset();
        warnUnusableResponse(stream);
      }
      r.stream = stream;
      r.ac = ac;
      client.pipeFrom(source, { signal: ac.signal }).catch((e) => {
        // Superseded, or unmounted with the teardown still pending.
        if (ac.signal.aborted || r.teardown !== null) return;
        const err = e instanceof Error ? e : new Error(String(e));
        if (onErrorRef.current) onErrorRef.current(err);
        // eslint-disable-next-line no-console
        else console.error(err);
      });
    }

    return () => {
      r.teardown = setTimeout(() => {
        r.teardown = null;
        r.ac?.abort();
        r.ac = null;
        client.destroy();
      }, 0);
    };
  }, [stream, client]);

  return client;
}

/**
 * Own a {@link BrookClient} driven by a CONTROLLED full string — the bridge for
 * UIs that hold a streaming message as a single growing string prop (the common
 * React shape) rather than as a stream. Pass the whole document-so-far on each
 * render and {@link BrookClient.setContent} diffs it: a prefix-extension appends
 * only the delta; any divergence (e.g. the finished text swapped for a
 * re-processed final string) resets and reparses. Returns the owned client —
 * pass it to `<BrookMarkdown client={…} />` (and read `outline()` etc.).
 *
 * Pass `streaming: false` once the content is final to finalize the stream and
 * commit its last block (only then does a finished code fence highlight + show
 * its copy button). If `streaming` is omitted or `true` the stream is left OPEN
 * — right for a still-growing string, but a *complete static* string rendered as
 * `useBrookMarkdownString(md)` keeps its last block in the streaming state until
 * you pass `{ streaming: false }`. (Inferring "done" from an absent flag is
 * deliberately avoided: it would re-finalize on every token for callers that
 * grow the string without the flag — an O(n²) reparse trap.) The client is
 * created once and destroyed on unmount; StrictMode's dev double-mount is handled
 * (reattach re-feeds the document). For a true stream source
 * (`Response` / `ReadableStream` / SSE generator) use {@link useBrookStream}
 * instead — it avoids buffering the whole document as a string.
 *
 * Pass `onError` to be notified of a terminal worker failure (`err.fatal` set) or
 * a parse error; defaults to `console.error`. A transient worker death heals
 * invisibly (see the client's `recovery` option) and does not fire it.
 */
export function useBrookMarkdownString(
  content: string,
  options?: { config?: ParserConfig; streaming?: boolean; onError?: (err: Error & { fatal?: boolean }) => void },
): BrookClient {
  // Read onError through a ref so its identity never recreates the once-created
  // client (same pattern as useBrookStream).
  const onErrorRef = useRef(options?.onError);
  onErrorRef.current = options?.onError;
  // Coalesce store emits to one notify per frame (rAF) by default — matches the
  // framework-neutral DOM adapter's `batch` default and collapses streaming
  // patch bursts into a single React render per frame (fewer commits under load /
  // many concurrent streams). Falls back to synchronous when rAF is unavailable
  // (SSR / tests), and `finalize()` always flushes synchronously so stream
  // completion is never deferred. Callers who own their own BrookClient keep full
  // control of `coalesce`.
  // Wire the client's onError so a TERMINAL worker fatal (one that survives the
  // setContent auto-recovery) reaches the caller, defaulting to console.error.
  const [client] = useState(
    () =>
      new BrookClient({
        config: options?.config,
        coalesce: true,
        onError: (err) => {
          // Carry the `fatal` bit onto the Error (see useBrookStream).
          const e = Object.assign(new Error(err.message), { fatal: err.fatal });
          if (onErrorRef.current) onErrorRef.current(e);
          // eslint-disable-next-line no-console
          else console.error(e);
        },
      }),
  );

  // Own the client's pool attachment (StrictMode dev double-mount destroys on the
  // simulated unmount then remounts the SAME instance; reattach re-registers and
  // clears setContent's diff baseline so the document is re-fed). Destroy on the
  // real unmount.
  useEffect(() => {
    client.reattach();
    return () => client.destroy();
  }, [client]);

  // Reconcile the parser to the controlled string. setContent diffs internally,
  // so this stays correct whether `content` grows by a token or is swapped wholesale.
  const streaming = options?.streaming;
  useEffect(() => {
    client.setContent(content, { done: streaming === false });
  }, [client, content, streaming]);

  return client;
}

// Stream mode: own a client via the hook, then render the normal client path.
function BrookMarkdownFromStream(props: BrookMarkdownProps) {
  const client = useBrookStream(props.stream, {
    config: props.config ?? props.streamConfig,
    onError: props.onError ?? props.onStreamError,
  });
  return <BrookMarkdownFromClient {...props} client={client} />;
}

// JSX hands `# Hi {name}` over as an array, so join what React itself would
// render as text and drop what it would render as nothing.
function markdownText(node: unknown): string {
  if (typeof node === "string") return node;
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "number" || typeof node === "bigint") return String(node);
  if (Array.isArray(node)) return node.map(markdownText).join("");
  try {
    if (process.env.NODE_ENV !== "production") {
      warnOnce(
        "content-not-text",
        "<BrookMarkdown>: `content` / `children` must be markdown text (strings and numbers). An " +
          "element or object was ignored; render custom elements through `components` instead.",
      );
    }
  } catch {} // no `process`: see warn.ts
  return "";
}

const IDLE_WARNING_MS = 5000;

// String mode: own a client via the hook, then render the normal client path.
function BrookMarkdownFromContent(props: BrookMarkdownProps) {
  const { streaming } = props;
  const text = markdownText(props.content ?? props.children);
  const client = useBrookMarkdownString(text, {
    config: props.config ?? props.streamConfig,
    streaming,
    onError: props.onError ?? props.onStreamError,
  });

  // "Done" is never inferred, so finished text without `streaming={false}` keeps
  // its last block open. Nothing on screen explains that; say it in dev.
  useEffect(() => {
    try {
      if (process.env.NODE_ENV !== "production") {
        if (streaming !== undefined || text === "") return;
        const timer = setTimeout(() => {
          warnOnce(
            "content-never-finalized",
            "<BrookMarkdown>: `content` has not changed for 5 seconds and `streaming` is not set, so " +
              "the last block is still open (a code block there gets no Copy button). Pass " +
              "`streaming={false}` for finished text, or `streaming={isStreaming}` while it grows.",
          );
        }, IDLE_WARNING_MS);
        return () => clearTimeout(timer);
      }
    } catch {} // no `process`: see warn.ts
  }, [text, streaming]);

  // Emptying `content` before its first block arrives is still a clear: the
  // fallback must not stay up, or come back with the next text.
  const phase = useRef<"new" | "fed" | "cleared">("new");
  useEffect(() => {
    if (text !== "") {
      if (phase.current === "new") phase.current = "fed";
    } else if (phase.current === "fed") phase.current = "cleared";
  }, [text]);
  const cleared = phase.current === "cleared" || (phase.current === "fed" && text === "");

  return (
    <BrookMarkdownFromClient {...props} fallback={cleared ? undefined : props.fallback} client={client} />
  );
}

// The first mode holding a value wins: `stream`, then `content` / `children`. When
// neither does, the document is empty or was cleared. Stay in the mode that was
// showing it then: switching remounts with a new client, which would bring a
// retired `fallback` back, or drop the text of a stream that went null. Null means
// the props name neither mode.
function ownedMode(props: BrookMarkdownProps, last: "stream" | "content" | null) {
  if (props.stream != null) return "stream";
  if (props.content != null || props.children != null) return "content";
  const namesContent = "content" in props || "children" in props;
  if (!namesContent && !("stream" in props)) return null;
  return last ?? (namesContent ? "content" : "stream");
}

// Dispatch by rendering one of three SIBLING components (never a mode's hooks in a
// branch, which would violate the Rules of Hooks). `client` wins over the two modes
// that own theirs. A mode that is named but null is an empty document (a message
// whose text has not arrived yet), so only naming no mode at all is a usage error.
function BrookMarkdownImpl(props: BrookMarkdownProps) {
  const lastMode = useRef<"stream" | "content" | null>(null);
  const mode = props.client != null ? null : ownedMode(props, lastMode.current);
  useEffect(() => {
    lastMode.current = mode;
  }, [mode]);
  if (props.client != null) {
    return <BrookMarkdownFromClient {...(props as BrookMarkdownProps & { client: BrookClient })} />;
  }
  if (mode === "stream") return <BrookMarkdownFromStream {...props} />;
  if (mode === "content") return <BrookMarkdownFromContent {...props} />;
  throw new Error(
    "<BrookMarkdown>: nothing to render. Pass one of `content` (a markdown string, also accepted " +
      "as children), `stream` (a Response, ReadableStream or AsyncIterable<string>), or `client` " +
      "(a BrookClient you drive yourself).",
  );
}

export const BrookMarkdown = memo(BrookMarkdownImpl);

// Cap a single open block's child-memo map so a pathologically long streaming
// block can't grow it without bound. Each entry keys one top-level node; a few
// thousand covers any realistic block, and clearing on overflow just costs one
// full re-parse tick (correctness is unaffected).
const CHILD_MEMO_CAP = 4096;

interface Transforms {
  decorators?: Decorator[];
  urlTransform?: UrlTransform;
}

// The tags around the html of one keyed piece of a block, for `skipInside`.
const HEAD_CELL = ["th", "tr", "thead", "table"];
const BODY_CELL = ["td", "tr", "tbody", "table"];
const UL_ITEM = ["li", "ul"];
const OL_ITEM = ["li", "ol"];
const IN_BLOCKQUOTE = ["blockquote"];
const IN_ALERT = ["div"];

/** Convert a closed block's HTML to a React tree, memoized on html+components.
 *
 *  When `childMemo` is true (OPEN blocks only — closed blocks are already
 *  memo-skipped wholesale by `blocksEqual`), this additionally reuses the React
 *  nodes of top-level children whose HTML is unchanged across ticks, so a
 *  growing streaming block re-parses only its new trailing content instead of
 *  its whole html every patch. Opt-in via the `childMemo` prop; with it off the
 *  output and parse path are byte-identical to before. */
function SafeHtml({
  html,
  components,
  childMemo,
  decorators,
  urlTransform,
  ancestors,
}: {
  html: string;
  components: Components;
  childMemo?: boolean;
  /** Tags around `html` in its block, for `skipInside`. A module constant. */
  ancestors?: readonly string[];
} & Transforms) {
  // One map per mounted SafeHtml instance (i.e. per block.id, since blocks are
  // keyed in the list). Cleared when `components` OR the decorators/urlTransform
  // identity changes — a cached node was built under the old transforms and must
  // not leak across the swap.
  const memoRef = useRef<Map<string, ReactNode> | null>(null);
  const compRef = useRef<Components | null>(null);
  const decoRef = useRef<Decorator[] | undefined>(undefined);
  const urlRef = useRef<UrlTransform | undefined>(undefined);
  // `ReactElement` (not the global `JSX.Element`) so the source type-checks under
  // both @types/react 18 and 19 — React 19 removed the global `JSX` namespace,
  // and a consumer's `next build` type-checks this shipped source.
  return useMemo(() => {
    const opts = { decorators, urlTransform, ancestors };
    if (!childMemo) {
      // Free the map once a block closes (childMemo flips off) so a long doc
      // doesn't retain per-block caches after streaming finishes.
      memoRef.current = null;
      return htmlToReact(html, components, undefined, opts) as ReactElement;
    }
    if (
      memoRef.current === null ||
      compRef.current !== components ||
      decoRef.current !== decorators ||
      urlRef.current !== urlTransform
    ) {
      memoRef.current = new Map();
      compRef.current = components;
      decoRef.current = decorators;
      urlRef.current = urlTransform;
    }
    const map = memoRef.current;
    if (map.size > CHILD_MEMO_CAP) map.clear();
    return htmlToReact(html, components, map, opts) as ReactElement;
  }, [html, components, childMemo, decorators, urlTransform, ancestors]) as ReactElement;
}

/**
 * The OPEN generic block, applied INCREMENTALLY.
 *
 * The plain path re-sets the whole `dangerouslySetInnerHTML` on every patch, so
 * a block that streams to 20 KB writes megabytes of html and destroys any text
 * selection inside itself once per frame. This renders the same `<div>` but
 * hands its children to {@link useHtmlSplice}, which applies the wire's verified
 * `html_delta` — appending inside the chain of elements still open at the splice
 * point and touching nothing before it. See react-splice.ts for how React and
 * the effect share ownership of the node.
 */
function SplicedBlock({ className, block }: { className: string; block: Block }) {
  const host = useRef<HTMLDivElement | null>(null);
  const seedHtml = useHtmlSplice(host, block, true);
  return (
    <div
      className={className}
      ref={host}
      dangerouslySetInnerHTML={{ __html: seedHtml ?? block.html }}
    />
  );
}

// One `<li>` of the keyed list renderer. Memoized on its inner `html` (+ the
// sanitize/components identity) so React skips the item entirely when an earlier
// item's HTML is unchanged across a streaming patch — the whole point of the
// keyed path. Routes inner HTML through the SAME components-and-sanitize-aware
// path the whole-block renderer uses (never a raw innerHTML hole): `SafeHtml`
// (-> memoized `htmlToReact(html, components)`) when overrides are present, else
// `dangerouslySetInnerHTML` with the supplied sanitizer (matches the no-overrides
// fast path's byte-faithful innerHTML).
function KeyedListItemImpl({
  html,
  ordered,
  dir,
  components,
  sanitize,
  decorators,
  urlTransform,
}: {
  html: string;
  ordered: boolean;
  dir?: "auto";
  components?: Components;
  sanitize?: (html: string) => string;
} & Transforms) {
  const safe = sanitize ? sanitize(html) : html;
  if (components || decorators || urlTransform) {
    return (
      <li dir={dir}>
        <SafeHtml
          html={safe}
          components={components ?? NO_COMPONENTS}
          decorators={decorators}
          urlTransform={urlTransform}
          ancestors={ordered ? OL_ITEM : UL_ITEM}
        />
      </li>
    );
  }
  return <li dir={dir} dangerouslySetInnerHTML={{ __html: safe }} />;
}
const KeyedListItem = memo(KeyedListItemImpl);

// Keyed `<ul>`/`<ol>` renderer for an OPEN list when `blockData` is on. Stamps one
// memoized `<li key={i}>` per `items[i].html` so React reconciles only the items
// that changed since the last patch (typically just the growing tail), instead of
// re-parsing the entire list's HTML every tick via the whole-block path.
function KeyedList({
  className,
  ordered,
  start,
  dir,
  items,
  components,
  sanitize,
  decorators,
  urlTransform,
}: {
  className: string;
  ordered: boolean;
  start?: number;
  /** `dirAuto`: the tags carry `dir="auto"`, as they will once the list closes. */
  dir?: "auto";
  items: ListItemData[];
  components?: Components;
  sanitize?: (html: string) => string;
} & Transforms) {
  const children = items.map((it, i) => (
    <KeyedListItem
      key={i}
      html={it.html}
      ordered={ordered}
      dir={dir}
      components={components}
      sanitize={sanitize}
      decorators={decorators}
      urlTransform={urlTransform}
    />
  ));
  // `start` mirrors the `<ol start="N">` attribute the whole-block HTML carries
  // (omitted for 1, matching render_list); `<ul>` ignores it.
  const inner = ordered
    ? createElement("ol", start !== undefined && start !== 1 ? { dir, start } : { dir }, children)
    : createElement("ul", { dir }, children);
  return <div className={className}>{inner}</div>;
}

/**
 * Streaming-tail fast path for an OPEN Blockquote / Alert when `blockData` is on.
 * The container's wrapper is rendered once from `block.html`'s opening tag (its
 * `dir`/`class`/`data-alert`/`role` attrs are preserved exactly — these are the
 * only attributes the Rust renderer emits on these wrappers); the inner
 * sub-blocks come from `container.nested` and render KEYED, each through the same
 * `htmlToReact(html, components)` memo path as the rest of the renderer (so
 * component overrides and the sanitizer-hardened conversion still apply — NOT a
 * raw `dangerouslySetInnerHTML` hole). Because committed inner blocks have stable
 * HTML, only the open last child re-parses each tick instead of the whole wrapper.
 */
function KeyedContainer({
  block,
  nested,
  components,
  decorators,
  urlTransform,
}: {
  block: Block;
  nested: NestedBlock[];
  components: Components;
} & Transforms) {
  // The wrapper element (`blockquote` / `div`) and its attributes come straight
  // off the rendered opening tag, so the streamed wrapper is byte-faithful.
  const tagName = block.kind.type === "Alert" ? "div" : "blockquote";
  const attrs = useMemo(() => parseOpenTagAttrs(block.html), [block.html]);
  const shared = {
    components,
    decorators,
    urlTransform,
    ancestors: block.kind.type === "Alert" ? IN_ALERT : IN_BLOCKQUOTE,
  };
  const children: ReactElement[] = [];
  // Alerts keep their title `<p class="markdown-alert-title">…</p>` as the first
  // child (it is the wrapper, not a body sub-block, so it is not in `nested`).
  if (block.kind.type === "Alert") {
    const title = alertTitleHtml(block.html);
    if (title) {
      children.push(<SafeHtml key="title" html={title} {...shared} />);
    }
  }
  for (let i = 0; i < nested.length; i++) {
    children.push(<SafeHtml key={i} html={nested[i].html} {...shared} />);
  }
  return createElement(tagType(components, tagName), attrs, children);
}

// Attributes the Rust renderer emits on a blockquote / alert wrapper open tag.
// Whitelisted (not a generic HTML parser): only these names are forwarded, in
// their React prop form. `class`→`className`, everything else (`dir`,
// `data-alert`, `role`) passes through.
const CONTAINER_ATTR_RE = /([a-zA-Z][a-zA-Z0-9-]*)="([^"]*)"/g;
function parseOpenTagAttrs(html: string): Record<string, string> {
  const gt = html.indexOf(">");
  const open = gt < 0 ? html : html.slice(0, gt);
  const out: Record<string, string> = {};
  let m: RegExpExecArray | null;
  CONTAINER_ATTR_RE.lastIndex = 0;
  while ((m = CONTAINER_ATTR_RE.exec(open))) {
    const name = m[1].toLowerCase();
    if (name === "class") out.className = m[2];
    else if (name === "dir" || name === "role" || name.startsWith("data-")) out[name] = m[2];
  }
  return out;
}

// Extract an alert's title `<p class="markdown-alert-title"…>Title</p>` from the
// wrapper HTML so the keyed path keeps it as the first child (it is never in
// `nested`). Returns "" when not found (defensive — then only `nested` renders).
function alertTitleHtml(html: string): string {
  const m = html.match(/<p class="markdown-alert-title"[^>]*>.*?<\/p>/s);
  return m ? m[0] : "";
}

// A stable empty components map so the keyed-table cell path can call the
// memoized htmlToReact even when the caller passes no overrides (the table
// itself is still routed through the components-aware tokenizer — never raw
// innerHTML — so the 0.15.0 security hardening always applies).
const NO_COMPONENTS: Components = Object.freeze(Object.create(null));

/** What to render for a tag that a keyed path writes itself: the app's tag override
 *  if there is one, exactly as `htmlToReact` picks it for the settled block. */
const tagType = (components: Components, tag: string): ElementType => (components[tag] ?? tag) as ElementType;

// One table cell. `memo` + `useMemo` keep its parsed React tree stable across
// patches when its `html`/`components` are unchanged — so a committed row's
// cells never re-tokenize. Only the OPEN trailing row (whose cell html grows
// each tick) re-parses. Cells are routed through `htmlToReact` (NOT raw
// innerHTML) to preserve component overrides + the security hardening, and
// through `sanitize` first when supplied (parity with the innerHTML path).
const TableCellView = memo(function TableCellView({
  tag,
  html,
  align,
  scope,
  components,
  sanitize,
  decorators,
  urlTransform,
}: {
  tag: "th" | "td";
  html: string;
  align: Align;
  scope: boolean;
  components: Components;
  sanitize?: (html: string) => string;
} & Transforms) {
  const tree = useMemo(
    () =>
      htmlToReact(sanitize ? sanitize(html) : html, components, undefined, {
        decorators,
        urlTransform,
        ancestors: tag === "th" ? HEAD_CELL : BODY_CELL,
      }),
    [html, components, sanitize, decorators, urlTransform, tag],
  );
  // Absent, not `undefined`: an override that spreads its props after its own
  // defaults would have those defaults overwritten.
  const props: { scope?: string; style?: CSSProperties } = {};
  if (tag === "th" && scope) props.scope = "col";
  if (align) props.style = { textAlign: align };
  return createElement(tagType(components, tag), props, tree);
});

/**
 * Keyed table renderer for an OPEN table when `blockData` is on. Rows are keyed
 * by index, so React reconciles only the growing trailing row each patch — a
 * committed row keeps its identity (its `cell.html` is byte-stable) and its
 * cells skip re-tokenizing. Closed tables stay on the memo/fingerprint full-HTML
 * path (committed blocks are already free); this only buys the streaming tail.
 * Alignment comes from `data.aligns`; `dir="auto"` / `scope="col"` are recovered
 * from the block HTML so the streamed markup stays faithful to the closed form.
 */
function KeyedTable({
  data,
  html,
  components,
  sanitize,
  decorators,
  urlTransform,
}: {
  data: TableData;
  html: string;
  components?: Components;
  sanitize?: (html: string) => string;
} & Transforms) {
  const comps = components ?? NO_COMPONENTS;
  // Faithful wrapper attrs not carried in the data channel, sniffed from the
  // (trusted, core-emitted) HTML prefix so the open form matches the closed one.
  // Scope the sniffs to the stable header prefix: while a table streams, `html`
  // grows every patch, but everything up to </thead> is byte-stable once the
  // header commits — so these memos skip on every row-append tick instead of
  // re-scanning the whole growing table.
  const headerPrefix = useMemo(() => {
    const i = html.indexOf("</thead>");
    return i === -1 ? html : html.slice(0, i);
  }, [html]);
  const dir = useMemo(
    () => (headerPrefix.startsWith("<table dir=\"auto\"") ? "auto" : undefined),
    [headerPrefix],
  );
  const scope = useMemo(() => headerPrefix.includes("<th scope=\"col\""), [headerPrefix]);
  const aligns = data.aligns;
  const TableTag = tagType(comps, "table");
  const Thead = tagType(comps, "thead");
  const Tbody = tagType(comps, "tbody");
  const Tr = tagType(comps, "tr");
  return (
    <TableTag {...(dir ? { dir } : null)}>
      <Thead>
        <Tr>
          {data.headers.map((c, j) => (
            <TableCellView
              key={j}
              tag="th"
              html={c.html}
              align={aligns[j] ?? null}
              scope={scope}
              components={comps}
              sanitize={sanitize}
              decorators={decorators}
              urlTransform={urlTransform}
            />
          ))}
        </Tr>
      </Thead>
      {data.rows.length > 0 && (
        <Tbody>
          {data.rows.map((row, i) => (
            <Tr key={i}>
              {row.map((c, j) => (
                <TableCellView
                  key={j}
                  tag="td"
                  html={c.html}
                  align={aligns[j] ?? null}
                  scope={scope}
                  components={comps}
                  sanitize={sanitize}
                  decorators={decorators}
                  urlTransform={urlTransform}
                />
              ))}
            </Tr>
          ))}
        </Tbody>
      )}
    </TableTag>
  );
}

// Per-kind off-screen size estimate for `contain-intrinsic-size` — keeps the
// scrollbar stable while a block is layout-skipped. Wrong by 2× is fine; the
// `auto` keyword makes the browser remember the real size once rendered.
const INTRINSIC_PX: Record<string, number> = {
  Paragraph: 80, Heading: 44, CodeBlock: 300, MathBlock: 140, Mermaid: 220,
  List: 120, Blockquote: 100, Alert: 120, Table: 200, Rule: 24, Html: 80,
  Component: 120,
};

interface BlockViewProps {
  block: Block;
  components?: Components;
  virtualize?: boolean;
  sanitize?: (html: string) => string;
  childMemo?: boolean;
  streamingHighlight?: boolean | "wavefront" | "eager";
  /** @internal TEST-ONLY — see BrookMarkdownProps.__fullRebuild. */
  __fullRebuild?: boolean;
  onRenderMetrics?: RenderMetricsHook;
  decorators?: Decorator[];
  urlTransform?: UrlTransform;
  /** Diagnostic passthrough for the boundary; derived from `components`, so its
   *  identity is stable whenever `components` is. */
  componentKeys?: string[];
  onBlockError?: (error: Error, info: BlockErrorInfo) => void;
}

function BlockViewImpl(props: BlockViewProps) {
  const { block, virtualize, onRenderMetrics } = props;
  // Render-churn probe (only when a hook is wired — refs are cheap, but the
  // measurement + hook call below are guarded so the no-hook path is untouched).
  // Reaching this body at all means React did NOT memo-skip, so a committed
  // block fires exactly once and the streaming tail fires per patch — by design.
  const metricsRef = useRef<{ renderCount: number; toggle: number; speculative: boolean } | null>(
    onRenderMetrics ? { renderCount: 0, toggle: 0, speculative: block.speculative } : null,
  );
  const hasPerf = typeof performance !== "undefined";
  const t0 = onRenderMetrics && hasPerf ? performance.now() : 0;

  const content = renderBlockContent(props);

  if (onRenderMetrics) {
    // Lazily init if the hook was added after mount (initial useRef value only
    // applies on first render).
    const m = (metricsRef.current ??= { renderCount: 0, toggle: 0, speculative: block.speculative });
    m.renderCount++;
    if (m.speculative !== block.speculative) {
      m.toggle++;
      m.speculative = block.speculative;
    }
    onRenderMetrics(block.id, {
      renderCount: m.renderCount,
      speculativeToggleCount: m.toggle,
      lastRenderMs: hasPerf ? performance.now() - t0 : 0,
      kind: block.kind.type,
    });
  }
  // Virtualize only *closed* blocks: the streaming tail (open/speculative) is
  // where the user looks and where heights change fastest — deferring it there
  // causes flicker. A uniform wrapper covers every kind, including dedicated
  // renderers and block-kind overrides.
  if (virtualize && !block.open && !block.speculative) {
    const px = INTRINSIC_PX[block.kind.type] ?? 120;
    return (
      <div style={{ contentVisibility: "auto", containIntrinsicSize: `auto ${px}px` } as CSSProperties}>
        {content}
      </div>
    );
  }
  return content;
}

function renderBlockContent({
  block,
  components,
  sanitize,
  childMemo,
  streamingHighlight,
  __fullRebuild,
  decorators,
  urlTransform,
}: {
  block: Block;
  components?: Components;
  sanitize?: (html: string) => string;
  childMemo?: boolean;
  streamingHighlight?: boolean | "wavefront" | "eager";
  __fullRebuild?: boolean;
  decorators?: Decorator[];
  urlTransform?: UrlTransform;
}) {
  const kind = block?.kind?.type;
  if (kind === undefined) return null;
  // Decorators / urlTransform run on the post-parse node tree, so a block that
  // uses either must take the walk path (htmlToReact via SafeHtml). The keyed
  // table/list/container paths below apply them per cell, item or sub-block, so a
  // settled one is not walked again on every patch.
  const hasInlineTransforms = !!decorators || !!urlTransform;

  // Block-kind override replaces the entire renderer for this block. A
  // `Component` block also dispatches on its tag name, so `components.Thinking`
  // (the specific tag) wins over `components.Component` (the generic fallback).
  if (components) {
    if (kind === "Component") {
      const tag = (block.kind.data as { tag?: string } | undefined)?.tag;
      const override = (tag && components[tag]) || components.Component;
      if (override) {
        return createElement(override, blockKindProps(block, components, { decorators, urlTransform }));
      }
    }
    const blockOverride = components[kind];
    if (blockOverride) {
      return createElement(blockOverride, blockKindProps(block, components, { decorators, urlTransform }));
    }
  }

  // Dedicated renderers for code / math / mermaid. Code blocks fall through to
  // the generic (override-aware) path if the user supplied a pre/code override.
  switch (kind) {
    case "CodeBlock": {
      const wantsCodeOverride = !!components && (!!components.pre || !!components.code);
      if (!wantsCodeOverride) {
        // Hand the renderer the structured decoded source when `blockData` is on
        // — it is the same string `decodeText(html)` would rebuild, so the
        // renderer skips a whole-body regex + five entity replaces per block.
        const source = (block.kind.data as { code?: string } | undefined)?.code;
        return (
          <CodeBlock
            html={block.html}
            open={block.open}
            code={typeof source === "string" ? source : undefined}
            streamingHighlight={streamingHighlight}
            block={block}
            __fullRebuild={__fullRebuild}
          />
        );
      }
      break; // fall through to generic override-aware rendering
    }
    case "MathBlock":
      return <MathBlock html={block.html} open={block.open} />;
    case "Mermaid":
      return <Mermaid html={block.html} open={block.open} />;
  }

  const className =
    "brook-block brook-block-" +
    kind.toLowerCase() +
    (block.open ? " brook-open" : "") +
    (block.speculative ? " brook-speculative" : "");

  // Keyed table for the streaming tail: when `blockData` is on and a Table block
  // is OPEN, render keyed rows so React reconciles only the growing trailing row
  // — a committed row's `cell.html` is byte-stable, so its memoized cells skip
  // re-tokenizing instead of the whole table re-parsing every patch. Closed
  // tables stay on the memo/full-HTML path below (committed blocks are already
  // free). Falls through when the data channel is absent (blockData off).
  if (kind === "Table" && block.open) {
    const data = block.kind.data as TableData | undefined;
    if (data && Array.isArray(data.rows)) {
      return (
        <div className={className}>
          <KeyedTable
            data={data}
            html={block.html}
            components={components}
            sanitize={sanitize}
            decorators={decorators}
            urlTransform={urlTransform}
          />
        </div>
      );
    }
  }

  // Keyed list renderer (opt-in: only fires when `blockData` is on, so
  // `kind.data.items` carries the per-item inner HTML). While a list is OPEN it
  // gets a fresh block ref every patch, so the whole-block path below re-parses
  // the entire `<ul>`/`<ol>` HTML every tick. Stamping one memoized `<li key={i}>`
  // per item instead lets React reuse the unchanged items and re-render only the
  // tail item that actually grew. Closed lists fall through (committed = free).
  // Skipped when a tag-level `ul`/`ol`/`li` override is present so those keep
  // controlling the wrappers via the whole-block path.
  if (block.open && kind === "List") {
    const ld = block.kind.data as ListData | undefined;
    const items = ld?.items;
    const tagOverride =
      !!components && (!!components.ul || !!components.ol || !!components.li);
    if (Array.isArray(items) && items.length > 0 && !tagOverride) {
      return (
        <KeyedList
          className={className}
          ordered={!!ld?.ordered}
          start={ld?.start}
          dir={/^<[a-z]+ dir="auto"/.test(block.html) ? "auto" : undefined}
          items={items}
          components={components}
          sanitize={sanitize}
          decorators={decorators}
          urlTransform={urlTransform}
        />
      );
    }
  }

  // Streaming-tail keyed path for an OPEN Blockquote / Alert with structured
  // `nested` data (blockData on): render one keyed child per inner sub-block, so
  // only the open last child re-parses each tick instead of the whole wrapper.
  //
  // This sits HERE — beside the keyed list/table paths, before the components
  // branch — rather than inside it. It used to live inside `if (components ||
  // hasInlineTransforms)` and additionally test `components &&`, which meant a
  // default-configured stream never reached it at all: a blockquote fell to the
  // whole-html path and its splice, measured at 9.2× final markup at 5 KB
  // growing to 22.6× at 20 KB — quadratic, and the last such writer left. The
  // `components` condition was incidental (it satisfied KeyedContainer's
  // required prop from a branch that already had a map in hand), not a
  // correctness requirement: the commit that added this path gated it on
  // "block.open and nested present and no sanitize hook", and its DOM twin
  // (`renderKeyedContainer`) has never required overrides. With no overrides the
  // children route through `htmlToReact` under the stable empty map — exactly
  // what the keyed TABLE path has always done by default.
  //
  // Still off for: a `sanitize` hook (it must run over the full wrapper string)
  // and closed blocks (stable html, already memo-skipped wholesale).
  //
  // NOT gated on `__fullRebuild`. That flag turns off incremental APPLICATION
  // (the frozen/tail code mirror, the delta splice) so a reference tree renders
  // the same markup the slow way; it is not a renderer switch. Gating this on it
  // would make the reference build a DIFFERENT tree — the whole-html one, which
  // keeps the inter-block `\n` text nodes between a container's children that
  // every keyed container path (this one and dom.ts's, since the day both landed)
  // omits. The fuzz would then report that long-standing whitespace difference as
  // a splice bug on every commit. Convergence is still checked where it is
  // meaningful: at settle the block closes, both trees take the whole-html path,
  // and the one-shot comparison must be byte-identical.
  if (block.open && !sanitize && (kind === "Blockquote" || kind === "Alert")) {
    const nested = (block.kind.data as { nested?: NestedBlock[] } | undefined)?.nested;
    if (Array.isArray(nested)) {
      return (
        <div className={className}>
          <KeyedContainer
            block={block}
            nested={nested}
            components={components ?? NO_COMPONENTS}
            decorators={decorators}
            urlTransform={urlTransform}
          />
        </div>
      );
    }
  }

  // Tag-level / inline overrides apply to OPEN and speculative blocks too, not
  // just settled ones: the streaming tail's HTML is always well-formed (the
  // parser speculatively closes it), so a design-system renderer (Tailwind
  // classes on p/ul/li, inline <a>/<code> overrides) stays styled mid-stream
  // instead of only after a block commits. A supplied `sanitize` runs FIRST
  // (same as the innerHTML path below), so overrides compose with sanitization on
  // every block — closing the gap where a component-rendered block previously
  // bypassed the user sanitizer. The no-`components` fast path is untouched
  // (byte-identical innerHTML).
  if (components || hasInlineTransforms) {
    const safe = sanitize ? sanitize(block.html) : block.html;
    return (
      <div className={className}>
        {/* Child-memo only pays off on the OPEN tail (closed blocks are already
            wholesale memo-skipped by blocksEqual); gate it on block.open so a
            closed block frees its per-block map and parses in one pass. The
            components map may be absent (decorators-only) — pass the stable
            frozen empty map so SafeHtml's identity checks don't churn. */}
        <SafeHtml
          html={safe}
          components={components ?? NO_COMPONENTS}
          childMemo={childMemo && block.open}
          decorators={decorators}
          urlTransform={urlTransform}
        />
      </div>
    );
  }

  // The streaming tail applies its patch incrementally instead of re-setting the
  // whole innerHTML each time (see SplicedBlock). A `sanitize` hook opts out:
  // the node then mirrors the SANITIZER's output, which the wire's offsets no
  // longer index. A CLOSED block never changes again, so it stays on the plain
  // path — and that swap is exactly how the node is handed back to React.
  if (block.open && !sanitize && !__fullRebuild) {
    return <SplicedBlock className={className} block={block} />;
  }
  return (
    <div
      className={className}
      dangerouslySetInnerHTML={{ __html: sanitize ? sanitize(block.html) : block.html }}
    />
  );
}

// A block is the same render when its identity, HTML, open-state, and the
// active components map are all unchanged. Exported for tests: this predicate
// is what stops a committed block from re-rendering (and thus re-parsing) on
// every streaming patch.
export function blocksEqual(
  prev: BlockViewProps,
  next: BlockViewProps,
): boolean {
  // A comparator that throws surfaces as a render crash with none of our
  // components in the stack — the hardest possible thing to diagnose. If either
  // side is missing, report "not equal" and let BlockViewImpl's own guard (and
  // the boundary above it) deal with it.
  if (prev.block == null || next.block == null) return prev.block === next.block;
  return (
    prev.block.id === next.block.id &&
    prev.block.html === next.block.html &&
    prev.block.open === next.block.open &&
    prev.block.speculative === next.block.speculative &&
    prev.components === next.components &&
    prev.virtualize === next.virtualize &&
    prev.sanitize === next.sanitize &&
    prev.childMemo === next.childMemo &&
    prev.streamingHighlight === next.streamingHighlight &&
    prev.__fullRebuild === next.__fullRebuild &&
    prev.onRenderMetrics === next.onRenderMetrics &&
    // Identity compare: an unstable decorators/urlTransform (fresh each render)
    // busts the memo so every committed block re-decorates — the O(n²) footgun
    // the dev warning calls out. A hoisted/memoized value keeps the memo holding.
    prev.decorators === next.decorators &&
    prev.urlTransform === next.urlTransform &&
    // Same identity rule as onRenderMetrics: an inline `onBlockError={() => …}`
    // is a fresh closure per render and would re-render every block on every
    // patch. Hoist or memoize it (documented alongside the other hooks).
    prev.onBlockError === next.onBlockError &&
    prev.componentKeys === next.componentKeys
  );
}

// Instrumentation: how many times a per-block boundary has rendered. The
// boundary sits inside `memo`, so a committed block must not re-render one when
// the streaming tail patches — this counter is what the linearity test asserts
// on. Same pattern (and same negligible prod cost) as html-to-react's
// `getParseCount`.
let boundaryRenders = 0;
export function __getBoundaryRenders(): number {
  return boundaryRenders;
}
export function __resetBoundaryRenders(): void {
  boundaryRenders = 0;
}

/**
 * The memoized unit: boundary + block body.
 *
 * The boundary sits INSIDE `memo` on purpose. Outside it, the class would
 * re-render for every block on every patch — O(n) work per patch, O(n^2) over a
 * stream — because a parent render always rebuilds its children's elements. In
 * here it is covered by `blocksEqual`, so a committed block skips the boundary
 * and the body alike, exactly as before containment existed. The cost of
 * containment is one extra element per ACTUAL render, i.e. the streaming tail.
 */
function BlockViewOuter(props: BlockViewProps) {
  const { block, componentKeys, onBlockError } = props;
  return (
    <BlockBoundary
      blockId={block.id}
      kind={block.kind.type}
      html={block.html}
      componentKeys={componentKeys ?? EMPTY_KEYS}
      onBlockError={onBlockError}
    >
      <BlockViewImpl {...props} />
    </BlockBoundary>
  );
}

const BlockView = memo(BlockViewOuter, blocksEqual);

/**
 * Per-block error containment.
 *
 * React unmounts the WHOLE tree on an uncaught render error, so before this a
 * single throwing `components` override blanked the entire document. Each block
 * gets its own boundary instead: the failure costs that one block, the rest of
 * the stream keeps rendering, and the next patch retries it (a new `html` resets
 * the boundary, so a transient streaming-tail failure self-heals once the block
 * settles).
 *
 * Deliberately a class component — `getDerivedStateFromError` has no hook form.
 * It renders `children` untouched on the happy path, so it costs one extra
 * element per block and nothing else.
 */
interface BlockBoundaryProps {
  blockId: number;
  kind: string;
  html: string;
  componentKeys: string[];
  onBlockError?: (error: Error, info: BlockErrorInfo) => void;
  children: ReactNode;
}
interface BlockBoundaryState {
  /** True while this block is being skipped. */
  caught: boolean;
  /** The `html` that threw. Cleared once a later patch changes it, so the block
   *  is retried instead of left permanently blank. */
  failedHtml: string | null;
}
class BlockBoundary extends Component<BlockBoundaryProps, BlockBoundaryState> {
  state: BlockBoundaryState = { caught: false, failedHtml: null };

  static getDerivedStateFromError(): Partial<BlockBoundaryState> {
    return { caught: true };
  }

  /** Retry once the block's HTML moves on. A streaming-tail failure — a
   *  speculatively-closed tag, a prop that is only transiently absent — then
   *  heals itself when the block settles, instead of leaving a hole for the rest
   *  of the session. */
  static getDerivedStateFromProps(
    props: BlockBoundaryProps,
    state: BlockBoundaryState,
  ): Partial<BlockBoundaryState> | null {
    if (state.caught && state.failedHtml !== null && state.failedHtml !== props.html) {
      return { caught: false, failedHtml: null };
    }
    return null;
  }

  componentDidCatch(error: Error) {
    const info: BlockErrorInfo = {
      blockId: this.props.blockId,
      kind: this.props.kind,
      componentKeys: this.props.componentKeys,
      html: this.props.html.slice(0, 200),
    };
    this.setState({ failedHtml: this.props.html });
    if (this.props.onBlockError) {
      this.props.onBlockError(error, info);
      return;
    }
    // Production keeps everything ACTIONABLE — id, kind, the override keys and the
    // HTML excerpt are what identify the culprit — but the explanation of WHY it
    // usually happens is dev-only prose, and the gate has to sit here (not inside
    // a helper) or bundlers cannot fold the string away. See src/warn.ts.
    let hint = "";
    try {
      if (process.env.NODE_ENV !== "production") {
        hint =
          ` This is almost always a \`components\` override throwing. If it is registered ` +
          `for a block-kind or component-tag key, note that the SAME key is also dispatched ` +
          `for a matching element nested inside a block's HTML — that call gets attributes + ` +
          `children only, with no \`block\` prop. Guard with ` +
          `\`if (!block) return <>{children}</>\`.`;
      }
    } catch {} // no `process`: see warn.ts
    // eslint-disable-next-line no-console
    console.error(
      `brookmd: block ${info.blockId} (${info.kind}) failed to render and was skipped.${hint}`,
      { componentKeys: info.componentKeys, html: info.html },
      error,
    );
  }

  render(): ReactNode {
    boundaryRenders++;
    return this.state.caught ? null : this.props.children;
  }
}
