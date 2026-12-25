import { expect } from "bun:test";
import { highlight, stepHighlight, type HighlightState } from "../src/hi";
import { createInc, incHighlight, incSeed, type IncState } from "../src/hi-inc";

// The streaming-parity harness of hi-inc.test.ts, shared with languages.test.ts.

/** Finish a (possibly seeded) run with no time budget — the settled markup. */
export function settle(text: string, lang: string, seed?: HighlightState): string {
  const state: HighlightState = seed ? { pos: seed.pos, out: seed.out } : { pos: 0, out: "" };
  while (!stepHighlight(text, lang, state, text.length)) {
    /* a budget that big always finishes */
  }
  return state.out;
}

/** Deterministic xorshift — a seeded fuzz has to be reproducible from its seed. */
export function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}

/**
 * Stream `src` in at random chunk sizes and assert both invariants. Returns the
 * state so a caller can inspect what got frozen.
 */
export function streamAndCheck(lang: string, src: string, seed: number, maxChunk: number): IncState {
  const st = createInc(lang);
  expect(st).not.toBeNull();
  const rand = rng(seed);
  const frozen: string[] = [];
  let i = 0;
  while (i < src.length) {
    i = Math.min(src.length, i + 1 + Math.floor(rand() * maxChunk));
    incHighlight(st!, src.slice(0, i));
    frozen.push(st!.frozenHtml);
  }
  const want = highlight(src, lang);
  // (1) The close-time run resumes from the frozen prefix and lands on the byte.
  expect(settle(src, lang, incSeed(st!, src, lang))).toBe(want);
  // (2) Nothing frozen at any point was ever wrong.
  for (const f of frozen) {
    if (!want.startsWith(f)) {
      // Report the divergence rather than a 40 KB diff.
      let k = 0;
      while (k < Math.min(f.length, want.length) && f[k] === want[k]) k++;
      throw new Error(
        `frozen prefix diverges at ${k} (lang=${lang} seed=${seed} maxChunk=${maxChunk})\n` +
          `  src : ${JSON.stringify(src)}\n` +
          `  got : ${JSON.stringify(f.slice(Math.max(0, k - 40), k + 60))}\n` +
          `  want: ${JSON.stringify(want.slice(Math.max(0, k - 40), k + 60))}`,
      );
    }
  }
  return st!;
}

/**
 * The core speculatively CLOSES an open fence on every patch, which terminates a
 * partial last line with a newline: `"expo\n"` is followed by `"export fu\n"`.
 * So a streaming block's source is NOT append-only, and a plain
 * `text.startsWith(prev)` guard resets on every single patch — throwing the
 * frozen prefix away and putting the block straight back to O(n²). This is the
 * shape that actually arrives from the parser, so it gets its own test.
 */
export function specClose(src: string, upto: number): string {
  const fed = src.slice(0, upto);
  return fed.endsWith("\n") ? fed : fed + "\n";
}

// Character soups weighted toward the bytes that drive every opener, every
// backtrack and every fallback — the shapes a hand-written corpus never reaches.
export const SOUPS: Record<string, string> = {
  quotes: `"'\`\n\\ `,
  slashes: `/*-<>!\n `,
  numbers: `0123456789.eE+-_\n `,
  pyPrefixes: `fFrRbB"'\n \\`,
  sqlQuotes: `'"\n abc`,
  htmlish: `<>"'=/-! \nabcp`,
  mixed: `abc {}[]()<>"'\`\\/*-#$@!;:,.\n\t 019eE_&fFrRbB`,
};

// Real token shapes glued at random, so multi-line constructs and the
// terminators that close them actually co-occur.
export const FRAGMENTS = [
  "\n", "\n", "\n", " ", "  ", "\t", "\n  ", "\n\n",
  "/*", "*/", "//", "*", "/", "-->", "<!--", "--", "-",
  '"', "'", "`", '"""', "'''", "''", '""', "``",
  "\\", "\\n", "\\\\", '\\"', "\\'", "\\`",
  "abc", "Foo", "f", "rb", "b", "e", "E", "_x",
  "123", "1.5", "0x1f", "1e", "1e5", ".", "+", "-",
  "${", "}", "$foo", "#[", "#![", "]", "#", "@dec",
  "<div", "<p", ">", "=", "/>", "</p", "class", "&",
  "(", ")", "{", "}", "[", "]", ";", ":", ",", "!",
  "fn", "let", "const", "SELECT", "FROM", "def", "func",
];
