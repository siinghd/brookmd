import { decodeEntities } from "./url-safety";

// The tag tokenizer and attribute rules shared by the React walker (html-to-react.ts)
// and the string rewriter (html-urls.ts), so that both read markup the same way. Pure
// string logic: no DOM, no framework.

// URL-bearing attributes whose value must be scheme-checked. `htmlToReact` is
// exported and may be handed untrusted HTML directly; React happily renders a
// `javascript:` href (it only warns), so we neutralize it here as
// defense-in-depth — the core's own output is already sanitized.
export const URL_ATTRS = new Set(["href", "src", "xlink:href", "formaction", "action", "poster", "data"]);

// Only forward attribute names that are a plain HTML attribute identifier
// (so camelCase / `__proto__` / `constructor` never reach React props). The
// explicit ATTR_MAP renames and `xlink:href` are allowed past this gate.
export const SAFE_ATTR_NAME = /^[a-z][a-z0-9-]*$/i;

// CSS values that beacon/exfiltrate (`url(`), execute (legacy `expression(`,
// `-moz-binding`, `behavior:`), or pull external resources (`@import`,
// `image-set(`). Defense-in-depth: the core sanitizer already drops `style`, but
// `htmlToReact` is exported and may be handed untrusted HTML directly.
export const DANGEROUS_CSS_VALUE = /url\(|expression\(|image-set\(|-moz-binding|@import|behavior\s*:/i;

// Single-char classifiers for parseOpenTag, hoisted to module scope so the
// scan loops don't re-evaluate a fresh regex literal per character on every
// block render (parseTrustedHtml runs this for every open streaming block).
const TAG_CHAR = /[a-zA-Z0-9-]/;
const WS_CHAR = /\s/;
const ATTR_NAME_END = /[\s=>/]/;
const UNQUOTED_VALUE_END = /[\s>]/;

/** Parse one opening tag starting at `start` (the `<`). `decode` reads the entities
 *  in an attribute's value; a caller that needs the value as written passes its own. */
export function parseOpenTag(html: string, start: number, decode: (value: string) => string = decodeEntities) {
  let i = start + 1;
  let j = i;
  while (j < html.length && TAG_CHAR.test(html[j])) j++;
  // Preserve the tag's ORIGINAL case so an inline custom-component element (e.g.
  // `<Cite>`) dispatches to `components.Cite`. Standard elements the core emits
  // are already lowercase; the semantic checks below (VOID, `input`, close-tag
  // matching) lowercase as needed, so HTML behavior is unchanged.
  const tag = html.slice(i, j);
  i = j;
  const attrs: Record<string, string | true> = {};
  while (i < html.length) {
    const loopStart = i;
    while (i < html.length && WS_CHAR.test(html[i])) i++;
    if (html[i] === ">") return { tag, attrs, selfClose: false, next: i + 1 };
    if (html[i] === "/" && html[i + 1] === ">") return { tag, attrs, selfClose: true, next: i + 2 };
    if (i >= html.length) break;
    let k = i;
    while (k < html.length && !ATTR_NAME_END.test(html[k])) k++;
    const name = html.slice(i, k);
    i = k;
    while (i < html.length && WS_CHAR.test(html[i])) i++;
    if (html[i] === "=") {
      i++;
      while (i < html.length && WS_CHAR.test(html[i])) i++;
      let value = "";
      const q = html[i];
      if (q === '"' || q === "'") {
        i++;
        const e = html.indexOf(q, i);
        value = html.slice(i, e === -1 ? html.length : e);
        i = e === -1 ? html.length : e + 1;
      } else {
        let v = i;
        while (v < html.length && !UNQUOTED_VALUE_END.test(html[v])) v++;
        value = html.slice(i, v);
        i = v;
      }
      if (name) attrs[name] = decode(value);
    } else if (name) {
      attrs[name] = true; // boolean attribute (e.g. checked, disabled)
    }
    // Guarantee forward progress on malformed input (e.g. a stray '/').
    if (i <= loopStart) i = loopStart + 1;
  }
  return { tag, attrs, selfClose: false, next: i };
}
