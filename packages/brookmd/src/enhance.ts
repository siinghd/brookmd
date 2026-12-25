/**
 * `brookmd/enhance`: post-close DOM enhancers (math typesetting, diagrams, table
 * and code buttons, link confirmation) for every renderer. brookmd stays zero-dep: you pass in your own KaTeX or Mermaid.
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
  /** Aborts when the element is removed, changes (see {@link Enhancer.apply}), its
   *  block reopens, or enhancing stops. Check it after every `await`. */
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
   * Called once per matching element, and again only if its text or `key` changes.
   * Undone when it stops matching `selector`. Return a cleanup function for
   * whatever you add yourself. Do not edit the element's own children: a framework
   * may own them. Use `ctx.replace`.
   */
  apply(el: HTMLElement, ctx: EnhanceContext): void | (() => void);
  /** What the output depends on besides the element's text, such as one of its
   *  classes. */
  key?(el: HTMLElement): string;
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
 *  of formulas; past this the rest waits for the next frame, even within one block.
 *  A single `apply` is never cut short. */
const FRAME_BUDGET_MS = 12;

interface Applied {
  el: HTMLElement;
  /** Index into the enhancer list. */
  index: number;
  /** The text it was applied to: a mismatch means the element must be redone. */
  source: string;
  key: string | undefined;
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

/** Set a style inline, so it works without the theme. Returns the undo. */
function setStyle(el: HTMLElement, name: string, to: string): () => void {
  const value = el.style.getPropertyValue(name);
  const priority = el.style.getPropertyPriority(name);
  el.style.setProperty(name, to, "important");
  return () => {
    if (value) el.style.setProperty(name, value, priority);
    else el.style.removeProperty(name);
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
  /** A visit the frame budget interrupted. */
  let visiting: Iterator<void> | null = null;
  let cancelFrame: (() => void) | null = null;
  let stopped = false;

  function schedule(): void {
    if (cancelFrame || stopped || (dirty.size === 0 && !visiting)) return;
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
    const record: Applied = { el, index, source: sourceText(el), key: keyOf(index, el), abort, undo: [] };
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
          record.undo.push(() => output.remove(), setStyle(target, "display", "none"));
        },
      }),
    );
    if (cleanup) record.undo.push(cleanup);
  }

  const keyOf = (index: number, el: HTMLElement): string | undefined =>
    attempt(index, () => list[index].key?.(el));

  const isStale = ({ el, index, source, key }: Applied): boolean =>
    !el.matches(list[index].selector) || source !== sourceText(el) || key !== keyOf(index, el);

  /** Yields after each `apply`, so that a long list or table can span frames. */
  function* visit(block: HTMLElement): Generator<void> {
    const live = root.contains(block) && !block.closest(OPEN);
    for (const record of [...(byBlock.get(block) ?? [])]) {
      if (!live || !block.contains(record.el) || isStale(record)) undo(record, block);
    }
    if (!live) return;
    for (let i = 0; i < list.length; i++) {
      const { selector } = list[i];
      const found = [...block.querySelectorAll<HTMLElement>(selector)];
      if (block.matches(selector)) found.unshift(block);
      for (const el of found) {
        if (applied[i].has(el) || el.closest(OUTPUT) || el.closest(OPEN)) continue;
        // Any of these may have changed since the last frame; what did is queued again.
        if (!root.contains(el) || !block.contains(el) || !el.matches(selector)) continue;
        apply(i, el, (blockOf(el) ?? block) as HTMLElement);
        yield;
      }
    }
  }

  function drain(): void {
    cancelFrame = null;
    note(observer.takeRecords());
    const start = performance.now();
    do {
      if (!visiting) {
        const [block] = dirty;
        if (!block) break;
        dirty.delete(block);
        visiting = visit(block as HTMLElement);
      }
      if (visiting.next().done) visiting = null;
    } while (performance.now() - start <= FRAME_BUDGET_MS);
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
  /** A formula KaTeX could not parse, one with an unknown command in it, or one that
   *  was not typeset because it could freeze the page. The source stays readable. */
  onError?: (error: Error, tex: string) => void;
}

const isDisplay = (el: Element): boolean => el.classList.contains("math-display");

/** The formula as markdown source, delimiters included. */
function delimited(tex: string, display: boolean): string {
  return display ? `$$${tex}$$` : `$${tex}$`;
}

const toError = (err: unknown): Error => (err instanceof Error ? err : new Error(String(err)));

/** KaTeX's time grows faster than the formula: 10,000 characters take about half a
 *  second, 50,000 over six. */
const MAX_TEX_LENGTH = 10_000;
/** Elements inside elements in the output. Browsers lay these out recursively, and
 *  Chromium's tab crashes somewhere from 750 to 900: `\sqrt{` 150 times. This allows
 *  about 25 nested fractions. */
const MAX_OUTPUT_DEPTH = 200;
/** Tokens a formula's own macros may expand to. */
const MAX_MACRO_OUTPUT = 20_000;
const DEFINES_MACRO = /\\(def|[gex]def|let|futurelet|(re)?newcommand|providecommand)(?![A-Za-z@])/;

/** `maxExpand` for `tex`. It counts expansions, whatever their size, so a formula
 *  that defines macros could still turn 1 kB into minutes of work. */
