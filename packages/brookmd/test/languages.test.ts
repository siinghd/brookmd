import { afterAll, beforeAll, expect, test } from "bun:test";
import { build } from "esbuild";
import path from "node:path";
import { __builtinLangs, __resetLanguages, highlight, isRegisteredLang, registerLanguage, supportedLangs } from "../src/hi";
import { createInc, incHighlight, incSeed, __getIncScanned, __resetIncScanned } from "../src/hi-inc";
import * as languages from "../src/languages";
import { registerAllLanguages, type LanguageDef } from "../src/languages";
import { scaling, SCALING_LIMIT } from "./hi-cost";
import { FRAGMENTS, rng, settle, SOUPS, specClose, streamAndCheck } from "./hi-stream";

// `brookmd/languages`. Registration is global to the test process, so the tables
// go in before the first test and come out after the last one.

const importedClean = supportedLangs().every((l) => __builtinLangs().includes(l));
const DEFS = Object.entries(languages).filter((e): e is [string, LanguageDef] => typeof e[1] === "object");
const NAMES = DEFS.map(([name]) => name);

beforeAll(() => registerAllLanguages());
afterAll(() => __resetLanguages());

/**
 * A snippet, and every token in it that gets a colour other than punctuation, in
 * order, as `class text`.
 */
