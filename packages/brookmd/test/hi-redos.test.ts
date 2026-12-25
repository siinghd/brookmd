import { test, expect } from "bun:test";
import { __resetLanguages, highlight, registerLanguage, supportedLangs } from "../src/hi";
import { costRatio, scaling, SCALING_LIMIT } from "./hi-cost";

// Regression: the JS/TS `rx` and bash `str` patterns used to backtrack
// quadratically on adversarial input (a `/` followed by thousands of `[`, or a
// `"` followed by many `$(`). With the linearized patterns these tokenize in
// (sub-)linear time. We assert a string is returned well under a generous wall
// budget rather than a tight number, to stay deterministic across machines.

test("highlight(js) does not hang on /[[[[… (rx ReDoS)", () => {
  const evil = "/" + "[".repeat(100_000);
  const t0 = performance.now();
  const out = highlight(evil, "js");
  const dt = performance.now() - t0;
  expect(typeof out).toBe("string");
  expect(dt).toBeLessThan(1000);
});

test("highlight(bash) does not hang on \"$($($(… (str ReDoS)", () => {
  const evil = '"' + "$(".repeat(100_000);
  const t0 = performance.now();
  const out = highlight(evil, "bash");
  const dt = performance.now() - t0;
  expect(typeof out).toBe("string");
  expect(dt).toBeLessThan(1000);
});

test("size guard returns escaped plain text for huge blocks", () => {
  const huge = "<".repeat(60_000); // > 50_000
  const out = highlight(huge, "js");
  // Escaped, and no token spans (highlighter never ran on the body).
  expect(out).toBe("&lt;".repeat(60_000));
  expect(out).not.toContain('class="t-');
});

test("still highlights ordinary regex and bash strings", () => {
  // A common regex literal still gets the rx token class.
  expect(highlight("const re = /ab+c/gi;", "js")).toContain('class="t-rx"');
  // A bash double-quoted string containing $(...) still tokenizes as one string.
  const bash = highlight('echo "hi $(whoami) there"', "bash");
  expect(bash).toContain('class="t-str"');
});

// The same question asked of EVERY language, built-in or registered: a pattern
// list is only allowed into the table if it degrades linearly. Each input below
// is a long run of the characters that open one of the unbounded or backtracking
// forms — a language whose table nests quantifiers over overlapping classes
// blows its budget on one of them rather than waiting to be found in the wild.
const EVIL: Array<[string, string]> = [
  ["a regex-literal opener", "/" + "[".repeat(12_000)],
  ["a string opener", '"' + "$(".repeat(6_000)],
  ["a block-comment opener", "/*" + "a&<".repeat(4_000)],
  ["a run of quotes", "'".repeat(12_000)],
  ["a run of backticks", "`".repeat(12_000)],
  ["a run of dashes", "-".repeat(12_000)],
  ["a run of pluses", "+".repeat(12_000)],
  ["a run of hashes", "#".repeat(12_000)],
  ["a run of brackets", "[".repeat(12_000)],
  ["a run of at-signs", "@".repeat(12_000)],
  ["a dotted word run", "a.".repeat(6_000)],
  ["a colon run", "a:".repeat(6_000)],
  ["an equals run", "a = ".repeat(3_000)],
  ["an interpolation run", "${".repeat(6_000)],
  ["a digit run", "1".repeat(12_000) + "a"],
  // A hex run ending in a word char that is not a valid suffix: the shape that
  // made an overlapping numeric-suffix class backtrack quadratically (0.30.0).
  ["a hex run", "0x" + "d".repeat(12_000) + "g"],
  ["a hex run with a float suffix", "0x" + "f".repeat(12_000) + "L"],
  ["a line of soup", "a<b&\"'`/*#$@-+=".repeat(800)],
  ["lines of soup", "a<b&\"'`/*#$@-+=\n".repeat(750)],
];

test("every supported language tokenizes adversarial input inside the budget", () => {
  for (const lang of supportedLangs()) {
    for (const [what, evil] of EVIL) {
      const t0 = performance.now();
      const out = highlight(evil, lang);
      const dt = performance.now() - t0;
      expect(typeof out).toBe("string");
      // Generous against a linear pass over 12 KB (single-digit milliseconds) and
      // still orders of magnitude under what one nested quantifier would cost.
      if (dt >= 400) throw new Error(`highlight(${lang}) took ${dt.toFixed(0)}ms on ${what}`);
    }
  }
}, 30_000);

// Wall-clock budgets are generous by design, so a merely-quadratic pattern can
// hide under one at 12 KB. This pins the SHAPE instead (see `scaling`).
const hexRun = (n: number) => "0x" + "d".repeat(n) + "g";