function expansionLimit(tex: string, maxExpand: number): number {
  if (!DEFINES_MACRO.test(tex)) return maxExpand;
  // Each expansion can double an argument, so no count of them is a safe bound.
  if (tex.includes("#")) throw new Error("Formula not typeset: it defines a macro with parameters");
  return Math.min(maxExpand, Math.floor(MAX_MACRO_OUTPUT / tex.length));
}

function isTooDeep(root: Element): boolean {
  let depth = 0;
  let node: Element = root;
  for (;;) {
    if (node.firstElementChild) {
      node = node.firstElementChild;
      if (++depth > MAX_OUTPUT_DEPTH) return true;
      continue;
    }
    while (!node.nextElementSibling) {
      if (node === root || !node.parentElement || --depth === 0) return false;
      node = node.parentElement;
    }
    node = node.nextElementSibling;
  }
}

/** With `throwOnError: false` KaTeX draws an unknown command in `errorColor` and
 *  says nothing. */
function hasErrorColor(out: HTMLElement, errorColor: string): boolean {
  const probe = out.ownerDocument.createElement("span");
  probe.style.color = errorColor;
  // As the browser writes it, `rgb(204, 0, 0)`; MathML keeps the original.
  const { color } = probe.style;
  for (const el of out.querySelectorAll<HTMLElement>("[mathcolor],[style]")) {
    if (el.getAttribute("mathcolor") === errorColor || (color && el.style?.color === color)) return true;
  }
  return false;
}

/** Keeps model-written math inside its own box: `\smash`, `\kern` and `\rule` can
 *  otherwise paint it anywhere on the page. A formula wider than the column
 *  scrolls. Inline, so that it does not depend on the theme. */
function contain(out: HTMLElement, display: boolean): void {
  // The padding is room for ink past the box, taken back by the margin.
  out.style.cssText =
    "contain:paint;max-width:100%;overflow-x:auto;overflow-y:hidden;" +
    // Not inline-block, which would move the baseline once it can scroll.
    (display ? "display:block" : "display:inline-flex;padding:.5em .25em;margin:-.5em -.25em");
}

/**
 * Typeset math with your KaTeX. Import KaTeX's stylesheet yourself.
 *
 * A formula that could freeze or crash the page is left as source and reported to
 * `onError`: over 10,000 characters, nested too deeply, or defining a macro with
 * parameters. Give KaTeX shared macros in `options.macros`.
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
    // In em. KaTeX's default is unlimited, which lets one \rule fill many screens.
    maxSize: 50,
    ...options,
  };
  return {
    name: "katex",
    selector: ".math",
    key: (el) => String(isDisplay(el)),
    apply(el, ctx) {
      const tex = ctx.source;
      if (!tex.trim()) return;
      const display = isDisplay(el);
      // Same tag as the source, so a `<div>` never lands inside a `<p>`.
      const out = el.ownerDocument.createElement(el.tagName === "DIV" ? "div" : "span");
      out.className = display ? "brook-math-output brook-math-output-display" : "brook-math-output";
      // KaTeX writes `\gdef` definitions into `macros`. A fresh object per call
      // keeps one message from redefining commands in the next.
      const render = (target: HTMLElement, extra?: object): void =>
        katex.render(tex, target, {
          ...settings,
          maxExpand: expansionLimit(tex, settings.maxExpand as number),
          displayMode: display,
          macros: { ...(settings.macros as object) },
          ...extra,
        });
      try {
        if (tex.length > MAX_TEX_LENGTH) throw new Error(`Formula not typeset: over ${MAX_TEX_LENGTH} characters`);
        render(out);
        // Before it is in the page, where the browser would lay it out.
        if (isTooDeep(out)) throw new Error("Formula not typeset: nested too deeply");
      } catch (err) {
        onError?.(toError(err), tex);
        return;
      }
      if (onError) {
        // With `throwOnError: false` a formula that does not parse comes back as its
        // own source, in red, with the message in `title`.
        const failed = out.querySelector(".katex-error");
        if (failed) onError(new Error(failed.getAttribute("title") ?? "KaTeX could not parse this formula"), tex);
        else if (hasErrorColor(out, String(settings.errorColor ?? "#cc0000"))) {
          // The color may be the formula's own. Only strict parsing can tell.
          let error: unknown;
          try {
            render(el.ownerDocument.createElement("span"), { throwOnError: true });
          } catch (err) {
            error = err;
          }
          if (error) onError(toError(error), tex);
        }
      }
      contain(out, display);
      sources.set(out, delimited(tex, display));
      ctx.replace(out);
    },
    connect(root) {
      // On the document: the event of a page-wide selection never enters `root`.
      const doc = root.ownerDocument;
      // A listener of its own: with a shared one, the first root to stop would remove
      // it for all. Only one acts per copy, because it prevents the default.
      const onCopy = (ev: ClipboardEvent): void => copyWithSource(ev);
      doc.addEventListener("copy", onCopy);
      return () => doc.removeEventListener("copy", onCopy);
    },
  };
}

/** Typeset output → markdown source, for the copy handler. Not an attribute: raw
 *  HTML in a message could set one, and so choose what a copy yields. */
const sources = /* @__PURE__ */ new WeakMap<Element, string>();