const SNIPPETS: Record<string, [code: string, tokens: string[]]> = {
  dart: [
    `import 'a.dart';\n/* a & b */\n@override\nWidget build(BuildContext c) {\n  final p = r'C:\\';\n  const s = '''two\nlines''';\n  return Text("Hi $n", size: 1.5); // <ok>\n}\n`,
    ["kw import", "str 'a.dart'", "com /* a & b */", "dec @override", "ty Widget", "fn build", "ty BuildContext", "kw final",
      "str r'C:\\'", "kw const", "str '''two\nlines'''", "kw return", "fn Text", 'str "Hi $n"', "num 1.5", "com // <ok>"],
  ],
  scala: [
    `@main def run(xs: List[Int]) =\n  val c = 'x'\n  val t = """a\n"b" """\n  println(s"$c < 10", 10L) // <c>\n`,
    ["dec @main", "kw def", "fn run", "ty List", "ty Int", "kw val", "str 'x'", "kw val", 'str """a\n"b" """', "fn println",
      'str s"$c < 10"', "num 10L", "com // <c>"],
  ],
  lua: [
    `--[[ block\n]] local t = { x = 0xFF, 'a' }\nfor i in ipairs(t) do\n  print([==[ raw ]] ]==], nil) -- c\nend\n`,
    ["com --[[ block\n]]", "kw local", "num 0xFF", "str 'a'", "kw for", "kw in", "fn ipairs", "kw do", "fn print",
      "str [==[ raw ]] ]==]", "kw nil", "com -- c", "kw end"],
  ],
  r: [
    `# load\ndf <- read.csv("a\nb", header = TRUE)\ndf %>% filter(\`my col\` > 1.5)\nq <- r"(C:\\ "q")"\n`,
    ["com # load", "fn read.csv", 'str "a\nb"', "kw TRUE", "fn filter", "var `my col`", "num 1.5", 'str r"(C:\\ "q")"'],
  ],
  perl: [
    `use strict;\nmy @xs = (1, 2); # c\nif ($x =~ m/^\\d+$/i) { $x =~ s/a/b/g; }\nprint $#xs, Foo::bar($h{k});\n=pod\ndoc's\n=cut\nmy $y = "a";\n`,
    ["kw use", "kw my", "var @xs", "num 1", "num 2", "com # c", "kw if", "var $x", "rx m/^\\d+$/i", "var $x", "rx s/a/b/g",
      "kw print", "var $#xs", "fn Foo::bar", "var $h", "com =pod\ndoc's\n=cut", "kw my", "var $y", 'str "a"'],
  ],
  powershell: [
    `<# help #>\nParam([string]$Name = "x\`"y")\nforeach ($f in Get-ChildItem -Path $env:TEMP) { # c\n  if ($f -gt 10MB) { 'big' }\n}\n$t = @"\nit "is"\n"@\n`,
    ["com <# help #>", "kw Param", "ty [string]", "var $Name", 'str "x`"y"', "kw foreach", "var $f", "kw in",
      "fn Get-ChildItem", "attr -Path", "var $env:TEMP", "com # c", "kw if", "var $f", "kw -gt", "num 10MB", "str 'big'",
      "var $t", 'str @"\nit "is"\n"@'],
  ],
  ini: [
    `; c\n[core]\n\teditor = vim\ncolor=#fff\nname: "a<b" ; note\nport = 80\ndebug = Yes\n`,
    ["com ; c", "sel [core]", "attr editor", "attr color", "attr name", 'str "a<b"', "com ; note", "attr port", "num 80",
      "attr debug", "lt Yes"],
  ],
  graphql: [
    `"""Doc\n"x" """\ntype User @key(fields: "id") {\n  posts(first: Int = 10): [Post!]!\n}\nquery Q($id: ID!) { name } # c\n`,
    ['str """Doc\n"x" """', "kw type", "ty User", "dec @key", "attr fields", 'str "id"', "fn posts", "attr first", "ty Int",
      "num 10", "ty Post", "kw query", "fn Q", "var $id", "ty ID", "com # c"],
  ],
  protobuf: [
    `syntax = "proto3";\nmessage User {\n  // the id\n  repeated string tags = 4;\n}\n`,
    ["kw syntax", 'str "proto3"', "kw message", "ty User", "com // the id", "kw repeated", "kw string", "num 4"],
  ],
  elixir: [
    `defmodule Foo do\n  @doc """\n  Hi "there"\n  """\n  def run(x) do\n    {:ok, 1_000, ~r/a\\/b/i, [key: 'c', q: ?"]} # c\n  end\nend\n`,
    ["kw defmodule", "ty Foo", "kw do", "dec @doc", 'str """\n  Hi "there"\n  """', "kw def", "fn run", "kw do", "lt :ok",
      "num 1_000", "rx ~r/a\\/b/i", "attr key", "str 'c'", "attr q", 'num ?"', "com # c", "kw end", "kw end"],
  ],
  haskell: [
    `{-# LANGUAGE GADTs #-}\nmodule Main where\n{- block -}\nfoldl' :: b -> b\nmain = do\n  let c = 'x' -- c\n  print (7 \`div\` 2, "n")\n`,
    ["dec {-# LANGUAGE GADTs #-}", "kw module", "ty Main", "kw where", "com {- block -}", "kw do", "kw let", "str 'x'",
      "com -- c", "num 7", "fn `div`", "num 2", 'str "n"'],
  ],
  zig: [
    `const std = @import("std");\npub fn main() !void {\n    var x: u8 = 'a'; // c\n    const s =\n        \\\\multi "line\n    ;\n}\n`,
    ["kw const", "dec @import", 'str "std"', "kw pub", "kw fn", "fn main", "ty void", "kw var", "ty u8", "str 'a'", "com // c",
      "kw const", 'str \\\\multi "line'],
  ],
  makefile: [
    `# c\nCC := gcc\n.PHONY: all\nall: main.o\n\t$(CC) -o $@ $(patsubst a,$(b),c) "x"\nifeq ($(OS),1)\nendif\n`,
    ["com # c", "attr CC", "sel .PHONY", "sel all", "var $(CC)", "var $@", "var $(patsubst a,$(b),c)", 'str "x"', "kw ifeq",
      "var $(OS)", "num 1", "kw endif"],
  ],
  nix: [
    `{ pkgs ? import <nixpkgs> {} }:\nlet name = "x"; in\npkgs.mkShell { # c\n  hook = ''\n    echo ''\${x} it's "q"\n  '';\n  n = 3;\n}\n`,
    ["kw import", "kw let", "attr name", 'str "x"', "kw in", "com # c", "attr hook", `str ''\n    echo ''\${x} it's "q"\n  ''`,
      "attr n", "num 3"],
  ],
  hcl: [
    `resource "aws_instance" "web" {\n  ami           = var.ami # c\n  tags = merge(local.tags, { Name = "a<b" })\n  data = <<-EOF\n    echo "EOFX"\n    EOF\n  on = true\n}\n`,
    ["kw resource", 'str "aws_instance"', 'str "web"', "attr ami", "com # c", "attr tags", "fn merge", "attr Name", 'str "a<b"',
      "attr data", 'str <<-EOF\n    echo "EOFX"\n    EOF', "attr on", "kw true"],
  ],
  scss: [
    `// c\n$gap: 8px;\n@use "a";\n.card {\n  color: #0af;\n  background: url(https://x.y/z.png);\n  &:hover { margin: -1.5rem !important; }\n  width: darken($gap, 10%);\n}\n`,
    ["com // c", "var $gap", "num 8px", "dec @use", 'str "a"', "sel .card", "attr color", "num #0af", "attr background",
      "str url(https://x.y/z.png)", "sel &", "attr margin", "num -1.5rem", "lt !important", "attr width", "fn darken",
      "var $gap", "num 10%"],
  ],
  vue: [
    `<!-- c -->\n<my-btn :class="{\n  on: ok\n}" disabled @click="go" v-if='x'>don't stop {{ n }}</my-btn>\n`,
    ["com <!-- c -->", "tag <my-btn", "attr :class", 'str "{\n  on: ok\n}"', "txt disabled", "attr @click", 'str "go"',
      "attr v-if", "str 'x'", "txt don", "txt t stop {{ n }}", "tag </my-btn"],
  ],
};
SNIPPETS.svelte = [
  `<button on:click={go} class="a">{n}</button>\n`,
  ["tag <button", "attr on:click", "txt {go}", "attr class", 'str "a"', "txt {n}", "tag </button"],
];

