// The opt-in `reveal` animation: newly streamed text fades in.
//
// It never touches the document. The new characters are given to the CSS Custom
// Highlight API as ranges, and the ranges move through a few registered highlights
// of rising opacity. Wrapping words in elements instead would break the renderers,
// which splice into the open block's nodes (splice.ts) or leave them to React, and
// would have to be undone before a block settles. Ranges only change paint, so
// there is no layout shift, and copied text and the accessibility tree are the same.
//
// It works on the rendered text alone, after each DOM update, so every renderer and
// every way of updating the open block is covered by the same code. What has been
// shown is tracked as TEXT, because a rebuilt block is made of new nodes: the text
// of those nodes that was on screen before is recognised and left alone.

import type { BrookClient } from "./client";
import { isMathClass } from "./decorate";

/** The fade, in steps of rising opacity. Every step is one more highlight for the
 *  browser to style on each element, and one more repaint, so there are few. */
const STEPS = 6;
const STEP_MS = 50;
/** Pairs of element name and text color. At the limit the ones no text is using make
 *  room. While all are in use, text in further ones appears at once, so a rainbow
 *  cannot flood the registry. */
const MAX_STYLES = 64;

/** Subtrees that do not fade: code has its own streaming colors, a typesetter
 *  replaces math, and the rest is controls. */
const SKIP = "pre,button,svg,math,[aria-hidden=true],.brook-code-block,.brook-math-block,.brook-mermaid-block";

export interface Reveal {
  /**
   * Call after every DOM update, before the browser paints. `root` is the
   * `.brook-md` element, or null while something else is shown in its place.
   */
  sync(root: Element | null): void;
  destroy(): void;
}

/** A text node, and how many visible characters come before it. */
interface Span {
  node: Text;
  start: number;
}

/** Text that arrived in one update. Offsets count visible characters. */
interface Batch {
  start: number;
  end: number;
  /** In units of STEP_MS, so that all text changes step in the same frame. */
  born: number;
  step: number;
  parts: { range: StaticRange; text: string; fade: Highlight[] }[];
}

// Whitespace is left out of every comparison: the renderers do not agree on the
// line breaks between the elements of a list, table or quote while it is open.
const visible = (text: string): string => text.replace(/\s+/g, "");

/** The index in `text` of its visible character number `n`. */
function indexOfVisible(text: string, n: number): number {
  for (let i = 0; i < text.length; i++) if (/\S/.test(text[i]) && n-- === 0) return i;
  return text.length;
}

const rangeText = ({ startContainer, startOffset, endOffset }: StaticRange): string =>
  (startContainer as Text).data.slice(startOffset, endOffset);

const clock = (): number => Math.floor(performance.now() / STEP_MS);

function commonPrefix(a: string, b: string): number {
  if (b.startsWith(a)) return a.length;
  let i = 0;
  while (i < b.length && a[i] === b[i]) i++;
  return i;
}