/**
 * Only the browser knows what a selection reads as: hidden and unselectable text,
 * closed `<details>`, `white-space`, line breaks. So it writes the text here too,
 * with a token in place of each formula, which is then swapped for the
 * source. The page is back as it was before it can be painted.
 */
function copyWithSource(ev: ClipboardEvent): void {
  const target = ev.target as HTMLElement | null;
  // A form field copies its own text, whatever the page selection is.
  if (ev.defaultPrevented || !ev.clipboardData) return;
  if (target?.isContentEditable || target?.closest?.("input,textarea")) return;
  const doc = target?.ownerDocument ?? document;
  const selection = doc.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;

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
  const formulas = [...(scope?.querySelectorAll<HTMLElement>(OUTPUT) ?? [])].filter(
    (out) => sources.has(out) && range.intersectsNode(out),
  );
  if (formulas.length === 0) return;

  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  const undo: (() => void)[] = [];
  /** The page is laid out while it is shorter, which can move what is scrolled. */
  const scrolled = new Map<Element, [left: number, top: number]>();
  /** Token element → the formula it stands for. */
  const tokens = new Map<Element, HTMLElement>();
  // Digits and private-use characters: no `text-transform` changes them.
  const token = (i: number): string => `\uE000${i}\uE001`;
  try {
    for (const header of scope!.querySelectorAll<HTMLElement>(".brook-math-header")) {
      undo.push(setStyle(header, "display", "none"));
    }
    formulas.forEach((out, i) => {
      for (let el = out.parentElement; el && !scrolled.has(el); el = el.parentElement) {
        scrolled.set(el, [el.scrollLeft, el.scrollTop]);
      }
      const mark = doc.createElement("span");
      mark.textContent = token(i);
      if (out.classList.contains("brook-math-output-display")) mark.style.cssText = "display:block;margin:1em 0";
      // Not just invisible: the boxes KaTeX builds would still read as line breaks.
      undo.push(setStyle(out, "display", "none"), () => mark.remove());
      out.before(mark);
      tokens.set(mark, out);
    });
    if (first || last) {
      selection.setBaseAndExtent(range.startContainer, range.startOffset, range.endContainer, range.endOffset);
    }
    const text = selection.toString().replace(/\uE000(\d+)\uE001/g, (all, i) => {
      const out = formulas[+i];
      return out ? sources.get(out)! : all;
    });
    const html = selectedHtml(range, scope!, tokens);
    ev.clipboardData.setData("text/plain", text);
    if (html !== null) ev.clipboardData.setData("text/html", html);
    ev.preventDefault();
  } finally {
    for (const fn of undo.reverse()) fn();
    if (first || last) selection.setBaseAndExtent(anchorNode!, anchorOffset, focusNode!, focusOffset);
    for (const [el, [left, top]] of scrolled) {
      if (el.scrollLeft !== left || el.scrollTop !== top) el.scrollTo({ left, top, behavior: "instant" });
    }
  }
}

/** `range` as HTML, with sources for formulas and without what is not rendered or
 *  not selectable. `null` if the copy cannot be matched up with the page. */
function selectedHtml(range: Range, scope: Element, tokens: Map<Element, HTMLElement>): string | null {
  const view = scope.ownerDocument.defaultView!;
  const html = scope.ownerDocument.createElement("div");
  html.append(range.cloneContents());

  const isLeftOut = (el: Element): boolean => {
    const { display, visibility, userSelect, webkitUserSelect } = view.getComputedStyle(el);
    if (display === "none" || visibility === "hidden" || (userSelect || webkitUserSelect) === "none") return true;
    // Also false for `display: contents`, which has no box but shows its children.
    return display !== "contents" && el.checkVisibility?.() === false;
  };
  const clean = (live: Element, copy: Element): boolean => {
    const from = [...live.children].filter((el) => range.intersectsNode(el));
    const to = [...copy.children];
    if (from.length !== to.length) return false;
    if (live.tagName === "DETAILS" && !live.hasAttribute("open")) {
      // Its content can be bare text, which has no style of its own to check.
      const summary = from.findIndex((el) => el.tagName === "SUMMARY");
      copy.replaceChildren(...(summary < 0 ? [] : [to[summary]]));
    }
    return from.every((el, i) => {
      const out = tokens.get(el);
      if (out) {
        const text = el.ownerDocument.createElement(out.tagName === "DIV" ? "p" : "span");
        text.textContent = sources.get(out)!;
        to[i].replaceWith(text);
        return true;
      }
      if (isLeftOut(el)) {
        to[i].remove();
        return true;
      }
      return clean(el, to[i]);
    });
  };
  return clean(scope, html) ? html.innerHTML : null;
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
   *  model-written, so think twice before loosening `securityLevel`. Keys in
   *  `secure` cannot be set by a diagram; yours are added to Mermaid's own and
   *  `themeCSS`, `fontFamily` and `altFontFamily`. */
  config?: object;
  /** Mermaid did not load, or could not draw this diagram. The source stays
   *  visible, with the class `brook-mermaid-error`. */
  onError?: (error: Error, source: string) => void;
}

/** Config a diagram may not set for itself: Mermaid's own list, and what it copies
 *  into the diagram's CSS as is. */