const unescape = (s: string) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
const text = (html: string) => unescape(html.replace(/<span class="t-[a-z]+">|<\/span>/g, ""));
const tokens = (html: string) =>
  [...html.matchAll(/<span class="t-([a-z]+)">([\s\S]*?)<\/span>/g)].filter((m) => m[1] !== "pun").map((m) => `${m[1]} ${unescape(m[2])}`);

test("importing registers nothing; registering adds every language once", () => {
  expect(importedClean).toBe(true);
  expect(Object.keys(SNIPPETS).sort()).toEqual([...NAMES].sort());
  for (const name of NAMES) expect(supportedLangs()).toContain(name);
  for (const alias of ["ps1", "tf", "proto", "gql", "hs", "exs", "mk", "conf", "pl"]) expect(supportedLangs()).toContain(alias);
});

test("a table registered before or after registerAllLanguages() wins", () => {
  const mine: LanguageDef = { pats: [["num", /\w+/y]] };
  try {
    __resetLanguages();
    registerLanguage("lua", mine);
    registerAllLanguages();
    expect(highlight("end", "lua")).toBe('<span class="t-num">end</span>');
    expect(highlight("end", "luau")).toBe('<span class="t-kw">end</span>');
    registerLanguage("lua", { pats: [["str", /\w+/y]] });
    expect(highlight("end", "lua")).toBe('<span class="t-str">end</span>');
  } finally {
    __resetLanguages();
    registerAllLanguages();
  }
  // No built-in table is replaced.
  for (const lang of __builtinLangs()) expect(isRegisteredLang(lang)).toBe(false);
});

test("each language colours a realistic snippet exactly", () => {
  for (const [lang, [code, want]] of Object.entries(SNIPPETS)) {
    const html = highlight(code, lang);
    expect({ lang, tokens: tokens(html) }).toEqual({ lang, tokens: want });
    expect(text(html)).toBe(code);
  }
});

