/**
 * `brookmd/enhance`: post-close DOM enhancers (math typesetting, diagrams,
 * table export) for every renderer. brookmd stays zero-dep: you pass in your own KaTeX or Mermaid.
 *
 * ```ts
 * const stop = enhance(threadElement, [
 *   katexEnhancer(katex),
 *   mermaidEnhancer(() => import("mermaid")),
 *   tableToolbar(),
 * ]);
 * ```
 *
 * One call covers everything under `root`, including messages added later. It
 * only reads the DOM the renderers produce, so it works the same over React, Vue,
 * Svelte, Solid, the custom element, `mountBrookMarkdown` and server output.
 *
 * ## Which content is enhanced
 *
 * Anything inside a brookmd block wrapper (`.brook-block`, `.brook-math-block`,
 * `.brook-mermaid-block`, `.brook-code-block`) that is not still open. A block
 * streams as raw source and is enhanced once, after it closes; math in a long
 * open list therefore stays raw until the list ends. HTML with no wrapper of its
 * own (`renderToString` output, a block-kind override) is left alone: put it in a
 * `<div class="brook-block">` to opt it in.
 *
 * ## Why the source is hidden, not replaced
 *
 * With `components` set, React owns the text inside a `.math` node and will throw
 * if it is gone when React next updates it. So output always goes in a sibling
 * and the source element is only hidden. That also keeps the source at hand, to
 * notice that it changed and to restore it.
 */

/** Passed to {@link Enhancer.apply}. */
export interface EnhanceContext {
  /** Aborts when the element is removed, its text changes, its block reopens, or
   *  enhancing stops. Check it after every `await`. */
  readonly signal: AbortSignal;
  /** The brookmd block wrapper the element sits in. */
  readonly block: HTMLElement;
  /** The element's text, without anything another enhancer added inside it. */
  readonly source: string;
  /**
   * Show `output` in place of the element: inserts it right after and hides the
   * element. Undone automatically. Does nothing once `signal` has aborted. Pass
   * `target` to replace an ancestor instead, such as the `<pre>` around a `<code>`.
   */
  replace(output: HTMLElement, target?: HTMLElement): void;
}

export interface Enhancer {
  /** Used in error messages. */
  name: string;
  /** Matched against closed blocks and their descendants. */
  selector: string;
  /**
   * Called once per matching element, and again only if its text changes. Return
   * a cleanup function for whatever you add yourself. Do not edit the element's
   * own children: a framework may own them. Use `ctx.replace`.
   */
  apply(el: HTMLElement, ctx: EnhanceContext): void | (() => void);
  /** Called once with the root when enhancing starts, for listeners that cover
   *  the whole root. Returns its own cleanup. */
  connect?(root: HTMLElement): void | (() => void);
}

const BLOCK = ".brook-block,.brook-code-block,.brook-math-block,.brook-mermaid-block";
const OPEN = ".brook-open,.brook-streaming";
/** On every `ctx.replace` output, so it is never itself taken for source. */
const OUTPUT_CLASS = "brook-enhanced";
const OUTPUT = "." + OUTPUT_CLASS;

/** Longest stretch of work per frame. Opening a long history can queue hundreds
 *  of formulas; past this the rest waits for the next frame. */
const FRAME_BUDGET_MS = 12;

interface Applied {
  el: HTMLElement;
  /** Index into the enhancer list. */
  index: number;
  /** The text it was applied to: a mismatch means the element must be redone. */
  source: string;
  abort: AbortController;
  undo: (() => void)[];
}

const isElement = (node: Node): node is HTMLElement => node.nodeType === 1;

/** `el`'s text minus enhancer output nested in it (typeset math in a table). */
function sourceText(el: Element): string {
  if (!el.querySelector(OUTPUT)) return el.textContent ?? "";
  const copy = el.cloneNode(true) as Element;
  for (const out of copy.querySelectorAll(OUTPUT)) out.remove();
  return copy.textContent ?? "";
}

/** Hide `el` inline, so it works without the theme. Returns the undo. */
function hide(el: HTMLElement): () => void {
  const value = el.style.getPropertyValue("display");
  const priority = el.style.getPropertyPriority("display");
  el.style.setProperty("display", "none", "important");
  return () => {
    if (value) el.style.setProperty("display", value, priority);
    else el.style.removeProperty("display");
    if (!el.getAttribute("style")) el.removeAttribute("style");
  };
}

