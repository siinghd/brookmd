import { existsSync, readFileSync } from "node:fs";
import { GlobalWindow } from "happy-dom";
import { configureParser } from "../src/configure-parser";
import { WorkerCore, type ParserLike } from "../src/worker-core";
import type { FromWorker, ParserConfig, ToWorker, WorkerLike } from "../src/types";

// Shared by the enhancer suites: a happy-dom page, the real parser behind an
// in-process worker, and stand-ins for KaTeX and Mermaid that count their calls.

const wasmUrl = new URL("../src/wasm/brook_md_core_bg.wasm", import.meta.url);
/** src/wasm is a git-ignored build output; parser-backed tests skip without it. */
export const haveWasm = existsSync(wasmUrl);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let BrookParser: any;

export class InProcessWorker implements WorkerLike {
  private listener: ((ev: { data: FromWorker }) => void) | null = null;
  private core = new WorkerCore({
    makeParser: (config) => {
      const p = new BrookParser();
      configureParser(p, config);
      return p as ParserLike;
    },
    post: (m) => queueMicrotask(() => this.listener?.({ data: m })),
    memBytes: () => 0,
    schedule: (fn) => queueMicrotask(fn),
  });
  constructor() {
    this.core.markReady();
  }
  postMessage(msg: ToWorker) {
    this.core.handle(structuredClone(msg));
  }
  addEventListener(type: string, l: (ev: { data: FromWorker }) => void) {
    if (type === "message") this.listener = l;
  }
  terminate() {}
}

/**
 * happy-dom 15 holds an observer's internal callback only through a `WeakRef`, so
 * the first garbage collection silently ends every MutationObserver on the page.
 * Browsers keep an observer alive as long as what it observes; so does this.
 */
function keptAlive(Base: typeof MutationObserver): typeof MutationObserver {
  class StrongRef<T extends object> {
    constructor(private target: T) {}
    deref() {
      return this.target;
    }
  }
  return class extends Base {
    observe(target: Node, options?: MutationObserverInit) {
      const g = globalThis as Record<string, unknown>;
      const real = g.WeakRef;
      g.WeakRef = StrongRef;
      try {
        super.observe(target, options);
      } finally {
        g.WeakRef = real;
      }
    }
  };
}

const GLOBALS = [
  "window", "document", "navigator", "HTMLElement", "Element", "Node", "MutationObserver",
  "requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle", "Worker",
] as const;

/** Install a page on `globalThis`; `restore` puts back what was there, because the
 *  whole suite shares one process. */
export async function installPage(): Promise<{ win: GlobalWindow; restore: () => void }> {
  const win = new GlobalWindow();
  const g = globalThis as Record<string, unknown>;
  const saved = GLOBALS.map((k) => [k, Object.getOwnPropertyDescriptor(g, k)] as const);
  const w = win as unknown as Record<string, unknown>;
  for (const k of GLOBALS) {
    const value =
      k === "window" ? win : k === "Worker" ? InProcessWorker : typeof w[k] === "function" && /Frame$|^getComputed/.test(k) ? (w[k] as Function).bind(win) : w[k];
    Object.defineProperty(g, k, { value, configurable: true, writable: true });
  }
  if (haveWasm && !BrookParser) {
    const glue = "../src/wasm/brook_md_core.js";
    const mod = await import(glue);
    mod.initSync({ module: readFileSync(wasmUrl) });
    BrookParser = mod.BrookParser;
  }
  g.MutationObserver = keptAlive(g.MutationObserver as typeof MutationObserver);
  return {
    win,
    restore: () => {
      for (const [k, d] of saved) {
        if (d) Object.defineProperty(g, k, d);
        else delete g[k];
      }
    },
  };
}

/** Let a patch, its frame, the observer and the enhancer's frame all run. Counted in
 *  turns, not milliseconds, so a stalled machine cannot cut the chain short. */