// Constructs the snippets above do not reach, as `[language, code, tokens]`.
const DETAILS: Array<[lang: string, code: string, tokens: string[]]> = [
  // `$#` is the last index of an array, not a comment.
  ["perl", 'for my $i (0..$#{$aref}) { print "x"; }', ["kw for", "kw my", "var $i", "num 0", "var $#", "var $aref", "kw print", 'str "x"']],
  ["perl", "$#$r; $#{$s->{xs}}; $r->$#*; $#{xs}; 1 # c", ["var $#", "var $r", "var $#", "var $s", "var $r", "var $#*", "var $#{xs}", "num 1", "com # c"]],
  // A `#` or a quote inside a regex is part of it.
  ["perl", "my @p = split /#/, $line; my $n = 1;", ["kw my", "var @p", "rx /#/", "var $line", "kw my", "var $n", "num 1"]],
  ["perl", `next if /it's/; my $a = 'x'; print "y";`, ["kw next", "kw if", "rx /it's/", "kw my", "var $a", "str 'x'", "kw print", 'str "y"']],
  ["perl", `if (/^\\/a"/i || $s =~ /=#/x) {}`, ["kw if", `rx /^\\/a"/i`, "var $s", "rx /=#/x"]],
  ["perl", "if ($s =~ m{^/a#b}) { 1 }", ["kw if", "var $s", "rx m{^/a#b}", "num 1"]],
  ["perl", "$s =~ s{\\d{2}#}{'}gx; tr{a}{b}; m#a'b#; s|'|#|; qr{\n a # it's\n}x; 1", ["var $s", "rx s{\\d{2}#}{'}gx", "rx tr{a}{b}", "rx m#a'b#", "rx s|'|#|", "rx qr{\n a # it's\n}x", "num 1"]],
  // Division is not a regex.
  ["perl", "f($w/2, $h/2); $x / $y / $z; $a/$b/$c; $d/60; # m/s", ["fn f", "var $w", "num 2", "var $h", "num 2", "var $x", "var $y", "var $z", "var $a", "var $b", "var $c", "var $d", "num 60", "com # m/s"]],
  ["perl", `$x // "a/b"; $n /= 2; $m /= 3; "/";`, ["var $x", 'str "a/b"', "var $n", "num 2", "var $m", "num 3", 'str "/"']],
  // Double-quoted strings may span lines, and `$"` is a variable.
  ["perl", 'my $sql = "SELECT *\n FROM t"; # c\nprint "ok";', ["kw my", "var $sql", 'str "SELECT *\n FROM t"', "com # c", "kw print", 'str "ok"']],
  ["perl", `local $" = ', '; print 1;`, ["kw local", 'var $"', "str ', '", "kw print", "num 1"]],
  ["elixir", '@sql "SELECT *\n FROM t" # c', ["dec @sql", 'str "SELECT *\n FROM t"', "com # c"]],
  // The second colon of `::` does not start an atom.
  ["elixir", "<<x::binary, rest::bits>> = {:ok, a: :b}", ["lt :ok", "attr a", "lt :b"]],
  ["makefile", "OBJ = $(patsubst %.c,%.o,$(wildcard $(SRC)/*.c)) x", ["attr OBJ", "var $(patsubst %.c,%.o,$(wildcard $(SRC)/*.c))"]],
  ["makefile", "A = $(foreach d,$(D),$(patsubst %,$(d)/%,$(wildcard $(d)/*.c))) ${f ${x}} 1", ["attr A", "var $(foreach d,$(D),$(patsubst %,$(d)/%,$(wildcard $(d)/*.c)))", "var ${f ${x}}", "num 1"]],
];

test("details the snippets do not reach", () => {
  for (const [lang, code, want] of DETAILS) {
    expect({ code, tokens: tokens(highlight(code, lang)) }).toEqual({ code, tokens: want });
    expect(text(highlight(code, lang))).toBe(code);
    for (let seed = 1; seed <= 20; seed++) streamAndCheck(lang, code, seed, 4);
  }
});

