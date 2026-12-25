import type { ParserConfig } from "./types-core";

/**
 * A {@link ParserConfig} for LLM chat messages. Library defaults are strict
 * CommonMark; models write something looser:
 *
 * - `softBreaks`: a single newline is a visible line break.
 * - `cjkFriendly`: `**注意：**请` is bold, and a URL ends at `。`.
 * - `dirAuto`: each block picks its own text direction.
 * - `a11y`: labelled task checkboxes and `scope` on table headers.
 * - `blockData`: typed data (table rows, code text) for component overrides.
 * - `gfmMath`: `$…$` and `$$…$$` markup, ready for a typesetter you supply.
 * - `htmlAllowlist` + `blockHtml`: `<br>`, `<sub>` and `<sup>` are real elements,
 *   in table cells and on a line of their own. Every other tag stays escaped.
 * - `htmlAttributes: false`: those tags lose their attributes, because a `class`
 *   from the model could place an element over your page.
 *
 * `<details>` is deliberately absent: a blank line ends an HTML block, so the
 * markdown people put inside it would render outside the collapsed element.
 *
 * One frozen module-level object, so it is safe to pass straight to a prop.
 * Extend it with a spread, hoisted the same way:
 * `const config = { ...chatDefaults, gfmFootnotes: true }`.
 */
export const chatDefaults: Readonly<ParserConfig> = Object.freeze({
  softBreaks: true,
  cjkFriendly: true,
  dirAuto: true,
  a11y: true,
  blockData: true,
  gfmMath: true,
  htmlAllowlist: Object.freeze(["br", "sub", "sup"]) as string[],
  htmlAttributes: false,
  blockHtml: true,
});