/**
 * Apply `enhancers` to every closed brookmd block under `root`, now and as
 * content arrives. Returns a function that stops and restores the original DOM.
 *
 * Work per update depends on what changed, never on how long the thread is.
 */
export function enhance(root: HTMLElement, enhancers: readonly Enhancer[]): () => void {
  // Copied: `index` below must keep meaning the same enhancer.
  const list = [...enhancers];
  /** Per enhancer: the elements it has handled. */
  const applied = list.map(() => new WeakMap<Element, Applied>());
  /** The same records by block, to find what a removed or reopened block held. */
  const byBlock = new Map<Element, Set<Applied>>();
  const dirty = new Set<Element>();
  let cancelFrame: (() => void) | null = null;
  let stopped = false;

  function schedule(): void {
    if (cancelFrame || stopped || dirty.size === 0) return;
    if (typeof requestAnimationFrame === "function") {
      const id = requestAnimationFrame(drain);
      cancelFrame = () => cancelAnimationFrame(id);
    } else {
      const id = setTimeout(drain, 16);
      cancelFrame = () => clearTimeout(id);
    }
  }

  function blockOf(node: Node): Element | null {
    const el = isElement(node) ? node : node.parentElement;
    const block = el?.closest(BLOCK);
    return block && root.contains(block) ? block : null;
  }

  /** Queue `el` and the blocks inside it. An open one is left out without looking
   *  inside: it is re-queued by the class change (or new node) that closes it. */
  function queueWithin(el: Element): void {
    if (el.matches(OPEN)) return;
    if (el.matches(BLOCK)) dirty.add(el);
    for (const block of el.querySelectorAll(BLOCK)) dirty.add(block);
  }

  function note(records: MutationRecord[]): void {
    for (const r of records) {
      const block = blockOf(r.target);
      if (block?.closest(OPEN)) {
        // The streaming tail, on every token. Constant work: nothing in it has
        // been enhanced unless it was closed before and reopened.
        if (byBlock.has(block)) dirty.add(block);
        continue;
      }
      if (block) dirty.add(block);
      if (r.type === "attributes") {
        // A wrapper that just closed: blocks nested in it were skipped until now.
        if (r.target === block) queueWithin(block);
        continue;
      }
      for (const node of r.addedNodes) if (isElement(node)) queueWithin(node);
      if (byBlock.size === 0) continue;
      for (const node of r.removedNodes) {
        if (!isElement(node)) continue;
        if (byBlock.has(node)) dirty.add(node);
        // The replaced streaming tail again: do not walk what it contained.
        if (node.matches(OPEN)) continue;
        for (const inner of node.querySelectorAll(BLOCK)) if (byBlock.has(inner)) dirty.add(inner);
      }
    }
  }

  function undo(record: Applied, block: Element): void {
    record.abort.abort();
    applied[record.index].delete(record.el);
    const records = byBlock.get(block);
    records?.delete(record);
    if (records?.size === 0) byBlock.delete(block);
    for (const fn of record.undo.reverse()) attempt(record.index, fn);
  }

  /** One failing enhancer must not stop the others, or the observer. */
  function attempt<T>(index: number, fn: () => T): T | undefined {
    try {
      return fn();
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(`brookmd/enhance: "${list[index].name}" threw`, err);
      return undefined;
    }
  }

  function apply(index: number, el: HTMLElement, block: HTMLElement): void {
    const abort = new AbortController();
    const record: Applied = { el, index, source: sourceText(el), abort, undo: [] };
    applied[index].set(el, record);
    let records = byBlock.get(block);
    if (!records) byBlock.set(block, (records = new Set()));
    records.add(record);
    const cleanup = attempt(index, () =>
      list[index].apply(el, {
        signal: abort.signal,
        block,
        source: record.source,
        replace(output, target = el) {
          if (abort.signal.aborted) return;
          output.classList.add(OUTPUT_CLASS);
          target.after(output);
          record.undo.push(() => output.remove(), hide(target));
        },
      }),
    );
    if (cleanup) record.undo.push(cleanup);
  }

  function visit(block: HTMLElement): void {
    const live = root.contains(block) && !block.closest(OPEN);
    for (const record of [...(byBlock.get(block) ?? [])]) {
      if (!live || !block.contains(record.el) || record.source !== sourceText(record.el)) {
        undo(record, block);
      }
    }
    if (!live) return;
    for (let i = 0; i < list.length; i++) {
      const { selector } = list[i];
      const found = [...block.querySelectorAll<HTMLElement>(selector)];
      if (block.matches(selector)) found.unshift(block);
      for (const el of found) {
        if (applied[i].has(el) || el.closest(OUTPUT) || el.closest(OPEN)) continue;
        apply(i, el, (blockOf(el) ?? block) as HTMLElement);
      }
    }
  }

  function drain(): void {
    cancelFrame = null;
    note(observer.takeRecords());
    const start = performance.now();
    for (const block of dirty) {
      dirty.delete(block);
      visit(block as HTMLElement);
      if (performance.now() - start > FRAME_BUDGET_MS) break;
    }
    // Everything recorded since the call above is our own doing.
    observer.takeRecords();
    schedule();
  }

  const observer = new MutationObserver((records) => {
    note(records);
    schedule();
  });
  observer.observe(root, {
    childList: true,
    subtree: true,
    // React updates a lone text child in place, with no childList record.
    characterData: true,
    attributes: true,
    attributeFilter: ["class"],
  });
  const disconnects = list.map((e, i) => attempt(i, () => e.connect?.(root)));

  queueWithin(root);
  // Synchronously, so existing content is not painted raw first.
  drain();

  return () => {
    if (stopped) return;
    stopped = true;
    cancelFrame?.();
    observer.disconnect();
    for (const [block, records] of [...byBlock]) for (const record of [...records]) undo(record, block);
    disconnects.forEach((fn, i) => fn && attempt(i, fn));
  };
}