const SECURE_KEYS = [
  "secure", "securityLevel", "startOnLoad", "maxTextSize", "suppressErrorRendering", "maxEdges",
  "themeCSS", "fontFamily", "altFontFamily",
];

let diagramCount = 0;

/**
 * Draw Mermaid diagrams with your Mermaid. Pass a loader
 * (`() => import("mermaid")`) to fetch it only when a diagram first appears.
 *
 * A diagram cannot draw outside its own box. Its links and images are Mermaid's,
 * though: `urlTransform` does not see them, and an image in a label is requested
 * when the diagram is drawn.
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
    lib.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      suppressErrorRendering: true,
      ...config,
      secure: [...new Set([...SECURE_KEYS, ...((config as { secure?: string[] })?.secure ?? [])])],
    });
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
    stage.style.cssText = `position:fixed;top:0;left:0;height:0;overflow:hidden;visibility:hidden;pointer-events:none;contain:paint;width:${pre.clientWidth || 640}px`;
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
      // The diagram's own styles can say `position: fixed`. This keeps it, and any
      // link in it, inside the message, whatever its `<style>` holds.
      out.style.setProperty("contain", "paint", "important");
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

// ---- toolbars ---------------------------------------------------------------

type AddButton = (label: string, onClick: (setLabel: (text: string) => void) => void) => HTMLButtonElement;

function createToolbar(doc: Document, className: string, label: string): { bar: HTMLElement; button: AddButton } {
  const bar = doc.createElement("div");
  bar.className = className;
  // The labels are not part of the message, with or without the theme.
  bar.style.cssText = "user-select:none;-webkit-user-select:none";
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", label);
  const button: AddButton = (text, onClick) => {
    const btn = doc.createElement("button");
    btn.type = "button";
    const setLabel = (to: string): void => {
      btn.textContent = to;
      btn.setAttribute("aria-label", to);
    };
    setLabel(text);
    btn.addEventListener("click", () => onClick(setLabel));
    bar.append(btn);
    return btn;
  };
  return { bar, button };
}

interface CopyButton {
  label: string;
  copied: string;
  read: () => string;
  onCopy: (text: string) => void;
  onError?: (error: Error) => void;
}

function addCopyButton(button: AddButton, signal: AbortSignal, { label, copied, read, onCopy, onError }: CopyButton): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  signal.addEventListener("abort", () => clearTimeout(timer));
  button(label, async (setLabel) => {
    const text = read();
    try {
      // Undefined on an insecure origin; the TypeError goes to onError too.
      await navigator.clipboard.writeText(text);
    } catch (err) {
      onError?.(toError(err));
      return;
    }
    if (!signal.aborted) {
      setLabel(copied);
      clearTimeout(timer);
      timer = setTimeout(() => setLabel(label), 1500);
    }
    onCopy(text);
  });
}

function saveFile(doc: Document, name: string, text: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
  const link = doc.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  // Not at once: the browser may not have started reading it.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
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

/** `- item`: a list entry after a line break, not a formula worth running. */
const BULLET = /^[-+] [^(|!]*$/;

const looksRunnable = (text: string): boolean =>
  FORMULA_START.test(text) && !(/\d/.test(text) && NEGATIVE_NUMBER.test(text));

/** Also guards after `;` and line breaks inside the cell. Where the list separator
 *  is `;`, a spreadsheet reads our commas as text, so quotes do not start a field
 *  and both characters split the cell. A `"` right after one is written `""`, which is
 *  an empty quoted string there: what follows it is the start of the field. */
function guardFormula(cell: string): string {
  const guarded = cell.replace(/([;\r\n])("*)([^;\r\n]*)/g, (all, before, quotes, text) =>
    looksRunnable(text) && !BULLET.test(text) ? `${before}'${quotes}${text}` : all,
  );
  return looksRunnable(cell) ? "'" + guarded : guarded;
}

const quote = (text: string): string => `"${text.replace(/"/g, '""')}"`;

/** RFC 4180: CRLF between records, quotes doubled. `formulaGuard` (default on)
 *  puts a `'` before text a spreadsheet would run as a formula. */
export function toCsv(rows: readonly (readonly string[])[], { formulaGuard = true } = {}): string {
  const field = (cell: string): string => {
    const text = formulaGuard ? guardFormula(cell) : cell;
    return /[",;\t\r\n]/.test(text) ? quote(text) : text;
  };
  return rows.map((row) => row.map(field).join(",")).join("\r\n");
}

/** Tab-separated, which spreadsheets split into cells on paste. Not every reader
 *  allows a tab or line break inside a cell, so each becomes a space. A cell that
 *  contains `"` is quoted as in CSV: readers strip quotes, and what was inside would
 *  run. */
export function toTsv(rows: readonly (readonly string[])[], { formulaGuard = true } = {}): string {
  const field = (cell: string): string => {
    const text = (formulaGuard ? guardFormula(cell) : cell).replace(/\r\n|[\t\r\n]/g, " ");
    return text.includes('"') ? quote(text) : text;
  };
  return rows.map((row) => row.map(field).join("\t")).join("\n");
}

/** A GFM table with the first row as its header. */
export function toMarkdownTable(rows: readonly (readonly string[])[]): string {
  if (rows.length === 0) return "";
  const width = Math.max(1, ...rows.map((row) => row.length));
  const field = (cell: string): string =>
    // Backslashes right before a pipe are doubled, or they would unescape it.
    // Runs are matched whole: one with no pipe after it is not retried at each `\`.
    cell.replace(/\\+\|?|\|/g, (run) => (run.endsWith("|") ? run.slice(0, -1).repeat(2) + "\\|" : run)).replace(/\r\n|[\r\n]/g, " ");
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
      const { bar, button } = createToolbar(doc, "brook-table-toolbar", labels.toolbar ?? "Table actions");

      for (const format of copy ? formats : []) {
        const { name } = FORMATS[format];
        addCopyButton(button, ctx.signal, {
          label: labels.copy?.(name, format) ?? `Copy ${name}`,
          copied: labels.copied ?? "Copied",
          read: () => exportAs(table, format),
          onCopy: (text) => onCopy?.({ format, text, table }),
          onError,
        });
      }

      for (const format of download ? formats : []) {
        const { name, ext, mime } = FORMATS[format];
        button(labels.download?.(name, format) ?? `Download ${name}`, () => {
          // Without the byte order mark Excel reads a CSV as the local code page.
          const text = (format === "csv" ? "\uFEFF" : "") + exportAs(table, format);
          saveFile(doc, `${fileName}.${ext}`, text, mime);
        });
      }

      if (!bar.hasChildNodes()) return;
      table.after(bar);
      return () => bar.remove();
    },
  };
}

// ---- code -------------------------------------------------------------------

export interface CodeToolbarLabels {
  /** The button group. Default `"Code actions"`. */
  toolbar?: string;
  /** Default `"Copy"`. */
  copy?: string;
  /** Shown for a moment after a copy. Default `"Copied"`. */
  copied?: string;
  /** Default `"Download"`. */
  download?: string;
  /** The line-wrap toggle; its state is in `aria-pressed`. Default `"Wrap"`. */
  wrap?: string;
  /** Default `"Expand"`. */
  expand?: string;
  /** Default `"Collapse"`. */
  collapse?: string;
}

/** The code block a callback is about. */
export interface CodeInfo {
  /** The code, exactly as copied. */
  text: string;
  /** From the fence, so model-written. `""` if it named none. */
  language: string;
  element: HTMLElement;
}

export interface CodeToolbarOptions {
  /** Default true: takes the place of the renderer's own Copy button, so there is
   *  one, with your label. False leaves the renderer's as it is. */
  copy?: boolean;
  /** Default true. */
  download?: boolean;
  /** Downloaded file name, without the extension, which follows from the language
   *  (`txt` if unknown). Made safe for a file system. Default `"code"`. */
  fileName?: string | ((info: CodeInfo) => string);
  /** A button that wraps long lines. Default false. */
  wrap?: boolean;
  /** Start with long lines wrapped, with or without the button. Default false. */
  wrapped?: boolean;
  /** In pixels. Taller code scrolls inside this height and gets an Expand button.
   *  Default: no limit. */
  maxHeight?: number;
  /** Drawn by `brookmd/styles.css`, outside the text: never copied or selected.
   *  Default false. */
  lineNumbers?: boolean;
  labels?: CodeToolbarLabels;
  onCopy?: (info: CodeInfo) => void;
  /** The clipboard is missing or refused. */
  onError?: (error: Error) => void;
}

/** One file extension per group, then the other names of the language. Windows batch
 *  files are left out on purpose: a double click would run what a model wrote. */
const EXTENSIONS =
  "js javascript mjs cjs node|jsx|ts typescript mts cts|tsx|py python python3|rb ruby|rs rust|go golang|java|" +
  "kt kotlin|swift|c|h|cpp c++ cc cxx hpp|cs csharp c#|fs fsharp f#|m objc objectivec objective-c|php|" +
  "sh bash shell zsh|fish|ps1 powershell pwsh|sql mysql postgres postgresql sqlite|html htm|xml|svg|css|scss|sass|" +
  "less|json jsonc|json5|yaml yml|toml|ini|md markdown|tex latex math|lua|pl perl|r|dart|scala|hs haskell|" +
  "ex elixir|erl erlang|clj clojure|zig|nix|tf hcl terraform|graphql gql|proto protobuf|vue|svelte|diff|patch|" +
  "csv|tsv|dockerfile docker|mk makefile make|jl julia|sol solidity|groovy|asm|wat";

function extensionOf(language: string): string {
  const name = language.toLowerCase();
  for (const group of EXTENSIONS.split("|")) {
    const names = group.split(" ");
    if (names.includes(name)) return names[0];
  }
  return "txt";
}

/** `name` may be built from the message: no folders, no hidden files, no invisible
 *  characters that make `exe.txt` out of `txt.exe`, no Windows device names. */
function safeFileName(name: string): string {
  const safe = Array.from(name.slice(0, 200))
    .slice(0, 100)
    .join("")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff<>:"/\\|?*]+/g, "-")
    .replace(/^[\s.-]+|[\s.-]+$/g, "");
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(safe) ? `_${safe}` : safe || "code";
}

function languageOf(code: HTMLElement, header: Element | null | undefined): string {
  // Highlighted code has no language on it, only in the header, which says "text"
  // for none.
  const label = header?.querySelector(".brook-code-lang")?.textContent ?? "";
  return code.getAttribute("data-lang") ?? /(?:^|\s)language-(\S+)/.exec(code.className)?.[1] ?? (label === "text" ? "" : label);
}

/** Read by the theme, for the width of the line numbers. */
const DIGITS = "--brook-digits";

/** How many rows each line of `code` takes up on screen. Yields after each line:
 *  measuring thousands of them takes many frames' worth of time. */
function* rowsPerLine(code: HTMLElement): Generator<void, number[]> {
  const doc = code.ownerDocument;
  const style = doc.defaultView!.getComputedStyle(code);
  // The box of a line reaches from the top of the text in its first row to the bottom
  // of that in its last, without the spacing around it. So one row is as high as the
  // text, about 1.2em in any font, and only each further one as high as the rows are.
  const textHeight = parseFloat(style.fontSize) * 1.2;
  const rowHeight = parseFloat(style.lineHeight) || textHeight;
  const rows: number[] = [];
  const range = doc.createRange();
  let started = false;
  const endLine = (): void => {
    const height = started ? range.getBoundingClientRect().height : 0;
    rows.push(1 + Math.max(0, Math.round((height - textHeight) / rowHeight)));
    started = false;
  };
  const walker = doc.createTreeWalker(code, 4 /* text nodes */);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.nodeValue!;
    for (let from = 0; from < text.length; ) {
      const newline = text.indexOf("\n", from);
      const to = newline < 0 ? text.length : newline;
      if (to > from) {
        if (!started) range.setStart(node, from);
        range.setEnd(node, to);
        started = true;
      }
      if (newline >= 0) {
        endLine();
        yield;
      }
      from = to + 1;
    }
  }
  if (started) endLine();
  return rows;
}

