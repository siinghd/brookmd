import { htmlToReact } from "./html-to-react";
import type { Decorator, UrlTransform } from "./types-core";
import { isTransformedUrlAttr, transformUrlAttr } from "./url-attrs";
import type { Block, BlockComponentProps, Components, HeadingData, NestedBlock, TableData } from "./types";

// The React prop contract for block-kind overrides, shared by the client renderer
// (react.tsx) and the server one (server-react.tsx). It is its own module so the
// server renderer never imports react.tsx: that file is a client module, and its
// hooks and class component do not exist in React's `react-server` build. Keep
// hooks and classes out of here and out of everything it imports.
//
// Not the same as ./block-props.ts, the framework-neutral twin: this one also
// renames attributes for React and supplies `children`.

function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

/**
 * Decoded source text inside `<pre><code>…</code></pre>`.
 *
 * Located by INDEX rather than by matching
 * `/<pre><code[^>]*>([\s\S]*?)<\/code><\/pre>/` — the same three landmarks, in
 * the same order, taking the same first match, so the same bytes — with the
 * entity chain skipped when the body holds no `&`. An OPEN fence decodes its
 * whole body on every patch, so both the regex and the five unconditional
 * passes were per-patch costs proportional to the block.
 */
export function decodeCodeText(html: string): string {
  const open = html.indexOf("<pre><code");
  if (open < 0) return "";
  const start = html.indexOf(">", open + 10);
  if (start < 0) return "";
  const end = html.indexOf("</code></pre>", start + 1);
  if (end < 0) return "";
  const body = html.slice(start + 1, end);
  return body.indexOf("&") < 0 ? body : decodeEntities(body);
}

/**
 * The LaTeX source for a MathBlock. Display math (`$$…$$` / `\[…\]`) renders as
 * `<div class="math math-display">…</div>`; a fenced ```math block renders as
 * `<pre><code>…</code></pre>`. Either way the body is the HTML-escaped LaTeX —
 * decode it back so a `components.MathBlock` override gets the raw source.
 */
function decodeMathText(html: string): string {
  const d = html.match(/<div class="math math-display">([\s\S]*?)<\/div>/);
  if (d) return decodeEntities(d[1]);
  return decodeCodeText(html);
}

/**
 * Props for a block-kind (or block component-tag) override. `transforms` are
 * applied to the pre-parsed `children` and the URLs in `attrs`, which would
 * otherwise show an override the untransformed links and text the rest of the
 * document has had rewritten. The `html` / `block.html` strings are always the parser's own output.
 */
export function blockKindProps(
  block: Block,
  components?: Components,
  transforms?: { decorators?: Decorator[]; urlTransform?: UrlTransform },
): BlockComponentProps {
  const props: BlockComponentProps = {
    block,
    html: block.html,
    open: block.open,
    speculative: block.speculative,
  };
  const data = block.kind.data as
    | { lang?: string | null; meta?: string; code?: string; latex?: string; start?: number; ordered?: boolean; items?: { html: string }[]; tag?: string; attrs?: [string, string][] }
    | undefined;
  if (block.kind.type === "CodeBlock") {
    // Prefer the structured `code` (present when blockData is on) over the HTML
    // regex — the lossless decoded source. Fall back to the regex when off.
    props.text = data?.code ?? decodeCodeText(block.html);
    props.language = data?.lang ?? "";
    // Info-string META (past the language word) — always-on like `lang`, and
    // DATA-only: it has no HTML representation to fall back to.
    if (typeof data?.meta === "string") props.meta = data.meta;
    if (typeof data?.code === "string") {
      props.code = { lang: data.lang ?? null, meta: data.meta, code: data.code };
    }
  } else if (block.kind.type === "MathBlock") {
    props.text = data?.latex ?? decodeMathText(block.html);
    if (typeof data?.latex === "string") {
      props.math = { latex: data.latex };
    }
  } else if (block.kind.type === "List") {
    if (data && typeof data.start === "number") {
      props.list = { ordered: !!data.ordered, start: data.start, items: data.items };
    }
  } else if (block.kind.type === "Component") {
    props.tag = data?.tag ?? "";
    // React-form attribute names, so `{...attrs}` spreads cleanly onto an element
    // (HTML `class`/`for` → React `className`/`htmlFor`).
    props.attrs = reactAttrs(data?.attrs ?? [], props.tag, transforms?.urlTransform);
    // An override replaces the `<tag>` wrapper, so it gets the *inner* HTML
    // (markdown already rendered) rather than the full wrapped block.
    props.html = componentInnerHtml(block.html, props.tag);
    // Convenience: the inner markdown pre-parsed to a React tree (with nested
    // tag/inline-component overrides applied). Render `{children}` directly
    // instead of dangerouslySetInnerHTML-ing `html` — the easy, correct path.
    props.children = htmlToReact(props.html, components ?? {}, undefined, transforms);
  } else if (block.kind.type === "Table") {
    // Pure structured data (present only when `blockData` is on) — unlike
    // `attrs` there is no React/DOM name-form divergence, so this is the same
    // line as block-props.ts's branch.
    props.table = block.kind.data as TableData | undefined;
  } else if (block.kind.type === "Heading") {
    // When `blockData` is on, `kind.data` is `{ level, text, id }`; off, it is the
    // bare level `number`. Surface the rich object only (mirrors block-props.ts).
    if (typeof block.kind.data === "object" && block.kind.data !== null) {
      props.heading = block.kind.data as HeadingData;
    }
  } else if (block.kind.type === "Blockquote" || block.kind.type === "Alert") {
    // When `blockData` is on, a Blockquote's `kind.data` is `{ nested }` and an
    // Alert's is `{ kind, nested }`. Surface the keyed `nested` sub-blocks (the
    // array, not the bare html) only when present.
    const cd = block.kind.data as { nested?: NestedBlock[] } | undefined;
    if (cd && Array.isArray(cd.nested)) {
      props.container = { nested: cd.nested };
    }
  }
  return props;
}