// ---- math -------------------------------------------------------------------

/** The part of KaTeX that is used. Pass the `katex` module itself. */
export interface KatexLike {
  render(tex: string, element: HTMLElement, options?: object): void;
}

export interface KatexEnhancerOptions {
  /** KaTeX options, over the defaults: `throwOnError: false`, `trust: false`,
   *  `strict: "ignore"`, `maxExpand: 1000`, `maxSize: 50`. The LaTeX is
   *  model-written, so think twice before setting `trust`. */
  options?: object;
  /** A formula KaTeX could not parse. Its source stays readable. */
  onError?: (error: Error, tex: string) => void;
}

const isDisplay = (el: Element): boolean => el.classList.contains("math-display");

/** The formula as markdown source, delimiters included. */
function delimited(tex: string, display: boolean): string {
  return display ? `$$${tex}$$` : `$${tex}$`;
}

const toError = (err: unknown): Error => (err instanceof Error ? err : new Error(String(err)));

/**
 * Typeset math with your KaTeX. Import KaTeX's stylesheet yourself.
 *
 * Copying a selection that includes typeset math puts its LaTeX source on the
 * clipboard, in `$…$` or `$$…$$`, instead of KaTeX's visual markup.
 */
export function katexEnhancer(katex: KatexLike, { options, onError }: KatexEnhancerOptions = {}): Enhancer {
  const settings: Record<string, unknown> = {
    throwOnError: false,
    trust: false,
    strict: "ignore",
    maxExpand: 1000,
    // In em. KaTeX's default is unlimited, which lets one \rule cover the page.
    maxSize: 50,
    ...options,
  };
  return {
    name: "katex",
    selector: ".math",
    apply(el, ctx) {
      const tex = ctx.source;
      if (!tex.trim()) return;
      const display = isDisplay(el);
      // Same tag as the source, so a `<div>` never lands inside a `<p>`.
      const out = el.ownerDocument.createElement(el.tagName === "DIV" ? "div" : "span");
      out.className = display ? "brook-math-output brook-math-output-display" : "brook-math-output";
      try {
        // KaTeX writes `\gdef` definitions into `macros`. A fresh object per call
        // keeps one message from redefining commands in the next.
        katex.render(tex, out, { ...settings, displayMode: display, macros: { ...(settings.macros as object) } });
      } catch (err) {
        onError?.(toError(err), tex);
        return;
      }
      // With `throwOnError: false` a formula that does not parse comes back as its
      // own source, in red, with the message in `title`.
      const failed = out.querySelector(".katex-error");
      if (failed) onError?.(new Error(failed.getAttribute("title") ?? "KaTeX could not parse this formula"), tex);
      sources.set(out, delimited(tex, display));
      ctx.replace(out);
    },
    connect(root) {
      // On the document: the event of a page-wide selection never enters `root`.
      const doc = root.ownerDocument;
      doc.addEventListener("copy", copyWithSource);
      return () => doc.removeEventListener("copy", copyWithSource);
    },
  };
}

