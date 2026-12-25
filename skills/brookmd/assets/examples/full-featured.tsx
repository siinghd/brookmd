/**
 * Everything at once: hoisted overrides for both prop contracts, a Shiki
 * CodeBlock, KaTeX and Mermaid through `brookmd/enhance`, a table built from `blockData`,
 * decorators, `urlTransform`, `onLinkClick`, a DOMPurify `sanitize`, the opt-in
 * streaming caret, `stickToBottom` and `virtualize`.
 *
 * Every non-primitive prop below is defined at MODULE scope. That is the single
 * most important thing in this file: a fresh `components` / `decorators` /
 * `urlTransform` / `sanitize` identity on each render busts the per-block memo,
 * so every committed block re-renders on every patch (O(n^2) over a stream).
 */
import { memo, useEffect, useState, type ReactNode } from "react";
import { katexEnhancer, mermaidEnhancer, toCsv } from "brookmd/enhance";
import { Enhance } from "brookmd/enhance/react";
import { BrookMarkdown, chatDefaults, createUrlPolicy } from "brookmd/react";
import { safeUrl, wrapLink } from "brookmd/html-to-react";
import type {
  BlockComponentProps,
  Components,
  Decorator,
  ParserConfig,
  UrlTransform,
} from "brookmd";
import DOMPurify from "dompurify";
import katex from "katex";
import { codeToHtml } from "shiki";

/* ── config ──────────────────────────────────────────────────────────────── */

const CONFIG: ParserConfig = { ...chatDefaults, gfmFootnotes: true, componentTags: ["Thinking"] };

// They draw each formula and diagram once, when its block has closed.
const ENHANCERS = [katexEnhancer(katex), mermaidEnhancer(() => import("mermaid"))];

/* ── block-contract overrides (BlockComponentProps) ──────────────────────── */

/**
 * Shiki is async, so it can only run on a CLOSED block. While `open`, render
 * `props.text` (the decoded source, populated even mid-stream) as plain text —
 * never call an async highlighter per patch.
 */
const CodeBlock = memo(function CodeBlock(props: BlockComponentProps) {
  const { text = "", language = "text", open } = props;
  const [html, setHtml] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setHtml(null);
      return;
    }
    let live = true;
    codeToHtml(text, { lang: language, theme: "github-dark" }).then(
      (out) => {
        if (live) setHtml(out);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [text, language, open]);

  if (html) return <div className="shiki-wrap" dangerouslySetInnerHTML={{ __html: html }} />;
  return (
    <pre className="shiki-plain" data-lang={language}>
      <code>{text}</code>
    </pre>
  );
});

/**
 * A `Table` override driven entirely by `props.table` (`blockData: true`). It is
 * invoked on OPEN blocks too, so keep only UI state in React and DERIVE the rows
 * — the table keeps growing as rows stream in.
 */
const Table = memo(function Table(props: BlockComponentProps) {
  const table = props.table;
  const [copied, setCopied] = useState(false);

  // Guard: `blockData` may be off, or an open table may arrive before its data
  // is populated. Fall back to the block HTML rather than crashing.
  if (!table) {
    return <div dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(props.html) }} />;
  }

  const copy = () => {
    // `text` is the plain text of a cell, `html` is what it shows.
    const rows = [table.headers, ...table.rows].map((row) => row.map((cell) => cell.text));
    navigator.clipboard?.writeText(toCsv(rows)).then(
      () => setCopied(true),
      () => {},
    );
  };

  return (
    <div className="table-wrap">
      <button type="button" onClick={copy}>
        {copied ? "Copied" : "Copy CSV"}
      </button>
      <table>
        <thead>
          <tr>
            {table.headers.map((h, i) => (
              <th key={i} style={{ textAlign: table.aligns[i] ?? undefined }}>
                <span dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(h.html) }} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, r) => (
            <tr key={r}>
              {row.map((c, i) => (
                <td
                  key={i}
                  style={{ textAlign: table.aligns[i] ?? undefined }}
                  dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(c.html) }}
                />
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
});

/* ── tag-contract overrides (attributes + children, NO `block` prop) ─────── */

type TagProps = { children?: unknown; [attr: string]: unknown };

/** Lazy, non-shifting images. Element path: there is no `props.block` here. */
function Img(props: TagProps) {
  return (
    <img
      {...(props as Record<string, never>)}
      loading="lazy"
      decoding="async"
      style={{ maxWidth: "100%", height: "auto" }}
    />
  );
}

/** A `Thinking` tag can be matched by BOTH dispatchers — guard on `block`. */
function Thinking(props: Partial<BlockComponentProps> & TagProps) {
  const kids = props.children as ReactNode;
  if (!props.block) return <span className="thinking-inline">{kids}</span>;
  return <details className="thinking-block">{kids}</details>;
}

const COMPONENTS: Components = {
  CodeBlock,
  Table,
  img: Img,
  Thinking,
};

/* ── decorators / urlTransform / sanitize ────────────────────────────────── */

/**
 * Decorator output is TRUSTED — it does NOT pass through brookmd's attribute
 * sanitizer. Route every href through `safeUrl` (or use `wrapLink`, which does).
 */
const DECORATORS: Decorator[] = [
  {
    match: /\$[A-Z]{1,5}\b/g,
    replace: (text) => wrapLink(text, { href: `/ticker/${text.slice(1)}`, class: "ticker" }),
    skipInside: ["a", "code", "pre", "kbd", "math"],
  },
];

const sameOriginOnly = createUrlPolicy();
/** Output is re-sanitized (`safeUrl(transform(safeUrl(v)))`), so it can't smuggle a scheme. */
const URL_TRANSFORM: UrlTransform = (url, ctx) => {
  // Remote images go through your proxy. `//host/x.png` is remote too.
  if (ctx.attr === "src" && /^(https?:)?\/\//i.test(url)) {
    return `/img-proxy?u=${encodeURIComponent(url.replace(/^\/\//, "https://"))}`;
  }
  // The policy judges what is left, such as `srcset`.
  return sameOriginOnly(url, ctx);
};

/** Applied to every block's HTML before injection — INCLUDING the open tail. */
const sanitize = (html: string) => DOMPurify.sanitize(html);

/* ── the component ───────────────────────────────────────────────────────── */

export function RichAnswer({ stream }: { stream: AsyncIterable<string> }) {
  return (
    <div style={{ overflowY: "auto", scrollSnapType: "y proximity", height: "100%" }}>
      <Enhance with={ENHANCERS}>
        <BrookMarkdown
          stream={stream}
          config={CONFIG}
          components={COMPONENTS}
          decorators={DECORATORS}
          urlTransform={URL_TRANSFORM}
          sanitize={sanitize}
          // Blinking caret at the end of the open block (opt-in, from styles.css).
          className="brook-caret"
          stickToBottom
          // content-visibility:auto on CLOSED blocks — for very long documents.
          virtualize
          role="log"
          aria-live="polite"
          onLinkClick={(event, link) => {
            // One delegated listener on the `.brook-md` root. Streaming links with
            // no href yet (`<a data-brook-pending>`) never reach here.
            if (!/^https:\/\/(docs\.)?example\.com\//.test(safeUrl(link.href))) {
              event.preventDefault();
              showInterstitial(link.href, link.text);
            }
          }}
          onBlockError={(err, info) => console.error("block failed", info.kind, err)}
          onError={(err) => console.error(err)}
        />
      </Enhance>
    </div>
  );
}

declare function showInterstitial(href: string, label: string): void;
