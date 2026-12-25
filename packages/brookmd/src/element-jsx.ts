import type * as React from "react";
import type { BrookMarkdownElement } from "./element";

// Types only. Kept out of `brookmd/element` so that importing the element never
// needs React's types. To write `<brook-markdown>` in React TSX, add once:
//
//   import type {} from "brookmd/element/jsx";

/** A tri-state flag: absent = the default, `true` = on, `"false"` = off. The
 *  boolean `false` is left out because React 19 drops the attribute for it, which
 *  gives the default and not "off". */
type Flag = "" | "true" | "false" | "1" | "0" | true;

/** The attributes `<brook-markdown>` reads. */
export interface BrookMarkdownAttributes {
  markdown?: string;
  src?: string;
  "component-tags"?: string;
  "allow-schemes"?: string;
  "gfm-autolinks"?: Flag;
  "gfm-alerts"?: Flag;
  "gfm-tagfilter"?: Flag;
  "gfm-footnotes"?: Flag;
  "footnote-id-prefix"?: string;
  "gfm-math"?: Flag;
  "dir-auto"?: Flag;
  "lenient-lists"?: Flag;
  "soft-breaks"?: Flag;
  "cjk-friendly"?: Flag;
  a11y?: Flag;
  "unsafe-html"?: Flag;
  "block-html"?: Flag;
  "retain-committed-html"?: Flag;
  "stick-to-bottom"?: Flag;
  virtualize?: Flag;
  "highlight-code"?: Flag;
  "streaming-highlight"?: Flag | "wavefront" | "eager";
  batch?: Flag;
  "morph-open-blocks"?: Flag;
  reveal?: Flag;
}

/** Set as properties by React 19. React 18 cannot: use a ref for these there.
 *  `onLinkClick` and `onRenderMetrics` need a ref in both, because React takes any
 *  `on…` prop of a custom element for a DOM event. */
type ElementProperties = Partial<
  Pick<BrookMarkdownElement, "client" | "components" | "sanitize" | "decorators" | "urlTransform">
>;

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "brook-markdown": React.DetailedHTMLProps<React.HTMLAttributes<BrookMarkdownElement>, BrookMarkdownElement> &
        BrookMarkdownAttributes &
        // React 18 writes `className` on a custom element literally; `class` works in both.
        ElementProperties & { class?: string };
    }
  }
}