/**
 * Buttons for every code block: copy and download, and if you ask for them line
 * wrap, a height limit with Expand, and line numbers. In the header of the
 * renderer's code block, or below a fence that has none (in a list or quote).
 * Diagrams (`mermaid` fences) are left alone.
 */
export function codeToolbar({
  copy = true,
  download = true,
  fileName = "code",
  wrap = false,
  wrapped: startWrapped = false,
  maxHeight,
  lineNumbers = false,
  labels = {},
  onCopy,
  onError,
}: CodeToolbarOptions = {}): Enhancer {
  return {
    name: "code-toolbar",
    selector: "pre > code:not(.language-mermaid)",
    apply(el, ctx) {
      if (!ctx.source) return;
      const doc = el.ownerDocument;
      const pre = el.parentElement!;
      const header = el.closest(".brook-code-block")?.querySelector(".brook-code-header");
      const builtInCopy = header?.querySelector<HTMLElement>(".brook-code-copy");
      const info = (): CodeInfo => ({ text: el.textContent ?? "", language: languageOf(el, header), element: el });
      const undo: (() => void)[] = [];
      const { bar, button } = createToolbar(doc, "brook-code-toolbar", labels.toolbar ?? "Code actions");

      let wrapped = false;
      let unwrap: (() => void)[] = [];
      let expandButton: HTMLButtonElement | undefined;
      let limit: (() => void) | undefined;

      const updateExpand = (): void => {
        if (expandButton && limit) {
          expandButton.style.display = pre.scrollHeight > pre.clientHeight + 1 ? "" : "none";
        }
      };

      const drawNumbers = (rows: readonly number[]): void => {
        const lines = ctx.source.replace(/\n$/, "").split("\n").length;
        let numbers = "";
        for (let i = 0; i < lines; i++) numbers += i + 1 + "\n".repeat(rows[i] ?? 1);
        el.setAttribute("data-brook-lines", numbers);
      };

      let frame = 0;
      /** Most code is done at once; very long code over several frames, so that the
       *  page stays responsive. Starting again drops an unfinished count. */
      const updateNumbers = (): void => {
        if (!lineNumbers) return;
        cancelAnimationFrame(frame);
        if (!wrapped) return drawNumbers([]);
        const counting = rowsPerLine(el);
        const count = (): void => {
          const start = performance.now();
          let step = counting.next();
          while (!step.done && performance.now() - start <= FRAME_BUDGET_MS) step = counting.next();
          if (step.done) drawNumbers(step.value);
          else frame = requestAnimationFrame(count);
        };
        count();
      };

      const setWrapped = (on: boolean): void => {
        wrapped = on;
        for (const fn of unwrap) fn();
        unwrap = on
          ? [
              setStyle(pre, "white-space", "pre-wrap"),
              setStyle(pre, "overflow-wrap", "anywhere"),
              // With line numbers the theme makes it as wide as its longest line.
              setStyle(el, "width", "auto"),
            ]
          : [];
      };
      undo.push(() => setWrapped(false));

      const setLimited = (on: boolean): void => {
        limit?.();
        limit = undefined;
        if (!on) return;
        const undoHeight = setStyle(pre, "max-height", `${maxHeight}px`);
        const undoScroll = setStyle(pre, "overflow-y", "auto");
        limit = () => (undoHeight(), undoScroll());
      };
      undo.push(() => setLimited(false));

      if (startWrapped) setWrapped(true);
      if (wrap) {
        const toggle = button(labels.wrap ?? "Wrap", () => {
          setWrapped(!wrapped);
          toggle.setAttribute("aria-pressed", String(wrapped));
          updateNumbers();
          updateExpand();
        });
        toggle.setAttribute("aria-pressed", String(wrapped));
      }
      if (maxHeight !== undefined) {
        setLimited(true);
        const toggle = (expandButton = button(labels.expand ?? "Expand", (setLabel) => {
          setLimited(!limit);
          setLabel(limit ? (labels.expand ?? "Expand") : (labels.collapse ?? "Collapse"));
          toggle.setAttribute("aria-expanded", String(!limit));
          updateExpand();
        }));
        toggle.setAttribute("aria-expanded", "false");
      }
      if (download) {
        button(labels.download ?? "Download", () => {
          const code = info();
          const name = typeof fileName === "function" ? fileName(code) : fileName;
          // Always as plain text: a blob of HTML would run with this page's origin.
          saveFile(doc, `${safeFileName(name)}.${extensionOf(code.language)}`, code.text, "text/plain");
        });
      }
      if (copy) {
        if (builtInCopy) undo.push(setStyle(builtInCopy, "display", "none"));
        addCopyButton(button, ctx.signal, {
          label: labels.copy ?? "Copy",
          copied: labels.copied ?? "Copied",
          read: () => info().text,
          onCopy: (text) => onCopy?.({ ...info(), text }),
          onError,
        });
      }

      if (lineNumbers) {
        const digits = String(ctx.source.split("\n").length).length;
        undo.push(setStyle(el, DIGITS, String(digits)), () => el.removeAttribute("data-brook-lines"));
        // Before anything is measured, wrapped or not: the theme makes room for the
        // numbers only where the attribute is, and that decides where lines wrap.
        drawNumbers([]);
      }
      if (bar.hasChildNodes()) {
        if (builtInCopy) builtInCopy.before(bar);
        else if (header) header.append(bar);
        else pre.after(bar);
        undo.push(() => bar.remove());
      }

      if (expandButton || (lineNumbers && (wrap || startWrapped))) {
        // Reports the first size too, also of a block that starts out hidden, and
        // after the browser has laid it out: measuring here would make it do so again
        // for every block.
        let size = "";
        const resized = new ResizeObserver(() => {
          updateExpand();
          // The height too: another font or text size moves the line breaks.
          const now = `${pre.clientWidth} ${el.offsetHeight}`;
          if (!wrapped || !pre.clientWidth || now === size) return;
          // Before the first paint. Later on a frame later: fewer numbers can make the
          // block lower, which the browser reports as an error from inside an observer.
          if (!size) updateNumbers();
          else {
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(updateNumbers);
          }
          size = now;
        });
        resized.observe(pre);
        resized.observe(el);
        undo.push(() => {
          resized.disconnect();
          cancelAnimationFrame(frame);
        });
      }
      return () => {
        for (const fn of undo.reverse()) fn();
      };
    },
  };
}