export async function frames(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 2));
    await new Promise((r) => requestAnimationFrame(r));
  }
}

export const MATH: ParserConfig = { gfmMath: true, blockData: true };

/** Counts calls per formula. `\bad` fails the way KaTeX does by default. */
export function fakeKatex() {
  const calls: string[] = [];
  const options: Record<string, any>[] = [];
  return {
    calls,
    options,
    render(tex: string, el: HTMLElement, opts?: object) {
      calls.push(tex);
      options.push(opts as Record<string, any>);
      if (tex.includes("\\throw")) throw new Error("boom");
      if (tex.includes("\\unknown")) {
        // Drawn in the error color, and only an error when strict, like KaTeX.
        if ((opts as any).throwOnError) throw new Error("Undefined control sequence");
        el.innerHTML = `<span style="color: #cc0000;">unknown</span>`;
        return;
      }
      for (const _ of tex.match(/\\deep/g) ?? []) el = el.appendChild(el.ownerDocument.createElement("span"));
      const span = el.ownerDocument.createElement("span");
      span.className = tex.includes("\\bad") ? "katex-error" : "katex";
      if (span.className === "katex-error") span.setAttribute("title", "ParseError: bad");
      span.textContent = `<<${tex}>>`;
      el.append(span);
    },
  };
}

export function fakeMermaid() {
  const state = {
    configs: [] as Record<string, any>[],
    ids: [] as string[],
    sources: [] as string[],
    running: 0,
    maxRunning: 0,
    /** Set to hold every render until it resolves. */
    gate: null as Promise<void> | null,
  };
  return {
    state,
    initialize(config: object) {
      state.configs.push(config as Record<string, any>);
    },
    async render(id: string, text: string, container?: Element) {
      state.ids.push(id);
      state.sources.push(text);
      state.maxRunning = Math.max(state.maxRunning, ++state.running);
      try {
        // Mermaid leaves this behind when it fails.
        container!.innerHTML = `<div id="d${id}"></div>`;
        await (state.gate ?? Promise.resolve());
        if (text.includes("broken")) throw new Error("Parse error");
        return { svg: `<svg id="${id}"><text>drawn</text></svg>` };
      } finally {
        state.running--;
      }
    },
  };
}

const PARAGRAPH_TAGS = /^(P|H[1-6]|PRE|BLOCKQUOTE|TABLE)$/;
const GAP_PARENTS = /^(TABLE|THEAD|TBODY|TFOOT|TR|UL|OL)$/;
const LINE_TAGS = /^(DIV|UL|OL|LI|TR|SECTION|DETAILS|SUMMARY|HR)$/;

/** What a browser's `Selection.toString()` gives: rendered, selectable text with the
 *  line breaks that block elements imply. happy-dom's is the raw text of the range.
 *  Checked against Chromium by hand; styles are read from the live elements. */
export function renderedText(root: Node): string {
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
    if (!(node instanceof HTMLElement)) return;
    const tag = node.tagName.toUpperCase();
    if (tag === "STYLE" || tag === "SCRIPT" || node.hasAttribute("data-unrendered")) return;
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

/** Make `Selection.toString()` render. Returns the undo. */
export function renderSelections(win: GlobalWindow): () => void {
  const proto = Object.getPrototypeOf(win.document.getSelection());
  const original = proto.toString;
  proto.toString = function (this: Selection) {
    if (!this.rangeCount) return "";
    // The clone has no computed style, so mark what is hidden while it is cloned.
    const marked = [...document.body.querySelectorAll("*")].filter((el) => {
      const style = getComputedStyle(el);
      return style.display === "none" || style.getPropertyValue("user-select") === "none";
    });
    for (const el of marked) el.setAttribute("data-unrendered", "");
    const root = document.createElement("div");
    root.append(this.getRangeAt(0).cloneContents());
    for (const el of marked) el.removeAttribute("data-unrendered");
    return renderedText(root);
  };
  return () => void (proto.toString = original);
}