// Prototype-free so a key like `constructor`/`hasOwnProperty` returns undefined
// (and the `?? k` fallback fires) instead of an inherited Object.prototype member.
const REACT_ATTR_NAME: Record<string, string> = Object.assign(Object.create(null), {
  class: "className",
  for: "htmlFor",
});

// React-meaningful prop names that must never survive into a user override's
// attrs object (dangerouslySetInnerHTML crashes the render tree; ref/key/etc.
// inject internals). Mirrors html-to-react's PROP_DENY.
const ATTR_DENY = new Set([
  "dangerouslysetinnerhtml", "ref", "key", "defaultvalue", "defaultchecked",
  "suppresshydrationwarning", "suppresscontenteditablewarning",
]);

// Forward only plain HTML attribute identifiers (the REACT_ATTR_NAME renames
// pass too), so weird casings / `__proto__` / `constructor` never reach a prop.
const SAFE_ATTR_NAME = /^[a-z][a-z0-9-]*$/i;

/** Convert sanitized HTML attribute pairs into a React-spreadable object,
 *  renaming the two names React requires (`class`→`className`, `for`→`htmlFor`).
 *  Other names (including `data-*` / `aria-*`) pass through unchanged. Drops
 *  inline event handlers and React-meaningful/unsafe names as defense-in-depth
 *  (the Rust `sanitize_attrs` is the primary gate; this keeps the React layer
 *  safe on its own when attrs are handed to user override components). */
function reactAttrs(
  pairs: [string, string][],
  tag: string,
  urlTransform: UrlTransform | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of pairs) {
    const lower = k.toLowerCase();
    if (lower.startsWith("on")) continue;
    if (ATTR_DENY.has(lower)) continue;
    if (!(lower in REACT_ATTR_NAME) && !SAFE_ATTR_NAME.test(k)) continue;
    let value: string | null = v;
    if (urlTransform && isTransformedUrlAttr(tag.toLowerCase(), lower)) {
      // As in htmlToReact: a blocked URL is an absent prop, not an empty one.
      value = transformUrlAttr(tag.toLowerCase(), lower, v, urlTransform);
      if (value === null || (value === "" && lower !== "href")) continue;
    }
    out[REACT_ATTR_NAME[lower] ?? k] = value;
  }
  return out;
}

/** Strip the `<tag …>` open and trailing `</tag>` from a component block's HTML,
 *  leaving the inner (already-rendered markdown) HTML. Handles open (unclosed)
 *  blocks, where there is no close tag yet. */
function componentInnerHtml(html: string, tag: string): string {
  const gt = html.indexOf(">");
  if (gt < 0) return "";
  let inner = html.slice(gt + 1);
  const close = `</${tag}>`;
  if (inner.endsWith(close)) inner = inner.slice(0, -close.length);
  return inner.replace(/^\n/, "").replace(/\n$/, "");
}