/** Typeset output → markdown source, for the copy handler. Not an attribute: raw
 *  HTML in a message could set one, and so choose what a copy yields. */
const sources = /* @__PURE__ */ new WeakMap<Element, string>();

function copyWithSource(ev: ClipboardEvent): void {
  const target = ev.target as HTMLElement | null;
  // A form field copies its own text, whatever the page selection is.
  if (ev.defaultPrevented || !ev.clipboardData) return;
  if (target?.isContentEditable || target?.closest?.("input,textarea")) return;
  const doc = target?.ownerDocument ?? document;
  const selection = doc.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;

  // Cloned, because widening it would move the visible selection.
  const range = selection.getRangeAt(0).cloneRange();
  const outputAt = (node: Node): Element | null => {
    const out = (isElement(node) ? node : node.parentElement)?.closest(OUTPUT);
    return out && sources.has(out) ? out : null;
  };
  // Part of a formula has no source of its own: take all of it.
  const first = outputAt(range.startContainer);
  const last = outputAt(range.endContainer);
  if (first) range.setStartBefore(first);
  if (last) range.setEndAfter(last);

  const ancestor = range.commonAncestorContainer;
  const scope = isElement(ancestor) ? ancestor : ancestor.parentElement;
  const live = [...(scope?.querySelectorAll(OUTPUT) ?? [])].filter((out) => range.intersectsNode(out));
  if (!live.some((out) => sources.has(out))) return;
  const fragment = range.cloneContents();
  // The clone holds the same outputs in the same order; pair them up by position.
  const clones = [...fragment.querySelectorAll(OUTPUT)];
  if (clones.length !== live.length) return;
  clones.forEach((clone, i) => {
    const source = sources.get(live[i]);
    if (source === undefined) return;
    const text = doc.createElement(clone.tagName === "DIV" ? "p" : "span");
    text.textContent = source;
    clone.replaceWith(text);
  });
  // The hidden sources came along too, and so did chrome nobody meant to select.
  for (const el of fragment.querySelectorAll<HTMLElement>("*")) {
    if (el.style?.display === "none" || el.matches("button,.brook-math-header")) el.remove();
  }

  const html = doc.createElement("div");
  html.append(fragment);
  ev.clipboardData.setData("text/plain", plainText(html));
  ev.clipboardData.setData("text/html", html.innerHTML);
  ev.preventDefault();
}

const PARAGRAPH_TAGS = /^(P|H[1-6]|PRE|BLOCKQUOTE|TABLE)$/;
const GAP_PARENTS = /^(TABLE|THEAD|TBODY|TFOOT|TR|UL|OL)$/;
const LINE_TAGS = /^(DIV|UL|OL|LI|TR|SECTION|DETAILS|SUMMARY|HR)$/;

/** What a browser would put on the clipboard as text: `textContent`, but with the
 *  line breaks that block elements imply. */