test("every supported language scales linearly on a hex run", () => {
  for (const lang of supportedLangs()) {
    const ratio = scaling(lang, hexRun);
    if (ratio >= SCALING_LIMIT) {
      throw new Error(`highlight(${lang}) costs ${ratio.toFixed(1)}x as much on one long hex run as on short ones`);
    }
  }
}, 60_000);

// `^` under the `m` flag matches after `\r`, U+2028 and U+2029 too, so a pattern that
// starts with it and only stops at `\n` is retried on every such "line" (toml was).
test("every supported language scales linearly on lines that end without a newline", () => {
  for (const lang of supportedLangs()) {
    for (const unit of ["a\r", "a\u2028", "[\r", "[\u2028", "[\u2029", "[[\u2028", "+\u2028", "@@\u2028"]) {
      const ratio = scaling(lang, (n) => unit.repeat(n / unit.length), 12_000);
      if (ratio >= SCALING_LIMIT) throw new Error(`highlight(${lang}) costs ${ratio.toFixed(1)}x on lines of ${JSON.stringify(unit)}`);
    }
  }
}, 60_000);

test("the scaling check does catch a quadratic table", () => {
  // At the full size: on short input the fixed costs hide most of the difference.
  try {
    // The shape 0.30.0 fixed: a suffix class that overlaps the hex digits.
    registerLanguage("quadratic", { pats: [["num", /\b0x[\da-fA-F_]+[lLfFdDuU]*\b/y], ["ident", /\w+/y]] });
    expect(scaling("quadratic", hexRun)).toBeGreaterThan(SCALING_LIMIT * 2);
    // The shape c1f8f1b fixed: a failed scan repeated from every opener.
    registerLanguage("rescan", { pats: [["com", /\/\*[\s\S]*?\*\//y], ["pun", /[/*{]/y]] });
    expect(scaling("rescan", (n) => "{/*".repeat(n / 3))).toBeGreaterThan(SCALING_LIMIT * 2);
  } finally {
    __resetLanguages();
  }
}, 60_000);

// A form whose terminator never arrives must not be rescanned from every opener.
// Each unit below repeats one such opener. This matters most on a server, where
// `BrookMarkdownStatic` highlights a stranger's code in one synchronous pass.
const UNTERMINATED: Array<[langs: string, unit: string]> = [
  ["js rust go sql css java c cpp csharp swift kotlin php", "{/*"],
  ["js rust python go bash json java c php ruby yaml toml dockerfile", '"\\'],
  ["js python java c php ruby", "'\\"],
  ["js", "`\\"],
  ["js", "/\\"],
  ["rust", "#["],
  ["bash dockerfile", "${"],
  ["php", "$"],
  ["html", "<!--"],
];

test("an unterminated form costs linear time however often it is reopened", () => {
  // Judged against ordinary punctuation of the same length, timed alongside it:
  // rescanning costs 25x to 300x that at this size and one pass about 1x to 3x.
  const n = 40_000;
  const control = "{;".repeat(n / 2);
  for (const [langs, unit] of UNTERMINATED) {
    const evil = unit.repeat(Math.floor(n / unit.length));
    for (const lang of langs.split(" ")) {
      const ratio = costRatio(() => highlight(evil, lang), () => highlight(control, "js"), 10);
      if (ratio >= 10) throw new Error(`highlight(${lang}) costs ${ratio.toFixed(0)}x ordinary code on ${JSON.stringify(unit)}`);
    }
  }
}, 60_000);

test("skipping a form known to be unterminated does not hide a later one that closes", () => {
  const str = (s: string) => `<span class="t-str">${s}</span>`;
  // The bad string stops at its newline; the next line's string is its own.
  expect(highlight('"\\"a\n"b"', "json")).toEndWith(str("&quot;b&quot;"));
  expect(highlight('"a\\\n"b"', "json")).toEndWith(str("&quot;b&quot;"));
  // A run of `$` that names nothing, then a real variable.
  expect(highlight("$$$ $$x", "php")).toEndWith('<span class="t-var">$$x</span>');
  // `${` with no `}` fails, while the other `$` forms after it still match.
  expect(highlight("${ $a $?", "bash")).toBe(
    '$<span class="t-pun">{</span> <span class="t-var">$a</span> <span class="t-var">$?</span>',
  );
  expect(highlight('/* "a" b', "js")).toContain(str("&quot;a&quot;"));
});

test("a registered pattern with an empty capture group still counts as a match", () => {
  registerLanguage("groups", { pats: [["num", /\d+(px|)/y], ["ws", /\s+/y]] });
  try {
    expect(highlight("12 3px", "groups")).toBe('<span class="t-num">12</span> <span class="t-num">3px</span>');
  } finally {
    __resetLanguages();
  }
});
