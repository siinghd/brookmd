import { DANGEROUS_CSS_VALUE, parseOpenTag, SAFE_ATTR_NAME, URL_ATTRS } from "./html-tokens";
import type { UrlTransform } from "./types-core";
import { isTransformedUrlAttr, transformUrlAttr } from "./url-attrs";
import { decodeEntities, safeUrl } from "./url-safety";

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeAttr = (value: string): string => value.replace(/[&<>"']/g, (c) => ESCAPES[c]);
/** For a value whose entities are still as they were written. */
const escapeRaw = (value: string): string => value.replace(/[<>"']/g, (c) => ESCAPES[c]);
const asWritten = (value: string): string => value;

/** A comment or an escape can hide a `url(` from the pattern, so neither may stay. */
const unsafeCss = (css: string): boolean =>
  DANGEROUS_CSS_VALUE.test(css) || /\\|\/\*|position\s*:\s*(?:fixed|sticky)/i.test(css);

/**
 * Run every URL attribute in `html` through `urlTransform`, without a DOM.
 *
 * The markup is written out AGAIN, tag by tag, and not edited in place. An edit is
 * only as good as the tokenizer's agreement with the browser about where the tags
 * are, and `<!-->` or a quote in an odd spot is enough to hide an image from one of
 * them. Here every `<` in the result was put there by this function, for a tag whose
 * attributes it has seen, and everything else is escaped. What the core writes comes
 * out unchanged apart from the URLs.
 *
 * Attributes follow the rules of the React walker: event handlers and odd names go,
 * and so does a `style` that could load something or cover the page.
 */
export function transformHtmlUrls(html: string, urlTransform: UrlTransform): string {
  let out = "";
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt === -1) return out + html.slice(i);
    out += html.slice(i, lt);
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      i = end === -1 ? html.length : end + 3;
    } else if (html[lt + 1] === "!") {
      const end = html.indexOf(">", lt);
      i = end === -1 ? html.length : end + 1;
    } else if (html[lt + 1] === "/") {
      const end = html.indexOf(">", lt);
      i = end === -1 ? html.length : end + 1;
      const name = /^[a-z][a-z0-9-]*/i.exec(html.slice(lt + 2, i));
      if (name) out += `</${name[0]}>`;
    } else if (/[a-z]/i.test(html[lt + 1] ?? "")) {
      const { tag, attrs, selfClose, next } = parseOpenTag(html, lt, asWritten);
      out += `<${tag}${writeAttrs(tag.toLowerCase(), attrs, urlTransform)}${selfClose ? " />" : ">"}`;
      i = next;
    } else {
      out += "&lt;";
      i = lt + 1;
    }
  }
  return out;
}

function writeAttrs(tag: string, attrs: Record<string, string | true>, urlTransform: UrlTransform): string {
  let out = "";
  for (const name in attrs) {
    const attr = name.toLowerCase();
    if (attr.startsWith("on") || (attr !== "xlink:href" && !SAFE_ATTR_NAME.test(name))) continue;
    const raw = attrs[name];
    if (raw === true) {
      out += ` ${name}`;
      continue;
    }
    const isUrl = isTransformedUrlAttr(tag, attr) || URL_ATTRS.has(attr);
    if (!isUrl && attr !== "style") {
      out += ` ${name}="${escapeRaw(raw)}"`;
      continue;
    }
    // What was checked is what is written. An entity `decodeEntities` does not know is
    // therefore escaped, so that the browser cannot read a colon or a slash in it.
    let value: string | null = decodeEntities(raw);
    if (attr === "style") {
      if (unsafeCss(value)) continue;
    } else if (isTransformedUrlAttr(tag, attr)) {
      value = transformUrlAttr(tag, attr, value, urlTransform);
      // As in the React renderers: a blocked `src` goes, while an empty `href` stays,
      // since it is a link to this page.
      if (value === null || (value === "" && attr !== "href" && raw !== "")) continue;
    } else value = safeUrl(value);
    out += ` ${name}="${escapeAttr(value)}"`;
  }
  return out;
}
