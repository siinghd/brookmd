import { test, expect, beforeAll, afterAll, beforeEach, afterEach, spyOn } from "bun:test";
import type { GlobalWindow } from "happy-dom";
import { BrookClient, BrookPool } from "../src/client";
import { mountBrookMarkdown, type MountOptions } from "../src/dom";
import {
  codeToolbar, confirmLinks, enhance as startEnhance, mermaidEnhancer,
  type CodeToolbarOptions, type ConfirmLinksOptions,
} from "../src/enhance";
import { fakeMermaid, frames, haveWasm, InProcessWorker, installPage } from "./enhance-harness";

// Layout, focus and what a click really does need a browser: web/enhance.smoke.mjs.

const parserTest = haveWasm ? test : test.skip;
const g = globalThis as any;

let win: GlobalWindow;
let restorePage: () => void;
let root: HTMLElement;
let copied: string[];
const undo: (() => void)[] = [];

function stub(target: any, key: string, value: unknown): void {
  const was = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, writable: true, value });
  undo.push(() => (was ? Object.defineProperty(target, key, was) : delete target[key]));
}

beforeAll(async () => {
  ({ win, restore: restorePage } = await installPage());
  win.happyDOM.setURL("https://app.example/chat");
});
afterAll(() => restorePage());
beforeEach(() => {
  document.body.innerHTML = "";
  root = document.createElement("div");
  root.className = "brook-md";
  document.body.append(root);
  copied = [];
  stub(g, "navigator", { clipboard: { writeText: async (t: string) => void copied.push(t) } });
  // Reports once on `observe`, as browsers do; there is no layout here to change it.
  stub(g, "ResizeObserver", class {
    constructor(private fn: () => void) {}
    observe() {
      this.fn();
    }
    disconnect() {}
  });
});
afterEach(() => {
  for (const fn of undo.splice(0).reverse()) fn();
});

const enhance: typeof startEnhance = (...args) => {
  const stop = startEnhance(...args);
  undo.push(stop);
  return stop;
};
const hidden = (el: Element | null) => (el as HTMLElement).style.display === "none";
const bars = () => [...root.querySelectorAll<HTMLElement>(".brook-code-toolbar")];
const button = (label: string) => [...root.querySelectorAll("button")].find((b) => b.textContent === label)!;
const fence = (code: string, lang = "ts") =>
  `<div class="brook-block brook-block-codeblock"><pre><code class="language-${lang}" data-lang="${lang}">${code}</code></pre></div>`;

function message(options: MountOptions = {}) {
  const client = new BrookClient({ pool: new BrookPool(() => new InProcessWorker(), 1), config: {} });
  const host = document.createElement("div");
  root.append(host);
  return { client, host, handle: mountBrookMarkdown(client, host, options) };
}

/** Click Download; returns each file that was saved. */
async function downloads(options: CodeToolbarOptions, html: string) {
  const files: { name: string; blob: Blob }[] = [];
  let blob: Blob;
  const create = spyOn(URL, "createObjectURL").mockImplementation((b: any) => ((blob = b), "blob:x"));
  const A = (win as any).HTMLAnchorElement.prototype;
  const click = A.click;
  A.click = function () {
    files.push({ name: this.download, blob });
  };
  try {
    root.innerHTML = html;
    const stop = enhance(root, [codeToolbar(options)]);
    // Many blocks may not fit in the first frame's budget.
    while (bars().length < root.querySelectorAll("pre").length) await frames();
    for (const b of root.querySelectorAll("button")) if (b.textContent === "Download") b.click();
    stop();
    return files;
  } finally {
    A.click = click;
    create.mockRestore();
  }
}

// ---- code ----

parserTest("codeToolbar: appears when the fence closes, in place of the built-in Copy, and goes away", async () => {
  const { client, host } = message();
  const seen: unknown[] = [];
  const stop = enhance(root, [codeToolbar({ onCopy: (i) => seen.push([i.language, i.text]) })]);
  client.append("```ts\nconst a = '<b>';\n");
  await frames();
  expect(host.querySelector(".brook-code-block")).not.toBeNull();
  expect(bars()).toEqual([]);
  client.append("```\n\nend");
  client.finalize();
  await frames();
  const [bar] = bars();
  expect(bars().length).toBe(1);
  expect(bar.parentElement!.className).toBe("brook-code-header");
  expect(bar.getAttribute("aria-label")).toBe("Code actions");
  expect([...bar.children].map((b) => b.textContent)).toEqual(["Download", "Copy"]);
  expect(hidden(host.querySelector(".brook-code-copy"))).toBe(true);
  button("Copy").click();
  await frames();
  expect(copied).toEqual(["const a = '<b>';\n"]);
  expect(seen).toEqual([["ts", "const a = '<b>';\n"]]);
  expect(button("Copied")).toBeDefined();
  stop();
  expect(bars()).toEqual([]);
  expect(host.querySelector(".brook-code-copy")!.hasAttribute("style")).toBe(false);
});