function plainText(root: Node): string {
  let out = "";
  let breaks = 0;
  const lineBreak = (n: number): void => {
    breaks = Math.max(breaks, n);
  };
  const write = (text: string): void => {
    if (!text) return;
    if (breaks && out) out = out.replace(/ +$/, "") + "\n".repeat(breaks);
    breaks = 0;
    out += text;
  };
  const walk = (node: Node, pre: boolean): void => {
    if (node.nodeType === 3) {
      let text = node.nodeValue ?? "";
      // Formatting between rows, cells and items, which no browser copies.
      if (GAP_PARENTS.test(node.parentElement?.tagName ?? "") && !text.trim()) return;
      if (!pre) {
        text = text.replace(/[ \t\r\n\f]+/g, " ");
        if (breaks || out === "" || /\s$/.test(out)) text = text.replace(/^ /, "");
      }
      write(text);
      return;
    }
    if (!isElement(node)) return;
    const tag = node.tagName.toUpperCase();
    if (tag === "STYLE" || tag === "SCRIPT") return;
    if (tag === "BR") {
      write("\n");
      return;
    }
    const around = PARAGRAPH_TAGS.test(tag) ? 2 : LINE_TAGS.test(tag) ? 1 : 0;
    lineBreak(around);
    if ((tag === "TD" || tag === "TH") && node.previousElementSibling) write("\t");
    for (const child of node.childNodes) walk(child, pre || tag === "PRE");
    lineBreak(around);
  };
  walk(root, false);
  return out.replace(/\s+$/, "");
}

// ---- diagrams ---------------------------------------------------------------

/** The part of Mermaid (10 or later) that is used. Pass the module itself. */
export interface MermaidLike {
  initialize(config: object): void;
  render(id: string, text: string, container?: Element): Promise<{ svg: string }>;
}

export type MermaidLoader = () => Promise<MermaidLike | { default: MermaidLike }>;

export interface MermaidEnhancerOptions {
  /** Mermaid config, over the defaults: `startOnLoad: false`,
   *  `securityLevel: "strict"`, `suppressErrorRendering: true`. The diagram is
   *  model-written, so think twice before loosening `securityLevel`. */
  config?: object;
  /** Mermaid did not load, or could not draw this diagram. The source stays
   *  visible, with the class `brook-mermaid-error`. */
  onError?: (error: Error, source: string) => void;
}

let diagramCount = 0;

/**
 * Draw Mermaid diagrams with your Mermaid. Pass a loader
 * (`() => import("mermaid")`) to fetch it only when a diagram first appears.
 */
export function mermaidEnhancer(
  mermaid: MermaidLike | MermaidLoader,
  { config, onError }: MermaidEnhancerOptions = {},
): Enhancer {
  let ready: Promise<MermaidLike> | null = null;
  /** Mermaid keeps global state while drawing, so diagrams take turns. */
  let queue: Promise<void> = Promise.resolve();

  async function load(): Promise<MermaidLike> {
    const mod = typeof mermaid === "function" ? await mermaid() : mermaid;
    const lib = "default" in mod ? mod.default : mod;
    lib.initialize({ startOnLoad: false, securityLevel: "strict", suppressErrorRendering: true, ...config });
    return lib;
  }

  async function draw(el: HTMLElement, ctx: EnhanceContext): Promise<void> {
    if (ctx.signal.aborted) return;
    const source = ctx.source;
    const doc = el.ownerDocument;
    const pre = el.closest("pre") ?? el;
    // Mermaid measures text, so it needs an attached element with layout. Giving
    // it our own also means nothing it leaves behind outlives this call.
    const stage = doc.createElement("div");
    stage.setAttribute("aria-hidden", "true");
    stage.style.cssText = `position:fixed;top:0;left:0;height:0;overflow:hidden;visibility:hidden;pointer-events:none;width:${pre.clientWidth || 640}px`;
    try {
      // A failed load is not cached: the next diagram tries again.
      const lib = await (ready ??= load().catch((err) => {
        ready = null;
        throw err;
      }));
      if (ctx.signal.aborted) return;
      doc.body.append(stage);
      // Not the block id, which repeats between messages. The random part covers
      // a second copy of this module on the page.
      const id = `brookmermaid${++diagramCount}x${Math.random().toString(36).slice(2, 8)}`;
      const { svg } = await lib.render(id, source, stage);
      if (ctx.signal.aborted) return;
      const out = doc.createElement("div");
      out.className = "brook-mermaid-output";
      // Sanitized by Mermaid itself unless `config` sets securityLevel "loose".
      out.innerHTML = svg;
      ctx.replace(out, pre);
    } catch (err) {
      if (ctx.signal.aborted) return;
      pre.classList.add("brook-mermaid-error");
      ctx.signal.addEventListener("abort", () => {
        pre.classList.remove("brook-mermaid-error");
        if (!pre.className) pre.removeAttribute("class");
      });
      onError?.(toError(err), source);
    } finally {
      stage.remove();
    }
  }

  return {
    name: "mermaid",
    // On the `<code>` itself in every renderer's own block, in static output, and
    // in a fence nested in a list or quote.
    selector: "code.language-mermaid",
    apply(el, ctx) {
      if (!ctx.source.trim()) return;
      queue = queue.then(() => draw(el, ctx)).catch((err) => {
        // Only `onError` itself can get here.
        // eslint-disable-next-line no-console
        console.error("brookmd/enhance: mermaid onError threw", err);
      });
    },
  };
}