// ---- links ------------------------------------------------------------------

export interface ConfirmLinksLabels {
  /** Default `"Open this link?"`. */
  title?: string;
  /** Before the address. Default `"It leads to:"`. */
  message?: string;
  /** Default `"Open link"`. */
  open?: string;
  /** Default `"Cancel"`. */
  cancel?: string;
}

export interface ConfirmLinksOptions {
  /** Return true to follow a link without asking. Only called for links that leave
   *  the page's origin. Compare `url.origin` or `url.host`, not a part of the text.
   *  If it throws, the link is asked about. */
  allow?: (url: URL) => boolean;
  labels?: ConfirmLinksLabels;
}

/** The parts of a click that are used: a React event fits as well as a DOM one. */
export interface LinkClickEvent {
  readonly defaultPrevented: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  preventDefault(): void;
}

export interface LinkConfirmation {
  /** Pass it to any renderer's `onLinkClick`. */
  onLinkClick: (event: LinkClickEvent, link: { href: string; element: HTMLAnchorElement }) => void;
  /** For middle clicks, which browsers do not report as clicks: pass it to
   *  `enhance` or `<Enhance>`. When that stops, as on unmount, a dialog about one of
   *  its links closes. */
  middleClick: Enhancer;
  /** Close the dialog, if one is open, without following the link. For a view that
   *  goes away while `middleClick` is not in use. */
  close: () => void;
}