parserTest("codeToolbar: `copy: false` leaves the built-in button alone", async () => {
  const { client, host } = message();
  enhance(root, [codeToolbar({ copy: false })]);
  client.append("```ts\na\n```\n");
  client.finalize();
  await frames();
  expect(hidden(host.querySelector(".brook-code-copy"))).toBe(false);
  expect(bars()[0].nextElementSibling).toBe(host.querySelector(".brook-code-copy"));
  expect(bars()[0].textContent).toBe("Download");
});

parserTest("codeToolbar: a fence in a list gets its buttons below, a diagram gets none", async () => {
  const { client } = message();
  enhance(root, [codeToolbar(), mermaidEnhancer(fakeMermaid())]);
  client.append("- item\n\n  ```py\n  x\n  ```\n\n```mermaid\ngraph TD\n```\n");
  client.finalize();
  await frames();
  expect(bars().length).toBe(1);
  expect(bars()[0].previousElementSibling!.tagName).toBe("PRE");
  button("Copy").click();
  await frames();
  expect(copied).toEqual(["x\n"]);
});

test("codeToolbar: new code in the same element starts over; stopping restores the page", async () => {
  root.innerHTML = fence("one\n");
  const before = root.innerHTML;
  const stop = enhance(root, [codeToolbar({ lineNumbers: true, wrap: true, wrapped: true, maxHeight: 100 })]);
  const code = root.querySelector("code")!;
  expect(code.getAttribute("data-brook-lines")).toBe("1\n");
  code.firstChild!.nodeValue = "one\ntwo\n";
  await frames();
  expect(bars().length).toBe(1);
  expect(code.getAttribute("data-brook-lines")).toBe("1\n2\n");
  code.firstChild!.nodeValue = "one\n";
  stop();
  expect(root.innerHTML).toBe(before);
});

test("codeToolbar: line numbers count lines and stay out of the text", () => {
  root.innerHTML = fence("a\n\nc\n") + fence("a\n\n") + fence("a") + fence("");
  enhance(root, [codeToolbar({ lineNumbers: true })]);
  const codes = [...root.querySelectorAll("code")];
  expect(codes.map((c) => c.getAttribute("data-brook-lines"))).toEqual(["1\n2\n3\n", "1\n2\n", "1\n", null]);
  expect(codes[0].textContent).toBe("a\n\nc\n");
  expect(codes[0].childElementCount).toBe(0);
});