// ---- tables -----------------------------------------------------------------

export type TableFormat = "csv" | "tsv" | "markdown";

/** Cell text by row, header first. Math reads as its source (`$x$`), typeset or
 *  not, and an image as its alt text. */
export function tableToRows(table: Element): string[][] {
  return [...table.querySelectorAll("tr")]
    .filter((row) => row.closest("table") === table)
    .map((row) =>
      [...row.children].filter((c) => c.tagName === "TD" || c.tagName === "TH").map((c) => cellText(c).trim()),
    );
}

function cellText(node: Node): string {
  if (node.nodeType === 3) return node.nodeValue ?? "";
  if (!isElement(node) || node.classList.contains(OUTPUT_CLASS)) return "";
  if (node.classList.contains("math")) return delimited(node.textContent ?? "", isDisplay(node));
  if (node.tagName === "BR") return "\n";
  if (node.tagName === "IMG") return node.getAttribute("alt") ?? "";
  return [...node.childNodes].map(cellText).join("");
}

/** What a spreadsheet may run as a formula, full-width forms included. */
const FORMULA_START = /^[=+\-@\t\r\n\uFF1D\uFF0B\uFF0D\uFF20]/;
const NEGATIVE_NUMBER = /^-(\d+|\d{1,3}(,\d{3})+)?(\.\d+)?([eE][+-]?\d+)?%?$/;

function guardFormula(cell: string): string {
  if (!FORMULA_START.test(cell) || (/\d/.test(cell) && NEGATIVE_NUMBER.test(cell))) return cell;
  return "'" + cell;
}

/** RFC 4180: CRLF between records, quotes doubled. `formulaGuard` (default on)
 *  puts a `'` before cells a spreadsheet would run as a formula. */