/** The dialog sits outside the message, so it takes these along. */
const DIALOG_COLORS = ["fg", "fg-muted", "border", "bg-code", "bg-inline", "accent", "radius"];

let dialogCount = 0;

/**
 * Ask before a link leaves the page's origin, in a `<dialog>` that shows the real
 * address: the host by itself (punycode as such) and the whole URL, as text.
 * `mailto:`, `tel:` and app links are asked about too.
 *
 * It sees clicks, taps, Enter, and clicks with Ctrl, Cmd or Shift; with
 * `middleClick` also the middle button. It cannot see the context menu ("Open in new
 * tab", "Copy link"), a link dragged to the tab bar, or a page where no script runs.
 */
export function confirmLinks({ allow, labels = {} }: ConfirmLinksOptions = {}): LinkConfirmation {
  let shown: { dialog: HTMLDialogElement; message: Element } | undefined;

  function ask(url: URL, link: HTMLElement, newTab: boolean): void {
    const doc = link.ownerDocument;
    const add = <K extends keyof HTMLElementTagNameMap>(parent: Element, tag: K, className: string, text = "") => {
      const el = doc.createElement(tag);
      el.className = className;
      el.textContent = text;
      parent.append(el);
      return el;
    };
    const dialog = doc.createElement("dialog");
    dialog.className = "brook-link-dialog";
    const title = labels.title ?? "Open this link?";
    dialog.setAttribute("aria-label", title);
    const message = link.closest(".brook-md");
    // A message that is still streaming may replace the link while the dialog is open.
    const href = link.getAttribute("href");
    const sameLinks = (): HTMLElement[] =>
      [...(message?.querySelectorAll<HTMLElement>("a[href]") ?? [])].filter((a) => a.getAttribute("href") === href);
    const position = sameLinks().indexOf(link);
    if (message) {
      const theme = doc.defaultView!.getComputedStyle(message);
      for (const name of DIALOG_COLORS) {
        dialog.style.setProperty(`--brook-${name}`, theme.getPropertyValue(`--brook-${name}`));
      }
    }

    add(dialog, "p", "brook-link-title", title);
    add(dialog, "p", "brook-link-message", labels.message ?? "It leads to:");
    // By itself, so that a long path or a `user@` in front cannot disguise it.
    if (url.host) add(dialog, "p", "brook-link-host", url.host).dir = "ltr";
    const address = add(dialog, "p", "brook-link-url", url.href);
    address.id = `brook-link-url${++dialogCount}`;
    address.dir = "ltr";
    // However long it is, the host and the buttons stay in view.
    address.tabIndex = 0;
    address.style.cssText = "max-height:8em;overflow:auto;overflow-wrap:anywhere";
    dialog.setAttribute("aria-describedby", address.id);

    const buttons = add(dialog, "div", "brook-link-buttons");
    const cancel = add(buttons, "button", "brook-link-cancel", labels.cancel ?? "Cancel");
    cancel.type = "button";
    // Not the link: Enter held down on the message's link would go straight through.
    cancel.autofocus = true;
    cancel.addEventListener("click", () => dialog.close());
    // A real link, to exactly the address shown. The browser follows it, so no popup
    // blocker is in the way.
    const open = add(buttons, "a", "brook-link-open", labels.open ?? "Open link");
    open.href = url.href;
    open.target = newTab ? "_blank" : (link.getAttribute("target") ?? "");
    open.rel = "noopener noreferrer";
    open.addEventListener("click", () => dialog.close());
    open.addEventListener("auxclick", (event) => event.button === 1 && dialog.close());

    dialog.addEventListener("close", () => {
      dialog.remove();
      // Safari does not focus a clicked link, so the browser has nothing to go back to.
      (link.isConnected ? link : sameLinks()[position])?.focus({ preventScroll: true });
    });
    doc.body.append(dialog);
    shown = { dialog, message: message ?? link };
    dialog.showModal();
  }

  function guard(event: Pick<LinkClickEvent, "defaultPrevented" | "preventDefault">, link: HTMLElement, href: string, newTab: boolean): void {
    if (event.defaultPrevented) return;
    const doc = link.ownerDocument;
    let url: URL;
    try {
      url = new URL(href, doc.baseURI);
    } catch {
      event.preventDefault();
      return;
    }
    // Reaches here only with `unsafeHtml` and no sanitizer. Never worth a dialog.
    if (/^(javascript|vbscript|data|blob):$/.test(url.protocol)) {
      event.preventDefault();
      return;
    }
    const { origin } = doc.location;
    // "null" is every origin that is not a host's, so it says nothing.
    if (origin !== "null" && url.origin === origin) return;
    if (url.href.split("#")[0] === doc.URL.split("#")[0]) return;
    try {
      if (allow?.(url)) return;
    } catch (err) {
      // It must not let the link through: ask, as if it had said no.
      // eslint-disable-next-line no-console
      console.error("brookmd/enhance: confirmLinks allow threw", err);
    }
    event.preventDefault();
    if (!shown?.dialog.isConnected) ask(url, link, newTab);
  }

  const close = (): void => {
    if (shown?.dialog.open) shown.dialog.close();
  };

  return {
    close,
    onLinkClick: (event, { href, element }) =>
      guard(event, element, href, event.ctrlKey || event.metaKey || event.shiftKey),
    middleClick: {
      name: "confirm-links",
      // Nothing to enhance, only the listener below.
      selector: ":not(*)",
      apply() {},
      connect(root) {
        const onAuxClick = (event: MouseEvent): void => {
          // The right button is an `auxclick` too.
          if (event.button !== 1) return;
          const link = (event.target as Element | null)?.closest?.<HTMLElement>("a[href]");
          if (link && root.contains(link) && link.closest(".brook-md")) {
            guard(event, link, link.getAttribute("href")!, true);
          }
        };
        root.addEventListener("auxclick", onAuxClick);
        return () => {
          root.removeEventListener("auxclick", onAuxClick);
          if (shown && (root.contains(shown.message) || !shown.message.isConnected)) close();
        };
      },
    },
  };
}