test("codeToolbar: code that starts out wrapped has its numbers before it is measured", () => {
  stub(g, "ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
  root.innerHTML = fence("a\nb\n");
  enhance(root, [codeToolbar({ lineNumbers: true, wrapped: true })]);
  expect(root.querySelector("code")!.getAttribute("data-brook-lines")).toBe("1\n2\n");
});

test("codeToolbar: wrap and expand toggle, with labels of your own", () => {
  root.innerHTML = fence("long\n");
  const pre = root.querySelector("pre")!;
  Object.defineProperty(pre, "scrollHeight", { value: 900 });
  Object.defineProperty(pre, "clientHeight", { get: () => (pre.style.maxHeight ? 200 : 900) });
  enhance(root, [
    codeToolbar({
      wrap: true, maxHeight: 200,
      labels: { toolbar: "Code", copy: "Kopieren", download: "Laden", wrap: "Umbruch", expand: "Mehr", collapse: "Weniger" },
    }),
  ]);
  expect([...bars()[0].children].map((b) => b.textContent)).toEqual(["Umbruch", "Mehr", "Laden", "Kopieren"]);
  expect(bars()[0].getAttribute("aria-label")).toBe("Code");
  const wrap = button("Umbruch");
  expect(wrap.getAttribute("aria-pressed")).toBe("false");
  wrap.click();
  expect([wrap.getAttribute("aria-pressed"), pre.style.whiteSpace]).toEqual(["true", "pre-wrap"]);
  wrap.click();
  expect([wrap.getAttribute("aria-pressed"), pre.style.whiteSpace]).toEqual(["false", ""]);
  const expand = button("Mehr");
  expect([expand.getAttribute("aria-expanded"), pre.style.maxHeight, hidden(expand)]).toEqual(["false", "200px", false]);
  expand.click();
  expect([expand.getAttribute("aria-expanded"), pre.style.maxHeight, expand.textContent]).toEqual(["true", "", "Weniger"]);
  expect(hidden(expand)).toBe(false);
});

test("codeToolbar: a refused clipboard goes to onError", async () => {
  root.innerHTML = fence("a");
  stub(g, "navigator", {});
  const errors: Error[] = [];
  enhance(root, [codeToolbar({ onError: (e) => errors.push(e) })]);
  button("Copy").click();
  await frames();
  expect(errors.length).toBe(1);
  expect(button("Copy")).toBeDefined();
});

test("codeToolbar: a download is plain text, with an extension only from the fixed list", async () => {
  const langs = ["ts", "Python", "c++", "C#", "bash", "bat", "exe", "../../x", "constructor", "html"];
  const files = await downloads({}, langs.map((l) => fence("x &lt;y>\n", l)).join(""));
  expect(files.map((f) => f.name)).toEqual(
    ["ts", "py", "cpp", "cs", "sh", "txt", "txt", "txt", "txt", "html"].map((e) => `code.${e}`),
  );
  expect(files.at(-1)!.blob.type).toStartWith("text/plain");
  expect(await files[0].blob.text()).toBe("x <y>\n");
});

test("codeToolbar: the file name is made safe", async () => {
  const names: [string, string][] = [
    ["../../etc/passwd", "etc-passwd"],
    ["C:\\a\\b", "C-a-b"],
    [".bashrc", "bashrc"],
    ["a\u202Egpj", "a-gpj"],
    ["a\0b\nc", "a-b-c"],
    ["CON", "_CON"],
    ["nul.x", "_nul.x"],
    [" .. ", "code"],
    ["", "code"],
    ["r\u00e9sum\u00e9 1", "r\u00e9sum\u00e9 1"],
    ["\u{1F600}".repeat(300), "\u{1F600}".repeat(100)],
  ];
  for (const [given, safe] of names) {
    const [file] = await downloads({ fileName: () => given }, fence("x"));
    expect(file.name).toBe(`${safe}.ts`);
  }
  const [file] = await downloads({ fileName: (i) => `${i.language}-${i.text}` }, fence("x"));
  expect(file.name).toBe("ts-x.ts");
});

test("codeToolbar: object URLs are revoked", async () => {
  const revoked: string[] = [];
  const timers: (() => void)[] = [];
  stub(URL, "revokeObjectURL", (u: string) => revoked.push(u));
  stub(g, "setTimeout", (fn: () => void) => timers.push(fn));
  await downloads({}, fence("x"));
  for (const fn of timers) fn();
  expect(revoked).toEqual(["blob:x"]);
});

// ---- links ----

const dialog = () => document.querySelector<HTMLDialogElement>("dialog.brook-link-dialog");
const text = (part: string) => dialog()?.querySelector(`.brook-link-${part}`)?.textContent;

/** Click a link to `href` the way a renderer reports it. */
function click(href: string, options: ConfirmLinksOptions = {}, init: Record<string, unknown> = {}) {
  root.innerHTML = `<a>label</a>`;
  const element = root.querySelector("a")!;
  element.setAttribute("href", href);
  const event = {
    defaultPrevented: false, ctrlKey: false, metaKey: false, shiftKey: false,
    preventDefault() {
      event.defaultPrevented = true;
    },
    ...init,
  };
  confirmLinks(options).onLinkClick(event, { href, element });
  return event.defaultPrevented;
}

test("confirmLinks: shows the real address as text", () => {
  expect(click("https://good.example@xn--pple-43d.com/<img src=x>?q=1")).toBe(true);
  expect(text("host")).toBe("xn--pple-43d.com");
  expect(text("url")).toBe("https://good.example@xn--pple-43d.com/%3Cimg%20src=x%3E?q=1");
  const open = dialog()!.querySelector("a")!;
  expect(open.getAttribute("href")).toBe(text("url")!);
  expect([open.target, open.rel]).toEqual(["", "noopener noreferrer"]);
  expect(dialog()!.querySelector("img")).toBeNull();
  expect(dialog()!.getAttribute("aria-describedby")).toBe(dialog()!.querySelector(".brook-link-url")!.id);
});

test("confirmLinks: a page of its own origin, a fragment and an allowed link go through", () => {
  for (const href of ["/about", "#top", "https://app.example/x", "?q"]) expect([href, click(href)]).toEqual([href, false]);
  const seen: string[] = [];
  const allow = (url: URL) => (seen.push(url.host), url.host === "docs.example");
  expect(click("https://docs.example/a", { allow })).toBe(false);
  expect(dialog()).toBeNull();
  expect(click("https://docs.example.evil.test/", { allow })).toBe(true);
  click("/about", { allow });
  expect(seen).toEqual(["docs.example", "docs.example.evil.test"]);
});

test("confirmLinks: other schemes are asked about; script and unreadable addresses are dropped", () => {
  for (const href of ["mailto:a@b.example", "tel:123", "//other.example/x", "http://app.example/"]) {
    expect([href, click(href)]).toEqual([href, true]);
    expect([href, dialog() !== null]).toEqual([href, true]);
    dialog()!.remove();
  }
  for (const href of ["javascript:alert(1)", " JaVa\nScript:alert(1)", "data:text/html,x", "http://["]) {
    expect([href, click(href, { allow: () => true })]).toEqual([href, true]);
    expect(dialog()).toBeNull();
  }
});

test("confirmLinks: a click with a modifier opens a new tab, and one already handled is left alone", () => {
  click("https://x.example/", {}, { ctrlKey: true });
  expect(dialog()!.querySelector("a")!.target).toBe("_blank");
  dialog()!.remove();
  click("https://x.example/", {}, { defaultPrevented: true });
  expect(dialog()).toBeNull();
});

test("confirmLinks: labels, and Cancel removes the dialog", async () => {
  click("https://x.example/", { labels: { title: "Link \u00f6ffnen?", message: "Ziel:", open: "\u00d6ffnen", cancel: "Abbrechen" } });
  expect(["title", "message", "open", "cancel"].map(text)).toEqual(["Link \u00f6ffnen?", "Ziel:", "\u00d6ffnen", "Abbrechen"]);
  expect(dialog()!.getAttribute("aria-label")).toBe("Link \u00f6ffnen?");
  dialog()!.querySelector("button")!.click();
  await frames();
  expect(dialog()).toBeNull();
});

parserTest("confirmLinks: as the `onLinkClick` of a renderer", async () => {
  const { client, host } = message({ onLinkClick: confirmLinks().onLinkClick });
  client.append("[x](https://x.example/a)\n");
  client.finalize();
  await frames();
  const event = new (win as any).MouseEvent("click", { bubbles: true, cancelable: true });
  host.querySelector("a")!.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(text("url")).toBe("https://x.example/a");
  expect(dialog()!.querySelector("a")!.target).toBe("_blank");
});

test("confirmLinks: middleClick covers the middle button only, until stopped", () => {
  root.innerHTML = `<p><a href="https://x.example/"><b>in</b></a></p>`;
  const outside = document.createElement("a");
  outside.href = "https://x.example/";
  document.body.append(outside);
  const stop = enhance(document.body, [confirmLinks().middleClick]);
  const press = (el: Element, button: number) => {
    const event = new (win as any).MouseEvent("auxclick", { button, bubbles: true, cancelable: true });
    el.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const inner = root.querySelector("b")!;
  expect([press(inner, 2), press(outside, 1), dialog()]).toEqual([false, false, null]);
  expect(press(inner, 1)).toBe(true);
  expect(dialog()!.querySelector("a")!.target).toBe("_blank");
  dialog()!.remove();
  stop();
  expect(press(inner, 1)).toBe(false);
});

test("confirmLinks: an `allow` that throws does not let the link through", () => {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  const allow = () => {
    throw new Error("boom");
  };
  expect(click("https://x.example/", { allow })).toBe(true);
  expect(text("url")).toBe("https://x.example/");
  expect(logged).toHaveBeenCalledTimes(1);
  logged.mockRestore();
});

test("confirmLinks: `close`, or stopping `middleClick`, closes the dialog", async () => {
  const links = confirmLinks();
  root.innerHTML = `<a href="https://x.example/">x</a>`;
  const element = root.querySelector("a")!;
  const ask = () => {
    links.onLinkClick(new (win as any).MouseEvent("click", { cancelable: true }), { href: element.href, element });
    expect(dialog()!.open).toBe(true);
  };
  links.close();
  ask();
  links.close();
  await frames();
  expect(dialog()).toBeNull();

  const elsewhere = document.createElement("div");
  document.body.append(elsewhere);
  const stopElsewhere = enhance(elsewhere, [links.middleClick]);
  const stop = enhance(root, [links.middleClick]);
  ask();
  stopElsewhere();
  expect(dialog()!.open).toBe(true);
  // An unmount may take the message away first.
  root.remove();
  stop();
  await frames();
  expect(dialog()).toBeNull();
});

test("confirmLinks: the focus goes to the link that took the place of the first", async () => {
  const links = confirmLinks();
  const html = `<a href="https://x.example/">1</a><a href="https://x.example/">2</a>`;
  root.innerHTML = html;
  const element = root.querySelectorAll("a")[1];
  links.onLinkClick(new (win as any).MouseEvent("click", { cancelable: true }), { href: element.href, element });
  root.innerHTML = html;
  links.close();
  await frames();
  expect(document.activeElement).toBe(root.querySelectorAll("a")[1]);
});
