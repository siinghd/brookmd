import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import { renderToStaticMarkup } from "react-dom/server";
import { mountBrookMarkdown } from "../src/dom";
import { BrookMarkdown } from "../src/react";
import type { Block, UrlTransform } from "../src/types";
import { createUrlPolicy } from "../src/url-policy";

const g = globalThis as Record<string, unknown>;
const saved = { document: g.document, location: g.location };
function setPage(url: string | null) {
  g.document = url === null ? undefined : new GlobalWindow({ url }).document;
  g.location = undefined;
}
afterAll(() => Object.assign(g, saved));

const IMG = { tag: "img", attr: "src" } as const;
const LINK = { tag: "a", attr: "href" } as const;
const ALLOWED = "https://allowed.com";

// [label, url, allowed?] for a policy that lists only ALLOWED, on https://app.test
const CASES: [string, string, boolean][] = [
  ["the listed origin", "https://allowed.com/a.png", true],
  ["the listed origin, odd case and default port", "HTTPS://ALLOWED.com:443/a.png", true],
  ["credentials on the listed origin", "https://u:p@allowed.com/a.png", true],
  ["a relative URL", "img/a.png?x=1", true],
  ["an absolute path", "/a.png", true],
  ["the page's own origin", "https://app.test/a.png", true],
  ["a suffix look-alike", "https://allowed.com.evil.com/a.png", false],
  ["a prefix look-alike", "https://evil-allowed.com/a.png", false],
  ["a subdomain", "https://x.allowed.com/a.png", false],
  ["another port", "https://allowed.com:8443/a.png", false],
  ["another scheme", "http://allowed.com/a.png", false],
  ["protocol-relative", "//evil.com/a.png", false],
  ["slash backslash", "/\\evil.com/a.png", false],
  ["two backslashes", "\\\\evil.com/a.png", false],
  ["userinfo", "https://allowed.com@evil.com/a.png", false],
  ["userinfo with a backslash", "https://evil.com\\@allowed.com/a.png", false],
  ["a tab inside the slashes", "/\t/evil.com/a.png", false],
  ["a newline inside the scheme", "ht\ntps://evil.com/a.png", false],
  ["leading control characters", "\u0001 //evil.com/a.png", false],
  ["no slashes after another scheme", "http:evil.com/a.png", false],
  ["extra slashes", "https:////evil.com/a.png", false],
  ["a fullwidth host", "https://ｅvil.com/a.png", false],
  ["an unparseable URL", "https://[bad/a.png", false],
  ["a scheme with no host", "mailto:a@evil.com", false],
];

describe("createUrlPolicy", () => {
  beforeAll(() => setPage("https://app.test/chat/1"));

  for (const [label, url, ok] of CASES) {
    test(`images: ${label} is ${ok ? "allowed" : "blocked"}`, () => {
      const policy = createUrlPolicy({ images: [ALLOWED] });
      expect(policy(url, IMG)).toBe(ok ? url : "");
      expect(policy(url, { tag: "video", attr: "poster" })).toBe(ok ? url : "");
    });
    test(`links: ${label} is ${ok ? "allowed" : "blocked"}`, () => {
      expect(createUrlPolicy({ links: [ALLOWED] })(url, LINK)).toBe(ok ? url : "#");
    });
  }

  test("the default is same-origin images and any link", () => {
    const policy = createUrlPolicy();
    expect(policy("/a.png", IMG)).toBe("/a.png");
    expect(policy("https://evil.com/a.png", IMG)).toBe("");
    expect(policy("https://evil.com/", LINK)).toBe("https://evil.com/");
    expect(policy("mailto:a@b.c", LINK)).toBe("mailto:a@b.c");
  });

  test("images: false blocks the page's own origin too", () => {
    expect(createUrlPolicy({ images: false })("/a.png", IMG)).toBe("");
  });

  test("a fragment link survives a link policy, so footnotes work", () => {
    expect(createUrlPolicy({ links: "same-origin" })("#fn-1", LINK)).toBe("#fn-1");
  });

  test("data: images are allowed until dataImages is false; other data: URLs never are", () => {
    const png = "data:image/png;base64,AAAA";
    expect(createUrlPolicy()(png, IMG)).toBe(png);
    expect(createUrlPolicy({ images: false })(png, IMG)).toBe(png);
    expect(createUrlPolicy({ dataImages: false })(png, IMG)).toBe("");
    expect(createUrlPolicy()("data:text/plain,x", IMG)).toBe("");
    // As a frame, an SVG is a document that runs script.
    expect(createUrlPolicy()("data:image/svg+xml,<svg/>", { tag: "iframe", attr: "src" })).toBe("");
  });

  test("an href the browser fetches by itself is held to the image rule", () => {
    const policy = createUrlPolicy();
    for (const tag of ["image", "use", "link", "base"]) {
      expect(policy("https://evil.com/x", { tag, attr: "href" })).toBe("");
    }
  });

  test("onBlocked gets the original URL and where it was, and nothing that passed", () => {
    const blocked: unknown[] = [];
    const policy = createUrlPolicy({ links: "same-origin", onBlocked: (url, ctx) => blocked.push([url, ctx]) });
    policy("/ok", IMG);
    policy("", IMG);
    policy("https://evil.com/i", IMG);
    policy("https://evil.com/l", LINK);
    expect(blocked).toEqual([["https://evil.com/i", IMG], ["https://evil.com/l", LINK]]);
  });

  test("an entry that is not an origin throws instead of silently matching nothing", () => {
    for (const bad of ["cdn.example.com", "https://*.example.com", "https://a.com/path", "https://a.com?x", ""]) {
      expect(() => createUrlPolicy({ images: [bad] })).toThrow(/not an origin/);
    }
    expect(() => createUrlPolicy({ baseUrl: "/chat" })).toThrow(/baseUrl/);
    expect(createUrlPolicy({ images: ["https://a.com/"] })("https://a.com/x", IMG)).toBe("https://a.com/x");
  });

  test("app schemes compare by scheme and host, though both origins are \"null\"", () => {
    setPage("app://bundle/index.html");
    const policy = createUrlPolicy();
    expect(policy("/a.png", IMG)).toBe("/a.png");
    expect(policy("app://other/a.png", IMG)).toBe("");
    setPage("https://app.test/chat/1");
  });
});