test("hostile text stays text: only our spans, and every character kept", () => {
  const evil = [
    `</code></pre><script>alert(1)</script>`,
    `"><img src=x onerror=alert(1)>`,
    `'<svg/onload=alert(1)>' \`<b>\` "<b>" $<b> @<b> #<b> --<b> ~r/<b>/ {-<b>-} <<EOF\n<b>\nEOF\n`,
    `&lt;b&gt; &amp;lt; "&quot;" 😀 '😀' ?😀 $😀 \\😀 "\\😀" é`,
    ...FRAGMENTS,
  ];
  for (const lang of NAMES) {
    for (const src of [...evil, evil.join(""), evil.join("\n")]) {
      const html = highlight(src, lang);
      const rest = html.replace(/<span class="t-[a-z]+">/g, "").replace(/<\/span>/g, "");
      if (/[<>"]/.test(rest)) throw new Error(`highlight(${lang}) let markup through: ${rest}`);
      expect(text(html)).toBe(src);
      // A surrogate pair is never split across a tag.
      expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(html)).toBe(false);
    }
  }
});

test("streaming settles on the one-shot markup and never revises a frozen byte", () => {
  const corpus = Object.values(SNIPPETS).map(([code]) => code);
  for (const lang of NAMES) {
    const own = SNIPPETS[lang][0];
    for (let seed = 1; seed <= 12; seed++) {
      for (const max of [1, 5, 23]) streamAndCheck(lang, own, seed, max);
      // Cut anywhere, so every form is also seen without its terminator.
      const cut = Math.floor(rng(seed * 7919)() * own.length);
      streamAndCheck(lang, own.slice(cut) + own.slice(0, cut), seed, 7);
    }
    corpus.forEach((src, i) => streamAndCheck(lang, src, i + 1, 5));
  }
}, 120_000);

// The openers and terminators of these tables, which FRAGMENTS does not have.
const MORE = [
  "--[[", "--[==[", "[[", "]]", "]==]", "=pod", "=cut", "\n=cut\n", "<#", "#>", '@"\n', '\n"@', "@'\r\n", "\n'@", "{-", "-}", "{-#", "#-}",
  "''", "'''", "''$", "''\\", "<<EOF\n", "<<-EOF\r\n", "\nEOF\n", "  EOF", "\\\\", "~r/", "~S\"\"\"", 'r"(', ')"', "m/", "s/", "?\"", "m{", "s{", "}{", "}", "/x", "/;", "$#", "::", "m#",
  "url(", "$(", "$#", "'a", "'a'", "key:", " :", "=", "!=", "\r\n", "\r", "[a]", "-eq", "Get-X",
];

test("streaming fuzz: soups, fragments and rewritten tails", () => {
  const alphabets = Object.values(SOUPS);
  const words = [...FRAGMENTS, ...MORE, ...MORE];
  for (const lang of NAMES) {
    for (let seed = 1; seed <= 150; seed++) {
      const rand = rng(seed * 104_729 + lang.length * 31);
      const pick = <T,>(xs: ArrayLike<T>) => xs[Math.floor(rand() * xs.length)];
      const pool = seed % 5 === 0 ? pick(alphabets) : words;
      let src = "";
      for (let k = 4 + Math.floor(rand() * 80); k > 0; k--) src += pick(pool);
      streamAndCheck(lang, src, seed, 1 + Math.floor(rand() * 20));

      // The parser closes an open fence with a newline on every patch, and may
      // rewrite the tail, so what is frozen has to hold for each text in turn.
      const st = createInc(lang)!;
      for (let i = 0; i < src.length; ) {
        i = Math.min(src.length, i + 1 + Math.floor(rand() * 15));
        let fed = specClose(src, i);
        if (rand() < 0.3) fed = fed.slice(0, Math.max(0, fed.length - 1 - Math.floor(rand() * 12))) + pick(words);
        incHighlight(st, fed);
        if (!highlight(fed, lang).startsWith(st.frozenHtml)) {
          throw new Error(`${lang} seed ${seed} froze markup that ${JSON.stringify(fed)} does not have`);
        }
      }
      incHighlight(st, src);
      expect(settle(src, lang, incSeed(st, src, lang))).toBe(highlight(src, lang));
    }
  }
}, 120_000);

test("the fuzz does catch a table that breaks its `lineSafe` promise", () => {
  // An unterminated comment is a miss here, so the lines after it freeze as code.
  registerLanguage("brooklies", {
    pats: [["com", /\/\*[\s\S]*?\*\//y], ["ident", /\w+/y], ["pun", /[/*]/y], ["ws", /\s+/y]],
    lineSafe: true,
  });
  expect(() => streamAndCheck("brooklies", "a\n/* b\nc\nd\ne */\nf\n", 1, 3)).toThrow();
});

test("a long block streams in linear work and keeps its colours past 8 KB", () => {
  for (const lang of NAMES) {
    const perChar = (reps: number) => {
      const src = SNIPPETS[lang][0].repeat(reps);
      const st = createInc(lang)!;
      __resetIncScanned();
      for (let i = 16; i < src.length; i += 16) incHighlight(st, specClose(src, i));
      const shown = incHighlight(st, src)!;
      expect(st.c).toBeGreaterThan(src.length * 0.9);
      expect(shown).toBe(highlight(src, lang));
      return __getIncScanned() / src.length;
    };
    const unit = SNIPPETS[lang][0].length;
    const small = perChar(Math.ceil(4_000 / unit));
    const large = perChar(Math.ceil(24_000 / unit));
    if (large > small * 1.15) throw new Error(`${lang}: ${large.toFixed(1)}x its bytes at 24 KB, ${small.toFixed(1)}x at 4 KB`);
  }
}, 60_000);

test("hostile input costs linear time in every language", () => {
  // Each unit repeats an opener that never closes, or a run a pattern could
  // backtrack over. `tail` is what makes that run fail.
  const units = [
    "/*", "{/*", '"\\', "'\\", "`", "'", '"', "--[[", "--[=", "[=", "[==", "[[", "=a\n", "\n=a", "<#", '@"', '@" ', '@"\n', "{-", "{-#",
    "''", "'''", "''$", "<<a", "<<a\n", "<<-a_", "~r/", "~{", "~a", 'r"(', "m/", "m/\\", "s/", "s/\\", "s/a/", "qr/", "m{", "m{{", "s{", "s{a}", "s{{a}", "s{a}{", "m{\\", "m#", "s#", "s|", "/", "/a", "/\\", "/\\$\\", "/a/ ", "/;", "$#{", "$#$", "::", "$(a", "$($(a)", "$(()", "${a{", "${", "$(", "$((", "$(a(b", "$", "$#",
    "$a::", "a::", "a-", "-a", "a.a-", "1-", "1.1-", "no.", "[a", "[a.", "a.", "a:", "a =", "a ", "\na ", "\na", "`a", "'a", "'\\a", "?", "#{", "url(", "#a", "-", "=", ":", "<!--",
    "<a", "</", "a\n<", "1.", "1e", "1_", "0x", "0xd", "\\\\", "\\", "@", "!", "&", " ", "\t", "\r", "\n",
  ];
  // Small enough to try every pair, and a rescan at 8 KB still costs 5x and up.
  const size = 8_000;
  for (const lang of NAMES) {
    for (const unit of units) {
      for (const tail of ["", "!"]) {
        const shape = (n: number) => unit.repeat(Math.ceil(n / unit.length)) + tail;
        const ratio = scaling(lang, shape, size);
        if (ratio >= SCALING_LIMIT) {
          throw new Error(`highlight(${lang}) costs ${ratio.toFixed(1)}x as much on one long run of ${JSON.stringify(unit)} + ${JSON.stringify(tail)}`);
        }
      }
    }
    // `^` also matches after these three, which `[^\n]` runs straight past.
    for (const word of ["a", "a ", "[", "=a", ";", "-", "<<a", "'"]) {
      for (const eol of ["\r", "\u2028", "\u2029"]) {
        const ratio = scaling(lang, (n) => (word + eol).repeat(n / (word.length + 1)), size);
        if (ratio >= SCALING_LIMIT) throw new Error(`highlight(${lang}) costs ${ratio.toFixed(1)}x on lines of ${JSON.stringify(word + eol)}`);
      }
    }
    // One long run after a single opener, in place of many openers.
    for (const [head, run, tail] of [["<<", "a", ""], ["<<", "a", " "], ["", "a", " x"], ["a", " ", "x"], ["", "-", "!"], ["$(", "a", "("], ["\n", "a", "$"], ["$(", "()", ""], ["$((", "()", ""], ["/", "\\$\\/", ""], ["/", "a", ""], ["s{a}", " ", "x"], ["m{", "{}", ""], ["s{", "{}", "}"], ["0x", "d", "g"], ["--[", "=", "x"], ['@"', " ", "x"]]) {
      const ratio = scaling(lang, (n) => head + run.repeat(n) + tail, size);
      if (ratio >= SCALING_LIMIT) throw new Error(`highlight(${lang}) costs ${ratio.toFixed(1)}x on ${JSON.stringify([head, run, tail])}`);
    }
  }
}, 300_000);

test("bundlers keep only the languages that are used", async () => {
  const src = path.resolve(import.meta.dir, "../src");
  const bundled = async (code: string) =>
    (
      await build({
        stdin: { contents: code, resolveDir: src, loader: "ts" },
        bundle: true,
        write: false,
        format: "esm",
        minify: true,
        logLevel: "silent",
      })
    ).outputFiles[0].text;
  expect((await bundled(`import { lua } from "./languages";`)).includes("elseif")).toBe(false);
  const one = await bundled(`import { registerLanguage } from "./hi"; import { zig } from "./languages"; registerLanguage("zig", zig);`);
  expect(one).toContain("errdefer");
  for (const other of ["defmodule", "wantarray", "covariant", "sfixed32", "mapping", "repeatable"]) expect(one).not.toContain(other);
  // The main entries never reach this file.
  for (const entry of ["hi", "react", "dom", "server"]) {
    const { metafile } = await build({
      entryPoints: [path.join(src, `${entry}.ts${entry === "react" || entry === "server" ? "x" : ""}`)],
      bundle: true, write: false, metafile: true, format: "esm", packages: "external",
      logLevel: "silent", external: ["*_inline.js"],
    });
    expect(Object.keys(metafile.inputs).some((f) => f.endsWith("languages.ts"))).toBe(false);
  }
}, 60_000);
