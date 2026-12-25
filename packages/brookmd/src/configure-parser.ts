import type { ParserConfig } from "./types-core";
// Type-only: this module must not pull the WASM glue into whoever imports it.
import type { BrookParser } from "./wasm/brook_md_core.js";

/**
 * Apply a {@link ParserConfig} to a parser. The one list both the worker and the
 * server entry use, so streamed and one-shot output cannot drift apart when an
 * option is added. Omitted fields take the library defaults: autolinks + alerts
 * on (LLM output is full of bare URLs and `> [!NOTE]` blocks), raw HTML escaped,
 * everything else off.
 *
 * Deliberately NOT here, because the two callers need different values:
 * `setRetainCommittedHtml` and `setWireDelta`.
 */
export function configureParser(p: BrookParser, c?: ParserConfig): void {
  p.setGfmAutolinks(c?.gfmAutolinks ?? true);
  p.setGfmAlerts(c?.gfmAlerts ?? true);
  p.setGfmTagfilter(c?.gfmTagfilter ?? false);
  p.setGfmFootnotes(c?.gfmFootnotes ?? false);
  // Message ids are often numbers in untyped code, which the WASM string glue would
  // turn into an out-of-bounds read.
  p.setFootnoteIdPrefix(String(c?.footnoteIdPrefix ?? ""));
  p.setGfmMath(c?.gfmMath ?? false);
  p.setDirAuto(c?.dirAuto ?? false);
  p.setLenientLists(c?.lenientLists ?? false);
  p.setSoftBreaks(c?.softBreaks ?? false);
  p.setCjkFriendly(c?.cjkFriendly ?? false);
  p.setA11y(c?.a11y ?? false);
  p.setUnsafeHtml(c?.unsafeHtml ?? false);
  p.setComponentTags(c?.componentTags ?? []);
  p.setInlineComponentTags(c?.inlineComponentTags ?? []);
  // Engage the safe raw-HTML sanitizer when either list is provided (even []).
  p.setHtmlSanitize(
    c?.htmlAllowlist !== undefined || c?.dropHtmlTags !== undefined,
    c?.htmlAllowlist ?? [],
    c?.dropHtmlTags ?? [],
  );
  p.setHtmlAttributes(c?.htmlAttributes ?? true);
  p.setBlockHtml(c?.blockHtml ?? false);
  p.setAllowSchemes(c?.allowSchemes ?? []);
  p.setBlockData(c?.blockData ?? false);
}
