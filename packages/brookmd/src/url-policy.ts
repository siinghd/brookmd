import type { UrlTransform } from "./types-core";

export interface UrlPolicyOptions {
  /**
   * Where images, and anything else the browser fetches by itself (`srcset`,
   * `poster`, `background`, media and frames), may load from:
   *
   * - `"same-origin"` (the default): only the page's own origin.
   * - `string[]`: the page's own origin plus these, e.g. `["https://cdn.example.com"]`.
   *   Each entry is one exact origin; there are no wildcards or paths.
   * - `false`: nowhere.
   *
   * `data:` images load from nowhere and have their own switch, `dataImages`.
   */
  images?: readonly string[] | "same-origin" | false;
  /**
   * Where links may point, in the same terms. Omitted: anywhere. When set, a URL
   * with no origin (`mailto:`, `tel:`) is blocked too; a `#fragment` never is.
   */
  links?: readonly string[] | "same-origin";
  /** Allow `data:image/…` images, which make no request. Default `true`. */
  dataImages?: boolean;
  /**
   * The page's URL, for rendering on a server, where there is no `location`.
   * Without it a server cannot tell that an absolute URL is the page's own, and
   * blocks it. Its origin is allowed in the browser too, so both render the same.
   */
  baseUrl?: string;
  /**
   * Told about each URL that was blocked, with the original value. Runs during
   * rendering and again whenever a block re-renders, so keep it cheap and expect
   * repeats.
   */
  onBlocked?: (url: string, ctx: Parameters<UrlTransform>[1]) => void;
}

/** `href` on these is something the browser fetches, not something it links to.
 *  `base` belongs here because it redirects every relative URL on the page. */
const FETCHES_HREF = new Set(["image", "feimage", "use", "link", "base"]);
/** Where a `data:` image is a document or a script rather than a picture. */
const NOT_A_PICTURE = new Set(["iframe", "frame", "embed", "object", "script", "link", "base", "use"]);

/** What two URLs are compared by. `null` for a URL with no host (`mailto:`).
 *  Custom app schemes (`app://bundle`) report the origin `"null"`, which would
 *  make all of them equal, so those compare by scheme and host. */
function originOf(url: URL): string | null {
  if (url.origin !== "null") return url.origin;
  return url.host !== "" || url.protocol === "file:" ? `${url.protocol}//${url.host}` : null;
}

function parse(value: string, base?: string): URL | null {
  try {
    return new URL(value, base);
  } catch {
    return null;
  }
}

function originSet(name: string, entries: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const entry of entries) {
    const url = parse(entry);
    const origin = url && originOf(url);
    if (!url || !origin || entry.includes("*") || url.search || url.hash || !/^\/?$/.test(url.pathname)) {
      throw new TypeError(
        `createUrlPolicy: ${name} entry ${JSON.stringify(entry)} is not an origin. Use the form ` +
          `"https://cdn.example.com": scheme and host, with no path or wildcard.`,
      );
    }
    out.add(origin);
  }
  return out;
}

/** The URL the browser will resolve relative URLs against, if there is one. */
function pageUrl(): string | undefined {
  const url =
    typeof document !== "undefined" ? document.baseURI : typeof location !== "undefined" ? location.href : undefined;
  // `about:blank` and the like cannot resolve anything.
  return url !== undefined && parse("/", url) ? url : undefined;
}

// Stand-ins when the page's URL is unknown. Two, because `https:evil.test/x` is
// a relative path on an https page and another host on an http one: a URL must
// be the page's own under both to count.
const UNKNOWN_PAGE = ["https://page.invalid/", "http://page.invalid/"];

/**
 * Build a `urlTransform` that only lets images, and optionally links, use origins
 * you name. A model that has read hostile text can be made to write an image
 * whose URL carries the conversation to someone else's server; the browser sends
 * it with no click. This stops that request.
 *
 * ```ts
 * const urlTransform = createUrlPolicy({ images: ["https://cdn.example.com"] });
 * // <BrookMarkdown urlTransform={urlTransform} … />
 * ```
 *
 * Create it once, outside your component: like any `urlTransform`, a new function
 * on each render makes every block render again.
 *
 * A blocked image keeps its alt text and loses its URL; a blocked link becomes
 * `#`. Origins are compared after parsing, never as text, so look-alike hosts,
 * `//host`, backslashes and `user@host` tricks are judged by where they lead. A
 * URL that does not parse is blocked.
 *
 * It covers URL attributes in rendered blocks. It does not cover CSS, or the raw
 * `html` a component override receives. Nor, with `unsafeHtml`, does it cover URLs
 * inside other values: an SVG `<animate>` that sets `href`, `<iframe srcdoc>`, a
 * `<meta>` refresh, a form's `action`, a script. The default sanitizer removes all
 * of those tags. Back the policy with a Content-Security-Policy `img-src`, and do
 * not rely on it alone for untrusted text if you turn on `unsafeHtml`.
 */
export function createUrlPolicy(options: UrlPolicyOptions = {}): UrlTransform {
  const { images = "same-origin", links, dataImages = true, baseUrl, onBlocked } = options;
  const imageOrigins = originSet("images", Array.isArray(images) ? images : []);
  const linkOrigins = originSet("links", Array.isArray(links) ? links : []);
  const base = baseUrl === undefined ? null : parse(baseUrl);
  if (baseUrl !== undefined && (!base || !originOf(base))) {
    throw new TypeError(`createUrlPolicy: baseUrl ${JSON.stringify(baseUrl)} is not an absolute URL.`);
  }

  function allows(value: string, listed: Set<string>): boolean {
    // Read on every call: the policy is usually a module constant, and that
    // module may first be evaluated on the server.
    const page = pageUrl() ?? base?.href;
    return (page === undefined ? UNKNOWN_PAGE : [page]).every((from) => {
      const url = parse(value, from);
      const origin = url && originOf(url);
      if (!origin) return false;
      return (
        listed.has(origin) ||
        origin === originOf(new URL(from)) ||
        (base !== null && origin === originOf(base))
      );
    });
  }

  return (value, ctx) => {
    if (value === "") return value;
    if (ctx.attr === "href" && !FETCHES_HREF.has(ctx.tag)) {
      if (links === undefined || value.startsWith("#") || allows(value, linkOrigins)) return value;
      onBlocked?.(value, ctx);
      return "#";
    }
    const data = parse(value);
    if (data?.protocol === "data:") {
      if (dataImages && /^image\//i.test(data.pathname) && !NOT_A_PICTURE.has(ctx.tag)) {
        return value;
      }
    } else if (images !== false && allows(value, imageOrigins)) {
      return value;
    }
    onBlocked?.(value, ctx);
    return "";
  };
}