/** Only characters that markdown gives a meaning to, so no word is among them. */
const isMarkup = (text: string): boolean => /^[!-/:-@[-`{-~]*$/.test(text);

const skipped = (el: Element): boolean => el.matches(SKIP) || isMathClass(el.getAttribute("class") ?? "");

/** Every text node in `root` that may fade, or only those after the node `from`. */
function textNodes(root: Element, from?: Node): Text[] {
  const out: Text[] = [];
  if (skipped(root)) return out; // a walker never tests its own root
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_ALL, (node) => {
    if (node.nodeType === 3) return NodeFilter.FILTER_ACCEPT;
    return node.nodeType === 1 && !skipped(node as Element) ? NodeFilter.FILTER_SKIP : NodeFilter.FILTER_REJECT;
  });
  if (from) walker.currentNode = from;
  while (walker.nextNode()) out.push(walker.currentNode as Text);
  return out;
}

export function createReveal(client: Pick<BrookClient, "__isStreaming">): Reveal {
  let painter: Painter | null = null;
  let started = false;
  let wasStreaming = false;
  // Blocks before this child of the root are settled and never looked at again.
  let first = 0;
  // The visible text from block `first` on: what is on screen, and the longest it has
  // been. They differ after a speculative parse took text back.
  let shown = "";
  let longest = "";
  // The last text node. While it only grows, new text is found without a full walk.
  let tail: (Span & { data: string }) | null = null;
  let batches: Batch[] = [];
  // Asked once per element and update: reading a computed style is not free.
  const fades = new Map<Element, Highlight[] | undefined>();
  let frame = 0;
  let view: Window | null = null;

  function clear(): void {
    for (const batch of batches) paint(batch, STEPS);
    batches = [];
    shown = longest = "";
    first = 0;
    tail = null;
    if (frame !== 0) view?.cancelAnimationFrame(frame);
    frame = 0;
  }

  /** A block being written is taken away while it looks like a link definition. This is
   *  its text, which may yet come back, and not as new. */
  const hidden = (): string => (longest.startsWith("[") ? longest : "");

  /** Whether every batch still covers the text it did. A morph may keep the last text
   *  node and still move what comes before it to other nodes. */
  const inPlace = (): boolean =>
    batches.every((b) => b.parts.every(({ range, text }) => range.startContainer.isConnected && rangeText(range) === text));

  /** Move a batch to an opacity step. The last one is no highlight at all. */
  function paint(batch: Batch, step: number): void {
    for (const { range, fade } of batch.parts) {
      fade[batch.step]?.delete(range);
      fade[step]?.add(range);
    }
    batch.step = step;
  }

  /** Point a batch at the nodes that hold its characters now. */
  function place(batch: Batch, spans: Span[], root: Element): void {
    const { step } = batch;
    paint(batch, STEPS);
    batch.parts = [];
    for (const { node, start } of spans) {
      if (start >= batch.end) break;
      const end = start + visible(node.data).length;
      if (end <= batch.start || !node.parentElement) continue;
      let fade = fades.get(node.parentElement);
      if (!fade) fades.set(node.parentElement, (fade = painter!.fade(root, node.parentElement)));
      if (!fade) continue;
      const range = new StaticRange({
        startContainer: node,
        startOffset: indexOfVisible(node.data, Math.max(batch.start - start, 0)),
        endContainer: node,
        endOffset: indexOfVisible(node.data, Math.min(batch.end, end) - start - 1) + 1,
      });
      batch.parts.push({ range, text: rangeText(range), fade });
    }
    paint(batch, step);
  }

  /** End the fade of everything from the visible character number `at` on. */
  function cut(at: number): void {
    batches = batches.filter((batch) => {
      batch.end = Math.min(batch.end, at);
      if (batch.start < batch.end) return true;
      paint(batch, STEPS);
      return false;
    });
  }

  function tick(): void {
    frame = 0;
    const now = clock();
    batches = batches.filter((batch) => {
      const step = Math.min(STEPS, now - batch.born);
      if (step !== batch.step) paint(batch, step);
      return step < STEPS;
    });
    if (batches.length > 0) frame = view!.requestAnimationFrame(tick);
  }

  /** Forget the settled blocks at the front, once nothing in them is fading. */
  function advance(root: Element, last: number): void {
    for (; first < last; first++) {
      const { length } = visible(textNodes(root.children[first]).map((t) => t.data).join(""));
      if (batches.some((b) => b.start < length)) return;
      longest = longest.startsWith(shown) ? longest.slice(length) : shown.slice(length);
      shown = shown.slice(length);
      if (tail) tail.start -= length;
      for (const batch of batches) {
        batch.start -= length;
        batch.end -= length;
      }
    }
  }

  function sync(root: Element | null): void {
    // A finished document is not animated, but the update that finishes one still is.
    const streaming = client.__isStreaming();
    let animate = streaming || wasStreaming;
    wasStreaming = streaming;
    let count = root?.children.length ?? 0;
    if (root?.lastElementChild?.classList.contains("brook-bottom-anchor")) count--;
    if (!root || count === 0) {
      const gone = hidden();
      clear();
      longest = gone;
      // An empty document was seen, so all that follows is new. A null root shows
      // something else, perhaps this very text, so what replaces it is not.
      started = root !== null;
      return;
    }
    // Text that was there before us (hydrated, resumed, or a document that was
    // replaced by a shorter one) counts as already shown.
    let gone = "";
    if (!started || first >= count) {
      // It would come back after what is left.
      if (started) gone = hidden();
      clear();
      started = true;
      first = count - 1;
      animate = false;
    }

    painter?.prune();
    let spans: Span[];
    let text: string;
    let seen: number;
    const append = (nodes: Text[], start: number): void => {
      for (const node of nodes) {
        const chars = visible(node.data);
        // Never the tail: a morph reuses a line break for one that comes earlier.
        if (chars === "") continue;
        spans.push({ node, start });
        text += chars;
        start += chars.length;
      }
    };
    const grown =
      tail !== null &&
      longest.length <= shown.length &&
      tail.node.isConnected &&
      tail.node.data.startsWith(tail.data) &&
      inPlace();
    if (grown) {
      const { node, start } = tail!;
      spans = [{ node, start }];
      text = shown + visible(node.data).slice(shown.length - start);
      append(textNodes(root, node), text.length);
      seen = shown.length;
    } else {
      spans = [];
      text = "";
      for (let i = first; i < count; i++) append(textNodes(root.children[i]), text.length);
      const at = commonPrefix(longest, text);
      const rest = longest.slice(at);
      if (rest === "" || at === text.length) {
        // The text only grew, or a speculative parse took some of it back.
        seen = Math.min(longest.length, text.length);
      } else if (isMarkup(rest)) {
        // Delimiters turned into an element, and all that follows them is new.
        seen = at;
        cut(at);
      } else {
        // Something changed further up, as when a guessed link turns back into its
        // brackets. If it was one insertion, what follows it has moved along, and so
        // do the batches. The last match is taken. Any other change shows at once,
        // new text included: a word that pops in is better than one that blinks.
        const moved = text.lastIndexOf(rest) - at;
        if (moved > 0) {
          seen = at + moved + rest.length;
          for (const batch of batches) {
            if (batch.start >= at) batch.start += moved;
            if (batch.end > at) batch.end += moved;
          }
        } else {
          seen = text.length;
          cut(at);
        }
      }
      for (const batch of batches) place(batch, spans, root);
    }

    if (grown || !longest.startsWith(text)) longest = text + gone;
    const end = spans[spans.length - 1];
    tail = end ? { ...end, data: end.node.data } : null;
    shown = text;

    if (animate && seen < text.length && root.isConnected) {
      const doc = root.ownerDocument;
      view = doc.defaultView!;
      painter ??= painterFor(doc);
      // No frames run in a hidden tab, so batches would pile up.
      if (!doc.hidden && !painter.reducedMotion.matches) {
        const batch: Batch = { start: seen, end: text.length, born: clock(), step: 0, parts: [] };
        place(batch, spans, root);
        batches.push(batch);
        if (frame === 0) frame = view.requestAnimationFrame(tick);
      }
    }
    fades.clear();
    advance(root, count - 1);
  }

  return {
    sync,
    destroy() {
      clear();
      started = false;
      painter?.release();
      painter = null;
    },
  };
}

// --- Highlights and their styles, shared by every instance in a document ---------

interface Painter {
  reducedMotion: MediaQueryList;
  /** Make room for new colors. Not while a batch is being placed: the highlights it
   *  was just given look unused until its ranges are in them. */
  prune(): void;
  /** The highlights, by opacity step, for text in the color of `el`. */
  fade(root: Element, el: Element): Highlight[] | undefined;
  release(): void;
}

const highlightName = (id: number, step: number): string => `brook-reveal-${id}-${step}`;

const painters = new WeakMap<Document, { painter: Painter; users: number }>();

function painterFor(doc: Document): Painter {
  let entry = painters.get(doc);
  if (!entry) painters.set(doc, (entry = { painter: createPainter(doc), users: 0 }));
  entry.users++;
  return entry.painter;
}

function createPainter(doc: Document): Painter {
  const view = doc.defaultView as Window & typeof globalThis;
  const registry = view.CSS.highlights;
  // Constructed, so a Content-Security-Policy without inline styles allows it, and
  // built here because the rules depend on the text's own color: `currentColor` in a
  // highlight means the PARENT's highlight color, which loses the color of a link.
  const sheet = new view.CSSStyleSheet();
  // In the order of their rules in the sheet.
  const styles = new Map<string, { id: number; fade: Highlight[] }>();
  let nextId = 0;
  const scopes = new Set<DocumentOrShadowRoot>();

  // The rules name the element, because the browser works out a style for every rule
  // an element matches: with `*` that is each step of each color, on all of them.
  function addStyle(key: string, tag: string, color: string): Highlight[] {
    const id = nextId++;
    const fade: Highlight[] = [];
    for (let step = 0; step < STEPS; step++) {
      const name = highlightName(id, step);
      const opacity = `${(step / STEPS) * 100}%`;
      sheet.insertRule(
        `.brook-md ${view.CSS.escape(tag)}::highlight(${name}) { color: color-mix(in srgb, ${color} ${opacity}, transparent); }`,
        sheet.cssRules.length,
      );
      const highlight = new view.Highlight();
      highlight.priority = -1; // an app's own highlights, such as search hits, win
      registry.set(name, highlight);
      fade.push(highlight);
    }
    styles.set(key, { id, fade });
    return fade;
  }

  const unregister = (id: number): void => {
    for (let step = 0; step < STEPS; step++) registry.delete(highlightName(id, step));
  };

  return {
    reducedMotion: view.matchMedia("(prefers-reduced-motion: reduce)"),
    prune() {
      if (styles.size < MAX_STYLES) return;
      let rule = 0;
      for (const [key, { id, fade }] of styles) {
        if (fade.some((highlight) => highlight.size > 0)) {
          rule += STEPS;
          continue;
        }
        for (let step = 0; step < STEPS; step++) sheet.deleteRule(rule);
        unregister(id);
        styles.delete(key);
      }
    },
    fade(root, el) {
      const { color } = view.getComputedStyle(el);
      const key = `${el.localName} ${color}`;
      const known = styles.get(key);
      if (!known && (color === "" || styles.size >= MAX_STYLES)) return undefined;
      const scope = root.getRootNode() as Document | ShadowRoot;
      if (!scope.adoptedStyleSheets.includes(sheet)) {
        scope.adoptedStyleSheets = [...scope.adoptedStyleSheets, sheet];
        scopes.add(scope);
      }
      return known?.fade ?? addStyle(key, el.localName, color);
    },
    release() {
      if (--painters.get(doc)!.users > 0) return;
      painters.delete(doc);
      for (const { id } of styles.values()) unregister(id);
      for (const scope of scopes) scope.adoptedStyleSheets = scope.adoptedStyleSheets.filter((s) => s !== sheet);
    },
  };
}
