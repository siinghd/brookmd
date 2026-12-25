import type { UrlTransform } from "./types-core";
import { safeUrl } from "./url-safety";

// Which attributes a `urlTransform` sees, shared by the DOM and React walkers so
// the two cannot drift apart. Pure string logic: no DOM, no framework.

const URL_ATTR = new Map<string, "href" | "src" | "poster">([
  ["href", "href"],
  ["xlink:href", "href"],
  ["src", "src"],
  ["poster", "poster"],
  // Everything below is fetched by the browser without a click on the URL
  // itself, so it is reported as "src": a transform that only knows
  // href / src / poster then still covers it.
  ["background", "src"],
  ["srcset", "src"],
  ["imagesrcset", "src"],
  ["ping", "src"],
  ["attributionsrc", "src"],
]);

/** Attributes holding a whitespace-separated list of URLs. */
const URL_LISTS = new Set(["ping", "attributionsrc"]);

/** Whether `urlTransform` applies to this attribute. Both names lowercase. */
export function isTransformedUrlAttr(tag: string, attr: string): boolean {
  return URL_ATTR.has(attr) || (attr === "data" && tag === "object");
}

/**
 * The value to write for a URL attribute, or `null` when it must be removed.
 * Every result has been through `safeUrl` on both sides of the transform.
 *
 * `srcset`, `ping` and `attributionsrc` hold several URLs. Each is transformed on its own, and one
 * that comes back as `""` or `"#"` (nothing to load) is dropped from the list.
 */
export function transformUrlAttr(
  tag: string,
  attr: string,
  value: string,
  urlTransform: UrlTransform,
): string | null {
  const ctx = { tag, attr: URL_ATTR.get(attr) ?? "src" } as const;
  const run = (url: string): string => safeUrl(urlTransform(safeUrl(url), ctx));

  if (attr === "srcset" || attr === "imagesrcset") {
    const kept: string[] = [];
    for (const { url, descriptor } of parseSrcset(value)) {
      const next = listItem(run(url));
      if (next) kept.push(descriptor ? `${next} ${descriptor}` : next);
    }
    return kept.length > 0 ? kept.join(", ") : null;
  }
  if (URL_LISTS.has(attr)) {
    const kept = urlsInAttr(attr, value).map((url) => listItem(run(url))).filter(Boolean);
    return kept.length > 0 ? kept.join(" ") : null;
  }
  return run(value);
}

/** The URLs that one attribute holds, as {@link transformUrlAttr} splits them. */
export function urlsInAttr(attr: string, value: string): string[] {
  if (attr === "srcset" || attr === "imagesrcset") return parseSrcset(value).map((c) => c.url);
  if (URL_LISTS.has(attr)) return value.split(/[\t\n\f\r ]+/).filter(Boolean);
  return [value];
}

/** A URL made safe to sit in a list of URLs, where whitespace and an
 *  outer comma are separators: unescaped, they would let one transformed URL
 *  smuggle in a second. `""` when there is nothing to load. */
function listItem(url: string): string {
  if (url === "" || url === "#") return "";
  let from = 0;
  let to = url.length;
  while (from < to && url[from] === ",") from++;
  while (to > from && url[to - 1] === ",") to--;
  const inner = url.slice(from, to).replace(/[\t\n\f\r ]/g, "%20");
  return "%2C".repeat(from) + inner + "%2C".repeat(url.length - to);
}

// No two adjacent quantifiers can match the same digits: the input is untrusted,
// so this must not backtrack.
const DESCRIPTOR = /^(?:\d+w(?: +\d+h)?|(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?x)?$/i;

/**
 * Split a `srcset` the way the HTML spec does: a URL is a run of non-whitespace
 * (so it may contain commas), and only a comma outside parentheses ends a
 * descriptor. Splitting on "," instead would show the transform different URLs
 * from the ones the browser goes on to load. A candidate with a descriptor we do
 * not recognise is dropped.
 */
function parseSrcset(value: string): { url: string; descriptor: string }[] {
  const out: { url: string; descriptor: string }[] = [];
  const n = value.length;
  let i = 0;
  while (i < n) {
    while (i < n && /[\t\n\f\r ,]/.test(value[i])) i++;
    const start = i;
    while (i < n && !/[\t\n\f\r ]/.test(value[i])) i++;
    let end = i;
    while (end > start && value[end - 1] === ",") end--;
    if (end === start) continue;
    let descriptor = "";
    // A URL ending in a comma has no descriptor; the comma already closed it.
    if (end === i) {
      let inParens = false;
      const from = i;
      while (i < n && (inParens || value[i] !== ",")) {
        if (value[i] === "(") inParens = true;
        else if (value[i] === ")") inParens = false;
        i++;
      }
      descriptor = value.slice(from, i).trim();
    }
    if (DESCRIPTOR.test(descriptor)) out.push({ url: value.slice(start, end), descriptor });
  }
  return out;
}
