/**
 * `brookmd/languages`: language tables beyond the ones `highlight()` ships with.
 *
 *     import { registerAllLanguages } from "brookmd/languages";
 *     registerAllLanguages();
 *
 *     // or only what you need; the rest is tree-shaken away
 *     import { registerLanguage } from "brookmd/highlight";
 *     import { lua } from "brookmd/languages";
 *     registerLanguage("lua", lua);
 *
 * Importing this file registers nothing.
 *
 * Every table here is `lineSafe` (see {@link LanguageDef}) and linear on hostile
 * input. Both follow from three rules that a new pattern has to keep:
 *
 * - A form with a terminator also matches without it, up to the end of its line
 *   or of the input. A failed scan would be repeated from every later opener.
 *   (Perl's `m/…/` and the `'…'` of ini and vue may fail, but within one line, and
 *   any later opener would have closed them, so at most twice per line. Perl's
 *   bare `/…/` may fail anywhere, so its length is capped instead.)
 * - The word a lookahead rejects is consumed whole by a later pattern (`attr` and
 *   `ident` take the same characters), or `a.a.a…` is rescanned from every dot.
 * - Only `ws` starts on whitespace, and no lookahead crosses a line break.
 * - `^` under the `m` flag also matches after `\r`, U+2028 and U+2029, so a
 *   pattern that can fail after `^` has to stop at those as well as at `\n`.
 *
 * Lookbehind is avoided because older Safari rejects the whole file over it.
 */
import { hasLang, registerLanguage, type LanguageDef } from "./hi";

export type { LanguageDef };

type Pair = LanguageDef["pats"][number];