describe("createUrlPolicy with no page URL (server)", () => {
  beforeAll(() => setPage(null));

  test("relative URLs pass, other origins do not", () => {
    const policy = createUrlPolicy({ images: [ALLOWED] });
    expect(policy("/a.png", IMG)).toBe("/a.png");
    expect(policy("https://allowed.com/a.png", IMG)).toBe("https://allowed.com/a.png");
    for (const url of ["//evil.com/a", "/\\evil.com/a", "https://evil.com/a"]) expect(policy(url, IMG)).toBe("");
  });

  // Relative on a page with the same scheme, another host on one without.
  test("a scheme with no slashes is blocked, whichever scheme it is", () => {
    const policy = createUrlPolicy();
    expect(policy("https:evil.com/a", IMG)).toBe("");
    expect(policy("http:evil.com/a", IMG)).toBe("");
  });

  test("baseUrl makes the page's own absolute URLs pass, there and in the browser", () => {
    const policy = createUrlPolicy({ baseUrl: "https://app.test/chat" });
    expect(createUrlPolicy()("https://app.test/a.png", IMG)).toBe("");
    expect(policy("https://app.test/a.png", IMG)).toBe("https://app.test/a.png");
    setPage("https://staging.test/");
    expect(policy("https://app.test/a.png", IMG)).toBe("https://app.test/a.png");
    expect(policy("/a.png", IMG)).toBe("/a.png");
    setPage(null);
  });
});

describe("the policy through each renderer", () => {
  beforeAll(() => setPage("https://app.test/chat/1"));

  const HTML =
    '<p><img src="https://evil.com/q?d=1" alt="chart" srcset="https://evil.com/1 1x, https://allowed.com/2 2x">' +
    '<img src="/own.png" alt="own"><a href="https://evil.com/l">l</a></p>';
  const block: Block = {
    id: 1, kind: { type: "Paragraph" }, start: 0, end: 1, html: HTML, open: false, speculative: false,
  };
  const client = {
    getSnapshot: () => [block],
    subscribe: () => () => {},
    __noteRebuild() {},
  } as any;
  const policy = createUrlPolicy({ images: [ALLOWED], links: [ALLOWED] });

  const renderers: Record<string, (urlTransform: UrlTransform) => string> = {
    DOM: (urlTransform) => {
      const host = document.createElement("div");
      mountBrookMarkdown(client, host, { batch: false, urlTransform });
      return host.innerHTML;
    },
    React: (urlTransform) => renderToStaticMarkup(<BrookMarkdown client={client} urlTransform={urlTransform} />),
  };
  for (const [name, render] of Object.entries(renderers)) {
    test(`${name}: blocked URLs are gone and alt text stays`, () => {
      const out = render(policy);
      expect(out).not.toContain("evil");
      expect(out).toContain('alt="chart"');
      expect(out).toContain('srcset="https://allowed.com/2 2x"');
      expect(out).toContain('src="/own.png"');
      expect(out).toContain('<a href="#">l</a>');
    });
  }
});

test("createUrlPolicy is exported from every entry that takes a urlTransform", async () => {
  for (const entry of ["../src/index", "../src/client", "../src/dom", "../src/react", "../src/server"]) {
    expect((await import(entry)).createUrlPolicy).toBe(createUrlPolicy);
  }
});
