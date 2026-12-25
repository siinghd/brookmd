import { createElement, type ReactNode } from "react";
import { blockKindProps } from "./block-kind-props";
import { htmlToReact } from "./html-to-react";
import { CodeBlockStatic } from "./renderers/CodeBlockStatic";
import { parseToBlocks } from "./server";
import type { Block, Components, ParserConfig } from "./types";
import type { Decorator, UrlTransform } from "./types-core";

/**
 * React server / static rendering for brookmd — the **React-requiring** half of
 * `brookmd/server`, split into its own subpath (`brookmd/server/react`) so the
 * core `brookmd/server` entry (`initBrook` / `renderToString` / `parseToBlocks`)
 * stays importable with no `react` installed.
 *
 * Requires {@link initBrook} (or `initBrookSync`) from `brookmd/server` to have run
 * before rendering.
 *
 * ```tsx
 * import { initBrook } from "brookmd/server";
 * import { BrookMarkdownStatic } from "brookmd/server/react";
 * await initBrook();
 * // <BrookMarkdownStatic content={markdown} />  (RSC / SSR / static)
 * ```
 */

interface Transforms {
  decorators?: Decorator[];
  urlTransform?: UrlTransform;
}

// Hookless block renderer (RSC-safe): mirrors the client renderer's dispatch
// (block-kind overrides, a Component block dispatched by tag, tag-level overrides
// via htmlToReact, the highlighted code block) but uses no hooks and skips the
// math / Mermaid slots, which exist for a client-side typesetter. Kept in step
// with react.tsx's renderBlockContent.
function renderStaticBlock(block: Block, components: Components | undefined, transforms: Transforms | undefined): ReactNode {
  // Parity with the client renderer's guard. No error boundary here on purpose:
  // RSC forbids class components, and `renderToString` does not run boundaries
  // anyway — so the client path is where containment lives.
  const kind = block?.kind?.type;
  if (kind === undefined) return null;
  if (components) {
    if (kind === "Component") {
      const tag = (block.kind.data as { tag?: string } | undefined)?.tag;
      const override = (tag && components[tag]) || components.Component;
      if (override) return createElement(override, { key: block.id, ...blockKindProps(block, components, transforms) });
    }
    const blockOverride = components[kind];
    if (blockOverride) return createElement(blockOverride, { key: block.id, ...blockKindProps(block, components, transforms) });
  }
  // A `pre` / `code` tag override takes the generic path, as on the client.
  if (kind === "CodeBlock" && !components?.pre && !components?.code) {
    const code = (block.kind.data as { code?: string } | undefined)?.code;
    return createElement(CodeBlockStatic, { key: block.id, html: block.html, code });
  }
  const className =
    "brook-block brook-block-" +
    kind.toLowerCase() +
    (block.open ? " brook-open" : "") +
    (block.speculative ? " brook-speculative" : "");
  if (components || transforms) {
    return createElement("div", { key: block.id, className }, htmlToReact(block.html, components ?? {}, undefined, transforms));
  }
  return createElement("div", { key: block.id, className, dangerouslySetInnerHTML: { __html: block.html } });
}

interface BrookMarkdownStaticProps {
  /** The complete markdown to render (server/static use is for finished content). */
  content: string;
  /** Parser config (same shape as the streaming client's). */
  config?: ParserConfig;
  /** Tag-level / block-kind / component-tag overrides (see {@link Components}). */
  components?: Components;
  /** Rewrite or block link and image URLs (`href` / `src` / `poster`), as on
   *  `<BrookMarkdown>`. The result is scheme-checked again. Applies to `children`
   *  handed to component-tag overrides too, but not to their raw `html` string. */
  urlTransform?: UrlTransform;
  /** Decorate text matches, as on `<BrookMarkdown>`. */
  decorators?: Decorator[];
  /** Appended to the root's `className` (the `brook-md` class is always present). */
  className?: string;
  /** Set on the root element. */
  id?: string;
  /** Set on the root element (e.g. `"article"`). */
  role?: string;
  /** Make the root a live region (parity with `<BrookMarkdown>` if you hydrate). */
  "aria-live"?: "off" | "polite" | "assertive";
  /** Live-region atomicity; pair with `aria-live`. */
  "aria-atomic"?: boolean;
}

/**
 * Synchronous, worker-free React rendering of finished markdown — a React Server
 * Component, or any one-shot SSR / static render. Emits the `brook-md` root +
 * per-block structure with the same `components` overrides (inline/block
 * component tags dispatch here too). Code blocks get the live renderer's
 * highlighted markup, with an inert Copy button. Requires `initBrook` (or
 * `initBrookSync`) from `brookmd/server` to have run. Uses no hooks (RSC-safe). A
 * **render-once** component: for live streaming or Mermaid use the client `<BrookMarkdown>` instead (and if you SSR-then-hydrate, render the
 * *same* component on both sides).
 */
export function BrookMarkdownStatic({
  content,
  config,
  components,
  urlTransform,
  decorators,
  className,
  id,
  role,
  "aria-live": ariaLive,
  "aria-atomic": ariaAtomic,
}: BrookMarkdownStaticProps): ReactNode {
  const blocks = parseToBlocks(content, { config });
  const comps = components && Object.keys(components).length > 0 ? components : undefined;
  const transforms = urlTransform || decorators?.length ? { urlTransform, decorators } : undefined;
  return createElement(
    "div",
    {
      className: className ? `brook-md ${className}` : "brook-md",
      id,
      role,
      "aria-live": ariaLive,
      "aria-atomic": ariaAtomic,
    },
    blocks.map((b) => renderStaticBlock(b, comps, transforms)),
  );
}