export function toCsv(rows: readonly (readonly string[])[], { formulaGuard = true } = {}): string {
  const field = (cell: string): string => {
    const text = formulaGuard ? guardFormula(cell) : cell;
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return rows.map((row) => row.map(field).join(",")).join("\r\n");
}

/** Tab-separated, which spreadsheets split into cells on paste. The format cannot
 *  hold a tab or line break inside a cell, so each becomes a space. */
export function toTsv(rows: readonly (readonly string[])[], { formulaGuard = true } = {}): string {
  const field = (cell: string): string =>
    (formulaGuard ? guardFormula(cell) : cell).replace(/\r\n|[\t\r\n]/g, " ");
  return rows.map((row) => row.map(field).join("\t")).join("\n");
}

/** A GFM table with the first row as its header. */
export function toMarkdownTable(rows: readonly (readonly string[])[]): string {
  if (rows.length === 0) return "";
  const width = Math.max(1, ...rows.map((row) => row.length));
  const field = (cell: string): string =>
    // Backslashes right before a pipe are doubled, or they would unescape it.
    cell.replace(/(\\*)\|/g, "$1$1\\|").replace(/\r\n|[\r\n]/g, " ");
  const line = (row: readonly string[]): string =>
    `| ${Array.from({ length: width }, (_, i) => field(row[i] ?? "")).join(" | ")} |`;
  const rule = `| ${Array(width).fill("---").join(" | ")} |`;
  return [line(rows[0]), rule, ...rows.slice(1).map(line)].join("\n");
}

export interface TableToolbarLabels {
  /** The button group. Default `"Table actions"`. */
  toolbar?: string;
  /** Default ``(name) => `Copy ${name}` ``, where `name` is "CSV", "TSV" or "Markdown". */
  copy?: (name: string, format: TableFormat) => string;
  /** Default ``(name) => `Download ${name}` ``. */
  download?: (name: string, format: TableFormat) => string;
  /** Shown for a moment after a copy. Default `"Copied"`. */
  copied?: string;
}

export interface TableToolbarOptions {
  /** One copy and one download button each. Default `["csv", "markdown"]`. */
  formats?: readonly TableFormat[];
  /** Default true. */
  copy?: boolean;
  /** Default true. */
  download?: boolean;
  /** Downloaded file name, without the extension. Default `"table"`. */
  fileName?: string;
  labels?: TableToolbarLabels;
  /** See {@link toCsv}. The table is model-written, so leave it on unless the
   *  output never reaches a spreadsheet. Default true. */
  csvFormulaGuard?: boolean;
  onCopy?: (info: { format: TableFormat; text: string; table: HTMLTableElement }) => void;
  /** The clipboard is missing or refused. */
  onError?: (error: Error) => void;
}

const FORMATS: Record<TableFormat, { name: string; ext: string; mime: string }> = {
  csv: { name: "CSV", ext: "csv", mime: "text/csv" },
  tsv: { name: "TSV", ext: "tsv", mime: "text/tab-separated-values" },
  markdown: { name: "Markdown", ext: "md", mime: "text/markdown" },
};

/** Copy and download buttons on every top-level table. */
export function tableToolbar({
  formats = ["csv", "markdown"],
  copy = true,
  download = true,
  fileName = "table",
  labels = {},
  csvFormulaGuard = true,
  onCopy,
  onError,
}: TableToolbarOptions = {}): Enhancer {
  // Read from the page at click time: there is nothing to keep in sync.
  const exportAs = (table: Element, format: TableFormat): string => {
    const rows = tableToRows(table);
    if (format === "markdown") return toMarkdownTable(rows);
    return (format === "csv" ? toCsv : toTsv)(rows, { formulaGuard: csvFormulaGuard });
  };

  return {
    name: "table-toolbar",
    selector: ".brook-block-table table",
    apply(el, ctx) {
      if (el.parentElement?.closest("table")) return;
      const table = el as HTMLTableElement;
      const doc = el.ownerDocument;
      const bar = doc.createElement("div");
      bar.className = "brook-table-toolbar";
      bar.setAttribute("role", "group");
      bar.setAttribute("aria-label", labels.toolbar ?? "Table actions");

      const button = (label: string, onClick: (setLabel: (text: string) => void) => void): void => {
        const btn = doc.createElement("button");
        btn.type = "button";
        const setLabel = (text: string): void => {
          btn.textContent = text;
          btn.setAttribute("aria-label", text);
        };
        setLabel(label);
        btn.addEventListener("click", () => onClick(setLabel));
        bar.append(btn);
      };

      for (const format of copy ? formats : []) {
        const { name } = FORMATS[format];
        const label = labels.copy?.(name, format) ?? `Copy ${name}`;
        let timer: ReturnType<typeof setTimeout> | undefined;
        ctx.signal.addEventListener("abort", () => clearTimeout(timer));
        button(label, async (setLabel) => {
          const text = exportAs(table, format);
          try {
            // Undefined on an insecure origin; the TypeError goes to onError too.
            await navigator.clipboard.writeText(text);
          } catch (err) {
            onError?.(toError(err));
            return;
          }
          if (!ctx.signal.aborted) {
            setLabel(labels.copied ?? "Copied");
            clearTimeout(timer);
            timer = setTimeout(() => setLabel(label), 1500);
          }
          onCopy?.({ format, text, table });
        });
      }

      for (const format of download ? formats : []) {
        const { name, ext, mime } = FORMATS[format];
        button(labels.download?.(name, format) ?? `Download ${name}`, () => {
          // Without the byte order mark Excel reads a CSV as the local code page.
          const text = (format === "csv" ? "\uFEFF" : "") + exportAs(table, format);
          const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
          const link = doc.createElement("a");
          link.href = url;
          link.download = `${fileName}.${ext}`;
          link.click();
          // Not at once: the browser may not have started reading it.
          setTimeout(() => URL.revokeObjectURL(url), 10_000);
        });
      }

      if (!bar.hasChildNodes()) return;
      table.after(bar);
      return () => bar.remove();
    },
  };
}