const SLASHES: Pair = ["com", /\/\/[^\n]*/y];
const HASH: Pair = ["com", /#[^\n]*/y];
const BLOCK: Pair = ["com", /\/\*[\s\S]*?(?:\*\/|$)/y];
// Strings that end with their line, and strings that may span lines.
const DQ: Pair = ["str", /"(?:[^"\\\n]|\\.?)*"?/y];
const SQ: Pair = ["str", /'(?:[^'\\\n]|\\.?)*'?/y];
const DQ_LINES: Pair = ["str", /"(?:[^"\\]|\\[\s\S]?)*"?/y];
const SQ_LINES: Pair = ["str", /'(?:[^'\\]|\\[\s\S]?)*'?/y];
// One character. Fixed width, so a type variable or a lone quote costs nothing.
const CHAR: Pair = ["str", /'(?:[^'\\\n]|\\[^\n][^'\n]{0,8})'/y];
const NUM: Pair = [
  "num",
  /\b(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)(?:[KMGTP]B|[lLfFdDi])?\b/y,
];
const AT: Pair = ["dec", /@[A-Za-z_]\w*/y];
const IDENT: Pair = ["ident", /[A-Za-z_]\w*/y];
const PUN: Pair = ["pun", /[-+*/=<>!&|^~?:;,.[\](){}%@$#\\]/y];
const WS: Pair = ["ws", /\s+/y];

/** Always called as `@__PURE__`, so a bundler can drop a table nobody imports. */
function table(pats: Pair[], kw?: string): LanguageDef {
  const all = [...pats, PUN, WS];
  return kw === undefined ? { pats: all, lineSafe: true } : { pats: all, kw: kw.split(" "), lineSafe: true };
}

export const dart: LanguageDef = /* @__PURE__ */ table(
  [
    SLASHES,
    BLOCK,
    ["str", /r?(?:"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$))/y],
    ["str", /r(?:"[^"\n]*"?|'[^'\n]*'?)/y],
    DQ,
    SQ,
    NUM,
    AT,
    IDENT,
  ],
  "abstract as assert async await base bool break case catch class const continue covariant default deferred do double dynamic else enum export extends extension external factory false final finally for get hide if implements import in int interface is late library mixin new null num of on operator part required rethrow return sealed set show static super switch sync this throw true try typedef var void when while with yield",
);

export const scala: LanguageDef = /* @__PURE__ */ table(
  [
    SLASHES,
    BLOCK,
    ["str", /(?:s|f|raw)?"""[\s\S]*?(?:"""|$)/y],
    ["str", /(?:s|f|raw)?"(?:[^"\\\n]|\\.?)*"?/y],
    CHAR,
    NUM,
    AT,
    IDENT,
  ],
  "abstract case catch class def do else enum export extends extension false final finally for given if implicit import inline lazy match new null object opaque open override package private protected return sealed super then this throw trait true try type using val var while with yield",
);

export const lua: LanguageDef = /* @__PURE__ */ table(
  [
    // `\1` makes a level-2 bracket close only at level 2.
    ["com", /--\[(=*)\[[\s\S]*?(?:\]\1\]|$)/y],
    ["com", /--[^\n]*/y],
    ["str", /\[(=*)\[[\s\S]*?(?:\]\1\]|$)/y],
    DQ,
    SQ,
    NUM,
    IDENT,
  ],
  "and break do else elseif end false for function goto if in local nil not or repeat return self then true until while",
);

export const r: LanguageDef = /* @__PURE__ */ table(
  [
    HASH,
    ["str", /[rR]"\([\s\S]*?(?:\)"|$)/y],
    DQ_LINES,
    SQ_LINES,
    ["var", /`[^`\n]*`?/y],
    NUM,
    ["ident", /\.?[A-Za-z_][\w.]*/y],
  ],
  "FALSE Inf NA NA_character_ NA_integer_ NA_real_ NULL NaN TRUE break else for function if in library next repeat require return while",
);

export const perl: LanguageDef = /* @__PURE__ */ table(
  [
    // POD runs from `=word` at a line start to `=cut`. `(?![\s\S])` is the end of
    // the input, which `$` is not under the `m` flag.
    ["com", /^=[A-Za-z][\s\S]*?(?:^=cut\b[^\n]*|(?![\s\S]))/my],
    // Ahead of the comment, for `$#items`, `$#$ref`, `$#{$ref}` and `->$#*`. Ahead
    // of the strings, for `$"` and `$'`.
    ["var", /\$#?(?:\{\^?\w+\}|\w+(?:::\w+)*)|\$#(?:[-+*]|(?=[{$]))|\$[&!@/\\,."']|[@%][A-Za-z_]\w*(?:::\w+)*/y],
    // Ahead of the comment, for a `#` in the pattern or as its delimiter.
    ["rx", /(?:m|qr)([/!|#])(?:(?!\1)[^\\\n]|\\.)*\1[a-z]*|(?:s|tr|y)([/!|#])(?:(?!\2)[^\\\n]|\\.)*\2(?:(?!\2)[^\\\n]|\\.)*\2[a-z]*/y],
    // In braces, which nest once (`\d{4}`) and may span lines.
    [
      "rx",
      /(?:(?:m|qr)\{(?:[^{}\\]|\\[\s\S]?|\{(?:[^{}\\]|\\[\s\S]?)*\}?)*\}?|(?:s|tr|y)\{(?:[^{}\\]|\\[\s\S]?|\{(?:[^{}\\]|\\[\s\S]?)*\}?)*\}?(?:[ \t]*\{(?:[^{}\\]|\\[\s\S]?|\{(?:[^{}\\]|\\[\s\S]?)*\}?)*\}?)?)[a-z]*/y,
    ],
    // A bare `/…/` or a division? A regex starts on a non-blank, has no `; ` inside,
    // and is followed by something other than an operand.
    [
      "rx",
      /\/(?![\s/]|=\s)(?:[^/\\\n;]|\\.|;(?![ \t])){1,100}\/[cgimnopsx]*(?=[ \t]{0,8}(?:[,;:?)}\]&|#\r\n]|\.\.|(?:and|or|xor|if|unless|while|until|for|foreach)\b|$))/y,
    ],
    HASH,
    DQ_LINES,
    SQ,
    NUM,
    ["ident", /[A-Za-z_]\w*(?:::\w+)*/y],
  ],
  "BEGIN END __PACKAGE__ and bless cmp defined die do else elsif eq eval for foreach ge gt if last le local lt my ne next no not or our package print printf qw redo ref require return say sub undef unless until use wantarray warn while xor",
);

export const powershell: LanguageDef = /* @__PURE__ */ table([
  ["com", /<#[\s\S]*?(?:#>|$)/y],
  HASH,
  ["str", /@"(?=[ \t]*\r?\n)[\s\S]*?(?:\n"@|$)|@'(?=[ \t]*\r?\n)[\s\S]*?(?:\n'@|$)/y],
  // The escape character is a backtick.
  ["str", /"(?:[^"`]|`[\s\S]?)*"?|'[^']*'?/y],
  ["var", /\$(?:\{[^}\n]*\}?|\w+(?::\w+)?|[$?^])/y],
  ["ty", /\[[A-Za-z][\w.]*(?:\[\])?\]/y],
  NUM,
  [
    "kw",
    /-(?:[ic]?(?:eq|ne|gt|ge|lt|le|like|notlike|match|notmatch|contains|notcontains|in|notin|replace|split)|join|and|or|not|xor|is|isnot|as|f)\b/iy,
  ],
  ["attr", /-[A-Za-z]\w*/y],
  ["fn", /[A-Za-z]+-[A-Za-z]\w*/y],
  // Keywords are case-insensitive, which a keyword set is not.
  [
    "kw",
    /(?:begin|break|catch|class|continue|data|do|else|elseif|end|enum|exit|filter|finally|for|foreach|function|if|in|param|process|return|switch|throw|trap|try|until|using|while)\b/iy,
  ],
  IDENT,
]);

export const ini: LanguageDef = /* @__PURE__ */ table([
  // Mid-line, only before a blank: `color=#fff` and `a;b` are values.
  ["com", /^[;#][^\n]*|[;#][ \t][^\n]*/my],
  ["sel", /^\[[^\]\n]*\]?/my],
  ["attr", /\w[\w.-]*(?=[ \t]*=)|^\w[\w.-]*(?=[ \t]*:)/my],
  DQ,
  ["str", /'[^'\n]*'/y],
  // Whole values only, so `1.2.3` is one plain word.
  ["lt", /(?:true|false|yes|no|on|off|null)(?![\w.-])/iy],
  ["num", /\d+(?:\.\d+)?(?![\w.-])/y],
  ["ident", /\w[\w.-]*/y],
]);

export const graphql: LanguageDef = /* @__PURE__ */ table(
  [
    HASH,
    ["str", /"""[\s\S]*?(?:"""|$)/y],
    DQ,
    ["var", /\$\w+/y],
    AT,
    NUM,
    ["attr", /[A-Za-z_]\w*(?=:)/y],
    IDENT,
  ],
  "directive enum extend false fragment implements input interface mutation null on query repeatable scalar schema subscription true type union",
);

export const protobuf: LanguageDef = /* @__PURE__ */ table(
  [SLASHES, BLOCK, DQ, SQ, NUM, IDENT],
  "bool bytes double edition enum extend extensions false fixed32 fixed64 float import int32 int64 map max message oneof option optional package public repeated required reserved returns rpc service sfixed32 sfixed64 sint32 sint64 stream string syntax to true uint32 uint64 weak",
);

export const elixir: LanguageDef = /* @__PURE__ */ table(
  [
    HASH,
    ["str", /(?:~[A-Za-z])?(?:"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$))/y],
    [
      "rx",
      /~[A-Za-z](?:\/(?:[^/\\\n]|\\.?)*\/?|"(?:[^"\\\n]|\\.?)*"?|\{[^}\n]*\}?|\[[^\]\n]*\]?|\([^)\n]*\)?|\|[^|\n]*\|?)[a-z]*/y,
    ],
    DQ_LINES,
    SQ,
    ["pun", /::/y], // `x::binary` holds no atom
    ["lt", /:[A-Za-z_]\w*[?!]?/y],
    // `?"` is a character, not the start of a string.
    ["num", /\?(?:\\[!-~]|[!-[\]-~])/y],
    AT,
    NUM,
    ["attr", /[A-Za-z_]\w*[?!]?(?=:(?:\s|$))/y],
    ["ident", /[A-Za-z_]\w*[?!]?/y],
  ],
  "after alias and case catch cond def defdelegate defexception defguard defimpl defmacro defmacrop defmodule defp defprotocol defstruct do else end false fn for if import in nil not or quote raise receive require rescue super throw true try unless unquote use when with",
);

export const haskell: LanguageDef = /* @__PURE__ */ table(
  [
    ["dec", /\{-#[\s\S]*?(?:#-\}|$)/y],
    ["com", /\{-[\s\S]*?(?:-\}|$)/y],
    ["com", /--[^\n]*/y],
    DQ,
    CHAR,
    NUM,
    ["fn", /`[A-Za-z_][\w.']*`/y],
    ["ident", /[A-Za-z_][\w']*/y],
  ],
  "as case class data default deriving do else family forall foreign hiding if import in infix infixl infixr instance let module newtype of qualified then type where",
);

export const zig: LanguageDef = /* @__PURE__ */ table(
  [
    SLASHES,
    ["str", /\\\\[^\n]*/y], // one line of a multi-line string
    DQ,
    CHAR,
    NUM,
    AT,
    ["ty", /(?:[iu]\d+|f(?:16|32|64|80|128)|[iu]size|bool|void|noreturn|type|anyerror)\b/y],
    IDENT,
  ],
  "align and anytype asm async await break callconv catch comptime const continue defer else enum errdefer error export extern false fn for if inline noalias null opaque or orelse packed pub resume return struct suspend switch test threadlocal true try undefined union unreachable usingnamespace var volatile while",
);

export const makefile: LanguageDef = /* @__PURE__ */ table(
  [
    HASH,
    // Calls nest: `$(patsubst %,$(d)/%,$(wildcard $(SRC)/*.c))`. Four levels deep.
    ["var", /\$(?:\((?:[^()\n]|\((?:[^()\n]|\((?:[^()\n]|\([^()\n]*\)?)*\)?)*\)?)*\)?|\{(?:[^{}\n]|\{[^{}\n]*\}?)*\}?|[\w@<^+*?%$|])/y],
    ["sel", /^[^\s:=#$][^:=#$\n\r\u2028\u2029]*(?=:(?!=))/my],
    ["attr", /[A-Za-z_][\w.-]*(?=[ \t]*[:+?!]{0,3}=)/y],
    DQ,
    SQ,
    NUM,
    ["ident", /[A-Za-z_][\w.-]*/y],
  ],
  "define else endef endif export ifdef ifeq ifndef ifneq include override unexport",
);

export const nix: LanguageDef = /* @__PURE__ */ table(
  [
    HASH,
    BLOCK,
    // `'''`, `''$` and `''\` are escapes inside a `''` string.
    ["str", /''(?:[^']|'(?!')|''['$\\])*(?:'')?/y],
    DQ_LINES,
    NUM,
    ["attr", /[A-Za-z_][\w'.-]*(?=[ \t]*=(?!=))/y],
    ["ident", /[A-Za-z_][\w'.-]*/y],
  ],
  "assert builtins else false if import in inherit let null or rec then true with",
);

export const hcl: LanguageDef = /* @__PURE__ */ table(
  [
    HASH,
    SLASHES,
    BLOCK,
    // Heredoc, up to its own label on a line. The label must end its line, so an
    // opener without a body is rejected at once.
    ["str", /<<[-~]?([A-Za-z_]\w*)\b(?=\r?\n)[\s\S]*?(?:^[ \t]*\1\b|(?![\s\S]))/my],
    DQ,
    NUM,
    ["attr", /[A-Za-z_][\w-]*(?=[ \t]*=(?!=))/y],
    ["ident", /[A-Za-z_][\w-]*/y],
  ],
  "data dynamic false for if import in locals module moved null output provider resource terraform true variable",
);

export const scss: LanguageDef = /* @__PURE__ */ table([
  // Ahead of the comment, for `url(https://…)`.
  ["str", /url\([^)\n]*\)?/y],
  SLASHES,
  BLOCK,
  DQ,
  SQ,
  ["var", /\$[A-Za-z_][\w-]*|--[A-Za-z_][\w-]*|#\{[^}\n]*\}?/y],
  ["dec", /@[A-Za-z][\w-]*/y],
  ["num", /#(?:[\da-fA-F]{8}|[\da-fA-F]{6}|[\da-fA-F]{3,4})\b|-?(?:\d+(?:\.\d+)?|\.\d+)(?:[A-Za-z]+|%)?/y],
  ["lt", /![a-z]+/y],
  ["sel", /[.#%][A-Za-z_-][\w-]*|&/y],
  // `color: red`, but not `a:hover`.
  ["attr", /[A-Za-z][\w-]*(?=[ \t]*:[ \t])/y],
  ["ident", /[A-Za-z_][\w-]*/y],
]);

/** Single-file components, coloured as markup: tags, attributes, strings, comments. */
export const vue: LanguageDef = /* @__PURE__ */ table([
  ["com", /<!--[\s\S]*?(?:-->|$)/y],
  ["tag", /<\/?[A-Za-z][\w.:-]*/y],
  // An attribute value may span lines. A single quote is usually an apostrophe,
  // so it has to close before the line or a tag ends.
  ["str", /"[^"]*"?/y],
  ["str", /'[^'<>\n]*'/y],
  ["attr", /[@:#A-Za-z_][\w.:@#-]*(?==)/y],
  ["pun", /[=/>]/y],
  // Words up to the next attribute, in one span.
  ["txt", /[^\s<>"'=]+(?:[ \t]+(?![\w.:@#-]+=)[^\s<>"'=]+)*/y],
]);
export const svelte: LanguageDef = vue;

/**
 * Register every language in this file under its usual info-string names.
 *
 * A name that already has a table keeps it, so your own `registerLanguage()`
 * calls win whether they run before or after this one.
 */
export function registerAllLanguages(): void {
  const all: Array<[names: string, def: LanguageDef]> = [
    ["dart", dart],
    ["scala sc", scala],
    ["lua luau", lua],
    ["r", r],
    ["perl pl pm", perl],
    ["powershell ps1 pwsh ps", powershell],
    ["ini cfg conf properties", ini],
    ["graphql gql", graphql],
    ["protobuf proto", protobuf],
    ["elixir ex exs", elixir],
    ["haskell hs", haskell],
    ["zig", zig],
    ["makefile make mk", makefile],
    ["nix", nix],
    ["hcl tf terraform tfvars", hcl],
    ["scss sass less", scss],
    ["vue svelte", vue],
  ];
  for (const [names, def] of all) {
    const free = names.split(" ").filter((name) => !hasLang(name));
    if (free.length > 0) registerLanguage(free, def);
  }
}
