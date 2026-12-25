//! Block-level scanner. Splits a buffer into top-level raw blocks
//! (headings, paragraphs, fenced code, blockquotes, lists, tables, rules)
//! with byte ranges into the source. Inline parsing happens later, per
//! block, in `inline.rs`.
//!
//! Streaming notes:
//! - The scanner is greedy. If a code fence opens but never closes in the
//!   input, the fence's content extends to end-of-input — the caller marks
//!   it as the active (still-open) tail block.
//! - Paragraphs end at a blank line OR at the start of any other recognized
//!   block (lazy continuation simplified — accurate for LLM output).
//! - Lists greedily absorb continuation lines that are blank-padded or
//!   indented past the bullet width.

use core::ops::Range;

/// Feature flags the scanner needs at block-detection time. Threaded through
/// `scan` and the paragraph-interruption checks. All-false by default, so the
/// scanner's behavior is byte-for-byte unchanged unless a flag is enabled.
#[derive(Debug, Clone, Copy, Default)]
pub struct ScanCtx<'a> {
    /// Recognize `$$…$$` / `\[…\]` display-math fences as standalone blocks.
    pub math: bool,
    /// Opt-in allowlist of custom component tag names (e.g. `Thinking`). A
    /// `<Tag>…</Tag>` whose name is listed scans as a `ComponentBlock` whose body
    /// is markdown. Empty (the default) means the feature is off.
    pub component_tags: &'a [Box<str>],
    /// Treat a list marker followed by 6+ columns of SPACE padding as the item's
    /// text rather than as an indented code block (§5.2 would keep only one
    /// column and make the rest code). Off by default, so strict CommonMark is
    /// unchanged. See [`scan_marker`] for the exact rule and its deliberate
    /// non-fixes.
    pub lenient_lists: bool,
    /// Opt-in allowlist of INLINE component tag names. A bare `<tik>` line for
    /// such a tag (when it is not also a block `component_tag`) must NOT be
    /// captured as a type-7 HTML block (which would escape it) — it falls through
    /// to a paragraph where the inline tokenizer dispatches it. Empty = off.
    pub inline_component_tags: &'a [Box<str>],
    /// The input may still grow, so a last line without a newline is unfinished.
    /// Only the close of a component block at the end of a text line asks (see
    /// [`ComponentLines::step`]).
    pub open_tail: bool,
    /// How many component blocks enclose the text being scanned. At
    /// [`MAX_COMPONENT_DEPTH`] a further open tag no longer opens a block.
    pub component_depth: usize,
}

/// Deepest nesting of component blocks. Every level renders, and streams, its
/// whole body again, so output that opens a tag on each line and never closes one
/// (`<think>a\n<think>b\n…`) would otherwise cost more with every line. Real
/// documents nest a handful; a deeper open tag is ordinary text.
///
/// Only *opening* a block asks. The search for a close tag ([`ComponentLines`])
/// still counts the deeper tags, so a balanced document ends its outer blocks in
/// the same places whatever this is.
const MAX_COMPONENT_DEPTH: usize = 16;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RawBlockKind {
    Heading { level: u8 },
    /// A setext-style heading: paragraph text followed by `===` (h1) or
    /// `---` (h2) underline. The slice spans both the text and underline
    /// lines; the renderer strips the underline.
    SetextHeading { level: u8 },
    Paragraph,
    /// Fenced code block. `info` is the language tag (post-fence text).
    /// `fence_char` is `'`'` or `'~'`. `fence_len` is the opening fence width.
    /// `terminated` is true iff a matching closing fence was found.
    CodeFence { info: String, fence_char: u8, fence_len: usize, terminated: bool },
    /// Display-math fence: a block opening with `$$` or `\[` (after ≤3 spaces
    /// of indent), closing at the matching `$$` / `\]`. Blank-line tolerant
    /// like a code fence. `terminated` is true once the closer is seen; an
    /// open one is kept speculative by the streaming parser. Only produced when
    /// `ScanCtx::math` is set.
    MathFence { terminated: bool },
    /// An opt-in custom component container (`<Tag …>…</Tag>`) whose name is in
    /// `ScanCtx::component_tags`. The slice spans the open tag through the
    /// matching close tag; the body is rendered as markdown. `terminated` is true
    /// once the matching `</Tag>` is seen (an open one stays speculative
    /// while streaming, like a code fence). Self-closing `<Tag/>` is terminated.
    /// `held` is how many bytes at the end of an open slice may be a close tag that
    /// is still arriving; they are not rendered yet (see [`ComponentLines::held_len`]).
    ComponentBlock { tag: String, terminated: bool, held: usize },
    /// Code block formed by 4+ space indentation, no fence markers.
    IndentedCode,
    /// List as a whole. Items have their own ranges.
    List { ordered: bool, start: u32 },
    Blockquote,
    HorizontalRule,
    /// GFM table. Requires header row + separator row.
    Table,
    /// Raw HTML block. Passed through verbatim by the renderer when the
    /// parser is in unsafe-HTML mode; escaped otherwise. `closed` is true once
    /// the block's end condition is met (closing tag for types 1–5, a blank
    /// line / EOF for 6–7); a type-1–5 block still seeking its closer is left
    /// open so streaming doesn't commit it across an interior blank line.
    HtmlBlock { closed: bool },
    /// A `[label]: url "title"` line. Definitions are extracted into the
    /// parser's ref table; the block itself produces no output.
    LinkRefDefinition,
}

#[derive(Debug, Clone)]
pub struct RawBlock {
    pub kind: RawBlockKind,
    /// Absolute byte range in the scanned slice (caller adds base offset).
    pub range: Range<usize>,
}

pub fn scan(input: &str, ctx: ScanCtx<'_>) -> Vec<RawBlock> {
    scan_from(input, ctx, false)
}

/// [`scan`], where `mid_line` says that `input` starts in the middle of a line,
/// right after a block that ended there.
///
/// Display math and components end at their closer, and text may follow it
/// (`$$ where $m$ is mass.`). That text is always a paragraph: it is not at a line
/// start, so `$$ - 1` or `</think># 1` must not open a list or a heading.
pub(crate) fn scan_from(input: &str, ctx: ScanCtx<'_>, mut mid_line: bool) -> Vec<RawBlock> {
    let bytes = input.as_bytes();
    let mut pos = 0;
    let mut blocks = Vec::new();

    while pos < bytes.len() {
        // Skip blank lines between blocks.
        if is_blank_line(bytes, pos) {
            pos = line_end(bytes, pos);
            mid_line = false;
            continue;
        }
        if mid_line {
            mid_line = false;
            pos += bytes[pos..].iter().take_while(|&&b| matches!(b, b' ' | b'\t')).count();
            let p = scan_paragraph(bytes, pos, ctx);
            pos = p.range.end;
            blocks.push(p);
            continue;
        }

        let start = pos;

        // Display-math fence (`$$` / `\[`) is unambiguous — no other block
        // opener begins with `$` or `\` — so it's safe to probe first.
        if ctx.math {
            if let Some(b) = scan_math_block(bytes, pos) {
                pos = b.range.end;
                mid_line = bytes[pos - 1] != b'\n';
                blocks.push(b);
                continue;
            }
        }
        if let Some(b) = scan_fence(bytes, pos) {
            pos = b.range.end;
            blocks.push(b);
            continue;
        }
        // Opt-in component tags take priority over generic HTML-block handling,
        // so a `<Thinking>` in the allowlist becomes a markdown container rather
        // than a raw type-7 HTML block.
        if !ctx.component_tags.is_empty() && ctx.component_depth < MAX_COMPONENT_DEPTH {
            if let Some(b) = scan_component_block(bytes, pos, ctx) {
                pos = b.range.end;
                mid_line = bytes[pos - 1] != b'\n';
                blocks.push(b);
                continue;
            }
        }
        // A bare inline-component open-tag line (allowlisted INLINE-only tag)
        // must not be captured as a type-7 HTML block (which `unsafe_html=false`
        // would escape). Skip the HTML-block scan so it falls to a paragraph,
        // where the inline tokenizer dispatches the component.
        if !line_starts_inline_component(bytes, pos, ctx.inline_component_tags) {
            if let Some(b) = scan_html_block(bytes, pos) {
                pos = b.range.end;
                blocks.push(b);
                continue;
            }
        }
        if let Some(b) = scan_link_ref_def(bytes, pos) {
            pos = b.range.end;
            blocks.push(b);
            continue;
        }
        if let Some(b) = scan_heading(bytes, pos) {
            pos = b.range.end;
            blocks.push(b);
            continue;
        }
        if let Some(b) = scan_indented_code(bytes, pos) {
            pos = b.range.end;
            blocks.push(b);
            continue;
        }
        if let Some(b) = scan_hr(bytes, pos) {
            pos = b.range.end;
            blocks.push(b);
            continue;
        }
        if let Some(b) = scan_blockquote(bytes, pos, ctx) {
            pos = b.range.end;
            blocks.push(b);
            continue;
        }
        if let Some(b) = scan_list(bytes, pos, ctx) {
            pos = b.range.end;
            blocks.push(b);
            continue;
        }
        if let Some(b) = scan_table(bytes, pos, ctx) {
            pos = b.range.end;
            blocks.push(b);
            continue;
        }
        // Default: paragraph.
        let p = scan_paragraph(bytes, pos, ctx);
        pos = p.range.end;
        blocks.push(p);
        if pos == start {
            // Defensive: never make zero progress.
            pos = line_end(bytes, pos);
        }
    }
    blocks
}

// ---------------------------------------------------------------------
// Per-block scanners
// ---------------------------------------------------------------------

fn scan_heading(bytes: &[u8], start: usize) -> Option<RawBlock> {
    let line = line_slice(bytes, start);
    let (indent, line) = strip_indent(line, 3);
    if indent > 3 {
        return None;
    }
    let mut i = 0;
    while i < line.len() && line[i] == b'#' && i < 6 {
        i += 1;
    }
    if i == 0 {
        return None;
    }
    // Must be followed by space, tab, or end of line.
    if i < line.len() && line[i] != b' ' && line[i] != b'\t' && line[i] != b'\n' && line[i] != b'\r' {
        return None;
    }
    let level = i as u8;
    let end = line_end(bytes, start);
    Some(RawBlock { kind: RawBlockKind::Heading { level }, range: start..end })
}

fn scan_fence(bytes: &[u8], start: usize) -> Option<RawBlock> {
    let line = line_slice(bytes, start);
    let (indent, line) = strip_indent(line, 3);
    if indent > 3 {
        return None;
    }
    if line.is_empty() {
        return None;
    }
    let fence_char = line[0];
    if fence_char != b'`' && fence_char != b'~' {
        return None;
    }
    let mut len = 0;
    while len < line.len() && line[len] == fence_char {
        len += 1;
    }
    if len < 3 {
        return None;
    }
    // CommonMark §4.5: for backtick fences, the info string can't contain
    // backticks. (Otherwise `` ``` ` `` looks like a fence but is actually
    // a code span.)
    if fence_char == b'`' {
        let info_end = line.iter().position(|&b| b == b'\n').unwrap_or(line.len());
        if line[len..info_end].iter().any(|&b| b == b'`') {
            return None;
        }
    }
    // Find closing fence (>= len of same char on its own line, possibly
    // indented up to 3 spaces).
    let mut pos = line_end(bytes, start);
    let mut terminated = false;
    while pos < bytes.len() {
        if is_closing_fence(bytes, pos, fence_char, len) {
            pos = line_end(bytes, pos);
            terminated = true;
            break;
        }
        pos = line_end(bytes, pos);
    }
    // Extract info string (text after the fence chars on the opening line).
    let info_start = len;
    let info_end_idx = line.iter().position(|&b| b == b'\n').unwrap_or(line.len());
    let info_slice = &line[info_start..info_end_idx.min(line.len())];
    let info = String::from_utf8_lossy(info_slice).trim().to_string();
    Some(RawBlock {
        kind: RawBlockKind::CodeFence { info, fence_char, fence_len: len, terminated },
        range: start..pos,
    })
}

fn is_closing_fence(bytes: &[u8], start: usize, fence_char: u8, min_len: usize) -> bool {
    let line = line_slice(bytes, start);
    let (indent, line) = strip_indent(line, 3);
    if indent > 3 {
        return false;
    }
    let mut len = 0;
    while len < line.len() && line[len] == fence_char {
        len += 1;
    }
    if len < min_len {
        return false;
    }
    // After the fence chars, only whitespace allowed on the line.
    for &b in &line[len..] {
        if b == b'\n' || b == b'\r' {
            break;
        }
        if b != b' ' && b != b'\t' {
            return false;
        }
    }
    true
}

/// First index of `needle` within `haystack`, byte-wise.
fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    haystack.windows(needle.len()).position(|w| w == needle)
}

/// Display-math fence (CTX-gated). A line that begins (after ≤3 spaces) with
/// `$$` or `\[` opens a display-math block. It closes either later on the same
/// line (single-line `$$x$$`, which must be followed by only whitespace) or at
/// a subsequent line containing the matching closer — blank-line tolerant, so
/// multi-line LaTeX (e.g. `\begin{aligned}…`) is kept whole. An unterminated
/// fence runs to end-of-input and is left open (the parser keeps it speculative
/// during streaming, exactly like an open code fence).
fn scan_math_block(bytes: &[u8], start: usize) -> Option<RawBlock> {
    let line = line_slice(bytes, start);
    let (indent, body) = strip_indent(line, 3);
    if indent > 3 {
        return None;
    }
    let (open, close): (&[u8], &[u8]) = if body.starts_with(b"$$") {
        (b"$$", b"$$")
    } else if body.starts_with(b"\\[") {
        (b"\\[", b"\\]")
    } else {
        return None;
    };
    // Byte offset just past the opener within `line`.
    let after_open = (line.len() - body.len()) + open.len();
    let rest_of_line = &line[after_open..];
    if let Some(rel) = find_subslice(rest_of_line, close) {
        // Closer on the opening line: a clean single-line block only if nothing
        // but whitespace follows it. Trailing prose (`$$x$$ and more`) means it
        // isn't a standalone block — let the inline parser render it instead.
        let after_close = &rest_of_line[rel + close.len()..];
        if after_close.iter().all(|&b| matches!(b, b' ' | b'\t' | b'\n' | b'\r')) {
            let end = line_end(bytes, start);
            return Some(RawBlock { kind: RawBlockKind::MathFence { terminated: true }, range: start..end });
        }
        return None;
    }
    // Multi-line: walk subsequent lines (blanks included) for the closer.
    let mut pos = line_end(bytes, start);
    let mut terminated = false;
    while pos < bytes.len() {
        let l = line_slice(bytes, pos);
        if let Some(rel) = find_subslice(l, close) {
            pos = end_after_closer(bytes, pos + rel + close.len());
            terminated = true;
            break;
        }
        pos = line_end(bytes, pos);
    }
    Some(RawBlock { kind: RawBlockKind::MathFence { terminated }, range: start..pos })
}

/// Where a block ends whose closer ends at `end`: the end of the line, unless
/// text follows, which then belongs to the next block (see [`scan_from`]).
fn end_after_closer(bytes: &[u8], end: usize) -> usize {
    if is_blank_line(bytes, end) {
        line_end(bytes, end)
    } else {
        end
    }
}

fn scan_hr(bytes: &[u8], start: usize) -> Option<RawBlock> {
    let line = line_slice(bytes, start);
    let (indent, line) = strip_indent(line, 3);
    if indent > 3 {
        return None;
    }
    if line.is_empty() {
        return None;
    }
    let c = line[0];
    if c != b'-' && c != b'*' && c != b'_' {
        return None;
    }
    let mut count = 0;
    for &b in line {
        if b == b'\n' || b == b'\r' {
            break;
        }
        if b == c {
            count += 1;
        } else if b != b' ' && b != b'\t' {
            return None;
        }
    }
    if count < 3 {
        return None;
    }
    let end = line_end(bytes, start);
    Some(RawBlock { kind: RawBlockKind::HorizontalRule, range: start..end })
}

/// The part of a `>`-prefixed line after the marker: strip ≤3 spaces, the `>`,
/// and one optional following space.
fn quote_content(line: &[u8]) -> &[u8] {
    let mut i = 0;
    while i < line.len() && i < 3 && line[i] == b' ' {
        i += 1;
    }
    if i < line.len() && line[i] == b'>' {
        i += 1;
        if i < line.len() && line[i] == b' ' {
            i += 1;
        }
    }
    &line[i..]
}

/// If `content` opens a code fence (≥3 `` ` `` or `~`), return (char, len).
fn fence_marker(content: &[u8]) -> Option<(u8, usize)> {
    let mut i = 0;
    while i < content.len() && i < 3 && content[i] == b' ' {
        i += 1;
    }
    let c = *content.get(i)?;
    if c != b'`' && c != b'~' {
        return None;
    }
    let mut len = 0;
    while i + len < content.len() && content[i + len] == c {
        len += 1;
    }
    (len >= 3).then_some((c, len))
}

/// See through nested container markers (blockquote `>` and list markers) to
/// the innermost content, so we can tell whether a line leaves a paragraph
/// open even when it's wrapped in containers (e.g. `> 1. > text`).
fn strip_container_markers<'a>(mut c: &'a [u8], ctx: ScanCtx<'_>) -> &'a [u8] {
    loop {
        let mut i = 0;
        while i < c.len() && i < 3 && c[i] == b' ' {
            i += 1;
        }
        if i < c.len() && c[i] == b'>' {
            c = quote_content(c);
            continue;
        }
        if let Some(m) = scan_marker(c, ctx) {
            c = &c[m.content_byte..];
            continue;
        }
        return c;
    }
}

fn scan_blockquote(bytes: &[u8], start: usize, ctx: ScanCtx<'_>) -> Option<RawBlock> {
    if !line_starts_with_marker(bytes, start, b'>') {
        return None;
    }
    let mut pos = start;
    // Lazy continuation only applies to an *open paragraph*; track whether one
    // is open and whether a fenced code block is open (a non-`>` line cannot
    // continue either of those).
    let mut para_open = false;
    let mut dollars = OpenDollars::new(start);
    let mut fence: Option<(u8, usize)> = None;
    while pos < bytes.len() {
        if !line_starts_with_marker(bytes, pos, b'>') {
            // A non-`>` line extends the quote only as lazy paragraph
            // continuation text: a paragraph must be open, and the line must
            // not itself begin a block (a thematic break, heading, fence, …
            // ends the quote instead).
            if is_blank_line(bytes, pos)
                || fence.is_some()
                || !para_open
                || (would_start_other_block(bytes, pos, ctx)
                    && !dollars.closes_at(bytes, pos, ctx))
            {
                break;
            }
            pos = line_end(bytes, pos);
            continue;
        }
        let line = line_slice(bytes, pos);
        let content = quote_content(line);
        let content_blank = content.iter().all(|&b| matches!(b, b' ' | b'\t' | b'\n' | b'\r'));
        if let Some((fc, flen)) = fence {
            if is_closing_fence(content, 0, fc, flen) {
                fence = None;
            }
            para_open = false;
        } else if content_blank {
            para_open = false;
        } else if let Some(fm) = fence_marker(content) {
            fence = Some(fm);
            para_open = false;
        } else {
            // See through nested quotes to decide paragraph state. Plain text
            // opens/continues a paragraph; an interrupting block closes it;
            // indented code only continues an already-open paragraph.
            let inner = strip_container_markers(content, ctx);
            let inner_blank = inner.iter().all(|&b| matches!(b, b' ' | b'\t' | b'\n' | b'\r'));
            let closes_dollars = para_open && ctx.math && line_starts_with_dollars(inner, 0) && {
                dollars.advance(bytes, pos);
                dollars.waits_for_closer()
            };
            if inner_blank || (would_start_other_block(inner, 0, ctx) && !closes_dollars) {
                para_open = false;
            } else if indent_cols(inner) < 4 {
                if !para_open {
                    dollars = OpenDollars::new(pos);
                }
                para_open = true;
            }
            // else: indented code — leave para_open unchanged.
        }
        pos = line_end(bytes, pos);
    }
    Some(RawBlock { kind: RawBlockKind::Blockquote, range: start..pos })
}

fn scan_list(bytes: &[u8], start: usize, ctx: ScanCtx<'_>) -> Option<RawBlock> {
    let first_line = line_slice(bytes, start);
    let first = scan_marker(first_line, ctx)?;
    let ordered = first.ordered;
    let delim = first.delim;
    let edge = first.marker_indent;
    // `cur_ci` is the content_indent of the most recent item; it changes from
    // item to item (CMark §5.2), so we track it line by line rather than using
    // a single fixed width for the whole list.
    let mut cur_ci = first.content_indent;
    // §5.2: "A list item can begin with at most one blank line." If the marker
    // is the only thing on its line (empty item) and the next line is blank,
    // the item stays empty and the list ends — later content does not attach.
    let mut cur_empty = first_line
        .get(first.content_byte)
        .map_or(true, |&b| b == b'\n' || b == b'\r');
    let start_num = if ordered {
        let (_, body) = strip_indent(first_line, 3);
        let mut n = 0u32;
        let mut k = 0;
        while k < body.len() && body[k].is_ascii_digit() && k < 9 {
            n = n * 10 + (body[k] - b'0') as u32;
            k += 1;
        }
        n
    } else {
        1
    };
    let mut dollars = OpenDollars::new(start);
    let mut pos = line_end(bytes, start);
    while pos < bytes.len() {
        if is_blank_line(bytes, pos) {
            let mut peek = pos;
            while peek < bytes.len() && is_blank_line(bytes, peek) {
                peek = line_end(bytes, peek);
            }
            if peek >= bytes.len() {
                break;
            }
            let line = line_slice(bytes, peek);
            let ind = indent_cols(line);
            // Indented far enough to be nested content of the current item —
            // but an empty item cannot acquire content across a blank line.
            if ind >= cur_ci {
                if cur_empty {
                    break;
                }
                pos = line_end(bytes, pos);
                continue;
            }
            // A same-family marker at this list's level resumes the list.
            if let Some(m) = scan_marker(line, ctx) {
                if m.ordered == ordered && m.delim == delim && m.marker_indent <= edge + 3 {
                    cur_ci = m.content_indent;
                    cur_empty = line
                        .get(m.content_byte)
                        .map_or(true, |&b| b == b'\n' || b == b'\r');
                    pos = line_end(bytes, pos);
                    continue;
                }
            }
            // After a blank line there is no lazy continuation — the list ends.
            break;
        }
        let line = line_slice(bytes, pos);
        let ind = indent_cols(line);
        // Nested content of the current item.
        if ind >= cur_ci {
            cur_empty = false;
            pos = line_end(bytes, pos);
            continue;
        }
        // A thematic break at this list's own level ends the list.
        if ind <= edge + 3 && scan_hr(bytes, pos).is_some() {
            break;
        }
        // A marker at this list's level: same family → new sibling; different
        // family → a new list begins, so this one ends.
        if let Some(m) = scan_marker(line, ctx) {
            if m.marker_indent <= edge + 3 {
                if m.ordered == ordered && m.delim == delim {
                    dollars = OpenDollars::new(pos);
                    cur_ci = m.content_indent;
                    cur_empty = line
                        .get(m.content_byte)
                        .map_or(true, |&b| b == b'\n' || b == b'\r');
                    pos = line_end(bytes, pos);
                    continue;
                }
                break;
            }
        }
        // A shallower line that would itself open a new block ends the list;
        // otherwise it is a lazy paragraph continuation of the current item.
        if would_start_other_block(bytes, pos, ctx) && !dollars.closes_in_item(bytes, pos, ctx) {
            break;
        }
        cur_empty = false;
        pos = line_end(bytes, pos);
    }
    Some(RawBlock { kind: RawBlockKind::List { ordered, start: start_num }, range: start..pos })
}

struct ListMarker {
    #[allow(dead_code)]
    width: usize,
    ordered: bool,
    start_num: u32,
    #[allow(dead_code)]
    marker_char: u8,
}

fn detect_list_marker(bytes: &[u8], start: usize) -> Option<ListMarker> {
    let line = line_slice(bytes, start);
    let (indent, body) = strip_indent(line, 3);
    if indent > 3 || body.is_empty() {
        return None;
    }
    // Unordered: -, *, +
    if body[0] == b'-' || body[0] == b'*' || body[0] == b'+' {
        let marker_w = 1usize;
        // Empty item: marker followed by end-of-line.
        if body.len() == 1
            || body[1] == b'\n'
            || body[1] == b'\r'
            || (body[1] == b' ' && body.get(2).is_some_and(|&b| b == b'\n' || b == b'\r'))
        {
            return Some(ListMarker {
                width: indent + marker_w + 1,
                ordered: false,
                start_num: 1,
                marker_char: body[0],
            });
        }
        // Marker followed by 1+ spaces then content.
        if body[1] == b' ' || body[1] == b'\t' {
            // CommonMark §5.2: marker width = leading indent + W + N, where
            // W=1 and N is the number of spaces (capped at 1 if 5+ spaces,
            // which means extra indent is "within the item").
            let mut spaces = 0;
            let mut k = 1;
            while k < body.len() && body[k] == b' ' {
                spaces += 1;
                k += 1;
            }
            let n = if spaces >= 5 { 1 } else { spaces };
            return Some(ListMarker {
                width: indent + marker_w + n,
                ordered: false,
                start_num: 1,
                marker_char: body[0],
            });
        }
        return None;
    }
    // Ordered: digits then . or ) then space or end-of-line.
    let mut i = 0;
    while i < body.len() && body[i].is_ascii_digit() && i < 9 {
        i += 1;
    }
    if i == 0 || i >= body.len() {
        return None;
    }
    if body[i] != b'.' && body[i] != b')' {
        return None;
    }
    let marker_w = i + 1;
    let num: u32 = std::str::from_utf8(&body[..i]).ok()?.parse().ok()?;
    let after_marker = i + 1;
    if after_marker >= body.len()
        || body[after_marker] == b'\n'
        || body[after_marker] == b'\r'
        || (body[after_marker] == b' '
            && body.get(after_marker + 1).is_some_and(|&b| b == b'\n' || b == b'\r'))
    {
        return Some(ListMarker {
            width: indent + marker_w + 1,
            ordered: true,
            start_num: num,
            marker_char: body[i],
        });
    }
    if body[after_marker] == b' ' || body[after_marker] == b'\t' {
        let mut spaces = 0;
        let mut k = after_marker;
        while k < body.len() && body[k] == b' ' {
            spaces += 1;
            k += 1;
        }
        let n = if spaces >= 5 { 1 } else { spaces };
        return Some(ListMarker {
            width: indent + marker_w + n,
            ordered: true,
            start_num: num,
            marker_char: body[i],
        });
    }
    None
}

/// CommonMark §5.2 marker scan, fully column-based (tabs expand to the next
/// multiple of 4). Returns the marker's structure if `line` begins (after at
/// most 3 columns of indentation) with a list marker.
///
///   content_indent = marker_indent + W + N        (§5.2 basic case)
///     W = marker width in columns (1 for bullets; digits + delimiter)
///     N = columns of indentation after the marker, where 1 ≤ N ≤ 4. If the
///       marker is followed by a blank line (empty item) or by ≥ 5 columns of
///       space, N := 1.
pub(crate) struct MarkerScan {
    pub marker_indent: usize,
    pub content_indent: usize,
    pub ordered: bool,
    /// Marker family char: b'-'/b'*'/b'+' for bullets, b'.'/b')' for ordered.
    pub delim: u8,
    /// Byte offset just past the consumed marker + content spaces.
    pub content_byte: usize,
    /// Columns the marker skipped past that `content_byte` cannot express —
    /// materialize this many SPACES before the `[content_byte..]` slice to get
    /// the item body's true geometry.
    ///
    /// Non-zero only when a TAB pads the marker (§2.2). A tab's stop is measured
    /// from its column on the ORIGINAL line, so slicing the line at a byte and
    /// re-basing it to column 0 re-expands every following tab from the wrong
    /// place: `-\t\tfoo` is `foo` at column 8 with content starting at column 2,
    /// i.e. SIX columns of body indent — indented code — but the bare
    /// `[content_byte..]` slice `\tfoo` re-expands to only four (CommonMark
    /// example 7). Every space-padded marker leaves this 0 and slices exactly as
    /// before.
    pub content_overflow: usize,
}

/// With [`ScanCtx::lenient_lists`] on, the "≥ 5 columns ⇒ N := 1" rule above is
/// relaxed to "= 5 columns", so a marker padded with 6+ SPACES keeps all of that
/// padding as the content column and the text reads as the item's own paragraph
/// instead of an indented code block. Three cases stay strictly conformant by
/// design: exactly 5 columns (still code), tab-padded markers (`-\t\tfoo`, still
/// code — see below), and anything that only becomes code on a LATER line.
///
/// Tabs are excluded because tab-padding is a deliberate authoring choice, while
/// the pattern this flag rescues (an LLM over-indenting after a bullet) is always
/// literal spaces. Excluding them keeps the divergence from CommonMark down to a
/// single spec example (274) instead of also taking example 7.
pub(crate) fn scan_marker(line: &[u8], ctx: ScanCtx<'_>) -> Option<MarkerScan> {
    let mut col = 0;
    let mut i = 0;
    while i < line.len() {
        match line[i] {
            b' ' => col += 1,
            b'\t' => col += 4 - (col % 4),
            _ => break,
        }
        i += 1;
    }
    if col > 3 || i >= line.len() {
        return None;
    }
    let marker_indent = col;
    let (ordered, delim, w) = if matches!(line[i], b'-' | b'*' | b'+') {
        (false, line[i], 1usize)
    } else if line[i].is_ascii_digit() {
        let mut j = i;
        while j < line.len() && line[j].is_ascii_digit() && j - i < 9 {
            j += 1;
        }
        if j >= line.len() || (line[j] != b'.' && line[j] != b')') {
            return None;
        }
        (true, line[j], (j - i) + 1)
    } else {
        return None;
    };
    i += w;
    col += w;
    if i >= line.len() || line[i] == b'\n' || line[i] == b'\r' {
        return Some(MarkerScan {
            marker_indent,
            content_indent: marker_indent + w + 1,
            ordered,
            delim,
            content_byte: i,
            // Empty content — nothing to re-base.
            content_overflow: 0,
        });
    }
    if line[i] != b' ' && line[i] != b'\t' {
        return None;
    }
    let mut k = i;
    let mut spcol = 0;
    let mut has_tab = false;
    while k < line.len() && (line[k] == b' ' || line[k] == b'\t') {
        if line[k] == b' ' {
            spcol += 1;
        } else {
            has_tab = true;
            spcol += 4 - ((col + spcol) % 4);
        }
        k += 1;
    }
    if k >= line.len() || line[k] == b'\n' || line[k] == b'\r' {
        return Some(MarkerScan {
            marker_indent,
            content_indent: marker_indent + w + 1,
            ordered,
            delim,
            content_byte: i,
            // Empty content — nothing to re-base.
            content_overflow: 0,
        });
    }
    // Lenient mode spares 6+ columns of all-space padding from the code-block
    // rule; everything else (and every strict-mode scan) is unchanged.
    let lenient = ctx.lenient_lists && !has_tab && spcol >= 6;
    let (n, content_byte, content_overflow) = if spcol >= 5 && !lenient {
        if has_tab {
            // The padding run holds a tab, so it cannot be split at a byte
            // without re-basing that tab's stop. Slice past the WHOLE run and
            // re-materialize the skipped columns as spaces instead: the content
            // sits at column `marker_indent + w + spcol` and the body starts at
            // `content_indent`, so `spcol - 1` columns of it are body indent.
            (1, k, spcol - 1)
        } else {
            (1, i + 1, 0)
        }
    } else {
        // N = spcol puts `content_indent` exactly at the first content column,
        // so the slice already carries the right geometry — never any overflow.
        (spcol, k, 0)
    };
    Some(MarkerScan {
        marker_indent,
        content_indent: marker_indent + w + n,
        ordered,
        delim,
        content_byte,
        content_overflow,
    })
}

/// Column where the first non-whitespace char of `line` begins (tabs → mult-4).
pub(crate) fn indent_cols(line: &[u8]) -> usize {
    let mut col = 0;
    for &b in line {
        match b {
            b' ' => col += 1,
            b'\t' => col += 4 - (col % 4),
            _ => break,
        }
    }
    col
}

/// The two-line gate every GFM table opens with: the line at `header` carries a
/// `|`, and the line right after it is a delimiter row (`|---|:-:|`) with the
/// same cell count. Returns that delimiter line's start.
///
/// Neither row may be indented 4+ columns — that is indented code, which no
/// table opens under. GitHub gates only the DELIMITER row this way (a table
/// interrupting a paragraph can have an indented header, since the header is
/// paragraph continuation text); we gate both, deliberately. `scan` commits
/// settled blocks and re-scans only the bytes after them, so a "the previous
/// block ended for a table" hint cannot survive that boundary — the header line
/// has to be able to open the table on its own, from a cold block start, or the
/// streamed and one-shot renders would disagree. Gating both rows is also what
/// keeps a container's lazy continuation lines inert: they are re-emitted at
/// [`crate::render::LAZY_INDENT`] (4 columns) precisely so a re-scan can start
/// no block there.
///
/// O(the two lines), and it never walks the table body: `scan_paragraph` can
/// consult it once per line without turning the paragraph scan quadratic.
fn table_delim_after(bytes: &[u8], header: usize) -> Option<usize> {
    let line = line_slice(bytes, header);
    if indent_cols(line) > 3 || !line.contains(&b'|') {
        return None;
    }
    let delim_start = line_end(bytes, header);
    if delim_start >= bytes.len() {
        return None;
    }
    let delim = line_slice(bytes, delim_start);
    if indent_cols(delim) > 3 || !is_table_delimiter_row(delim) {
        return None;
    }
    // §GFM: the header and delimiter rows must have the same number of cells.
    if count_table_columns(line) != count_table_columns(delim) {
        return None;
    }
    Some(delim_start)
}

fn scan_table(bytes: &[u8], start: usize, ctx: ScanCtx<'_>) -> Option<RawBlock> {
    let next = table_delim_after(bytes, start)?;
    let mut pos = line_end(bytes, next);
    while pos < bytes.len() {
        // A blank line or a line that starts another block ends the table; any
        // other line (even one without pipes) is a data row, normalized to the
        // header's column count by the renderer (§GFM).
        if is_blank_line(bytes, pos) || would_start_other_block(bytes, pos, ctx) {
            break;
        }
        pos = line_end(bytes, pos);
    }
    Some(RawBlock { kind: RawBlockKind::Table, range: start..pos })
}

/// Count the cells in a table row: unescaped `|` separators (+1), after
/// dropping one optional leading and trailing pipe.
pub(crate) fn count_table_columns(line: &[u8]) -> usize {
    // Trim trailing newline and surrounding whitespace.
    let mut end = line.len();
    while end > 0 && matches!(line[end - 1], b'\n' | b'\r' | b' ' | b'\t') {
        end -= 1;
    }
    let mut start = 0;
    while start < end && matches!(line[start], b' ' | b'\t') {
        start += 1;
    }
    let mut inner = &line[start..end];
    if inner.first() == Some(&b'|') {
        inner = &inner[1..];
    }
    if inner.last() == Some(&b'|') {
        inner = &inner[..inner.len() - 1];
    }
    if inner.is_empty() {
        return 0;
    }
    let mut cells = 1;
    let mut escaped = false;
    for &b in inner {
        if escaped {
            escaped = false;
        } else if b == b'\\' {
            escaped = true;
        } else if b == b'|' {
            cells += 1;
        }
    }
    cells
}

pub(crate) fn is_table_delimiter_row(line: &[u8]) -> bool {
    let mut saw_dash = false;
    let mut saw_pipe = false;
    for &b in line {
        if b == b'\n' || b == b'\r' {
            break;
        }
        match b {
            b'|' => saw_pipe = true,
            b'-' => saw_dash = true,
            b':' | b' ' | b'\t' => {}
            _ => return false,
        }
    }
    saw_dash && saw_pipe
}

fn scan_paragraph(bytes: &[u8], start: usize, ctx: ScanCtx<'_>) -> RawBlock {
    let mut pos = line_end(bytes, start);
    let mut dollars = OpenDollars::new(start);
    while pos < bytes.len() {
        if is_blank_line(bytes, pos) {
            break;
        }
        // Setext underline: this line is `===` or `---` (possibly indented up
        // to 3 spaces). Promotes the paragraph to a heading.
        if let Some(level) = is_setext_underline(bytes, pos) {
            let end = line_end(bytes, pos);
            return RawBlock {
                kind: RawBlockKind::SetextHeading { level },
                range: start..end,
            };
        }
        if would_start_other_block(bytes, pos, ctx) && !dollars.closes_at(bytes, pos, ctx) {
            break;
        }
        // §GFM tables: a delimiter row directly under this line turns THIS line
        // into a table header, so the paragraph ends one line early and `scan`'s
        // next pass opens the table at it. That is the whole fix for a table
        // nested in a list item / blockquote — those bodies are de-indented and
        // re-scanned as mini-documents, where the item's own first line is an
        // open paragraph the table has to interrupt. Probed AFTER the block
        // starts above, so a pipe-carrying heading / quote / fence line still
        // opens its own block instead of being eaten as a header row.
        if table_delim_after(bytes, pos).is_some() {
            break;
        }
        pos = line_end(bytes, pos);
    }
    RawBlock { kind: RawBlockKind::Paragraph, range: start..pos }
}

pub(crate) fn is_setext_underline(bytes: &[u8], start: usize) -> Option<u8> {
    let line = line_slice(bytes, start);
    let (indent, body) = strip_indent(line, 3);
    if indent > 3 || body.is_empty() {
        return None;
    }
    let c = body[0];
    if c != b'=' && c != b'-' {
        return None;
    }
    let mut len = 0;
    while len < body.len() && body[len] == c {
        len += 1;
    }
    // Only whitespace allowed after the underline chars.
    for &b in &body[len..] {
        if b == b'\n' || b == b'\r' {
            break;
        }
        if b != b' ' && b != b'\t' {
            return None;
        }
    }
    Some(if c == b'=' { 1 } else { 2 })
}

fn scan_indented_code(bytes: &[u8], start: usize) -> Option<RawBlock> {
    let line = line_slice(bytes, start);
    let mut indent = 0;
    let mut idx = 0;
    while idx < line.len() {
        match line[idx] {
            b' ' => {
                indent += 1;
                idx += 1;
            }
            b'\t' => {
                indent += 4;
                idx += 1;
            }
            _ => break,
        }
        if indent >= 4 {
            break;
        }
    }
    if indent < 4 {
        return None;
    }
    if idx >= line.len() || line[idx] == b'\n' || line[idx] == b'\r' {
        return None;
    }
    let mut pos = line_end(bytes, start);
    let mut last_content_end = pos;
    while pos < bytes.len() {
        let l = line_slice(bytes, pos);
        if is_blank_line(bytes, pos) {
            pos = line_end(bytes, pos);
            continue;
        }
        let mut ind = 0;
        let mut i = 0;
        while i < l.len() {
            match l[i] {
                b' ' => {
                    ind += 1;
                    i += 1;
                }
                b'\t' => {
                    ind += 4;
                    i += 1;
                }
                _ => break,
            }
            if ind >= 4 {
                break;
            }
        }
        if ind < 4 {
            break;
        }
        pos = line_end(bytes, pos);
        last_content_end = pos;
    }
    Some(RawBlock { kind: RawBlockKind::IndentedCode, range: start..last_content_end })
}

// ---------------------------------------------------------------------
// Line helpers
// ---------------------------------------------------------------------

pub fn is_blank_line(bytes: &[u8], start: usize) -> bool {
    let line = line_slice(bytes, start);
    line.iter().all(|&b| b == b' ' || b == b'\t' || b == b'\n' || b == b'\r')
}

/// Byte offset of the start of the line after the one containing `start`.
/// Always > start unless we're already at EOF.
///
/// Word-at-a-time (SWAR) newline search: every `scan_*` probe re-derives the
/// current line via this function, so it is the hottest scanner primitive —
/// 8 bytes per iteration beats the bytewise loop ~6x here, and the technique
/// is endianness-safe and needs no SIMD (so the WASM build gets it too).
pub fn line_end(bytes: &[u8], start: usize) -> usize {
    const NL: u64 = 0x0A0A_0A0A_0A0A_0A0A;
    const LO: u64 = 0x0101_0101_0101_0101;
    const HI: u64 = 0x8080_8080_8080_8080;
    let n = bytes.len();
    let mut i = start;
    while i + 8 <= n {
        // XOR against splatted '\n' zeroes any newline byte; the classic
        // (w - 0x01…) & !w & 0x80… trick sets the high bit of each zero byte.
        let w = u64::from_le_bytes(bytes[i..i + 8].try_into().unwrap()) ^ NL;
        let z = w.wrapping_sub(LO) & !w & HI;
        if z != 0 {
            return i + (z.trailing_zeros() >> 3) as usize + 1;
        }
        i += 8;
    }
    while i < n && bytes[i] != b'\n' {
        i += 1;
    }
    if i < n {
        i + 1
    } else {
        i
    }
}

/// Slice of bytes from `start` up to and including the line terminator (or
/// EOF if none).
pub fn line_slice(bytes: &[u8], start: usize) -> &[u8] {
    let end = line_end(bytes, start);
    &bytes[start..end]
}

/// Strip up to `max` leading spaces (tabs count as 4). Returns (indent_width,
/// trimmed_slice).
pub(crate) fn strip_indent(line: &[u8], max: usize) -> (usize, &[u8]) {
    let mut indent = 0;
    let mut i = 0;
    while i < line.len() && indent < max {
        match line[i] {
            b' ' => {
                indent += 1;
                i += 1;
            }
            b'\t' => {
                indent += 4;
                i += 1;
            }
            _ => break,
        }
    }
    (indent, &line[i..])
}

fn line_starts_with_marker(bytes: &[u8], start: usize, marker: u8) -> bool {
    let line = line_slice(bytes, start);
    let (indent, body) = strip_indent(line, 3);
    if indent > 3 {
        return false;
    }
    !body.is_empty() && body[0] == marker
}

pub(crate) fn would_start_other_block(bytes: &[u8], start: usize, ctx: ScanCtx<'_>) -> bool {
    scan_heading(bytes, start).is_some()
        || scan_fence(bytes, start).is_some()
        || (ctx.math && scan_math_block(bytes, start).is_some())
        || scan_hr(bytes, start).is_some()
        || scan_html_block_interrupting(bytes, start)
        || line_starts_component(bytes, start, ctx)
        || line_starts_with_marker(bytes, start, b'>')
        || marker_can_interrupt_paragraph(bytes, start)
}

/// Tracks whether paragraph text has an inline `$$` that is still waiting for its
/// closer, so the closing `$$` of `The energy is $$⏎E = mc^2⏎$$` is read as the end
/// of that inline display math and not as the start of a math block (which would
/// run on and swallow the rest of the document).
///
/// The state is advanced lazily, only when a line that starts with `$$` asks for
/// it, and never moves backwards: a paragraph pays for each line at most once and
/// ordinary paragraphs pay nothing.
#[derive(Clone, Copy, Debug)]
pub(crate) struct OpenDollars {
    /// Line start up to which `state` accounts for the text.
    upto: usize,
    state: Dollars,
    /// Open code fence inside a list item (see [`Self::closes_in_item`]).
    fence: Option<(u8, usize)>,
}

impl OpenDollars {
    pub(crate) fn new(start: usize) -> Self {
        Self { upto: start, state: Dollars::Closed, fence: None }
    }

    /// Advance over the lines before the line start `pos`, all paragraph text.
    pub(crate) fn advance(&mut self, bytes: &[u8], pos: usize) {
        while self.upto < pos {
            let next = line_end(bytes, self.upto);
            self.state = dollars_after(&bytes[self.upto..next], self.state);
            self.upto = next;
        }
    }

    /// Does the line at `pos` close a `$$` left open by the paragraph text before
    /// it, and so continue the paragraph?
    pub(crate) fn closes_at(&mut self, bytes: &[u8], pos: usize, ctx: ScanCtx<'_>) -> bool {
        if !ctx.math || !line_starts_with_dollars(bytes, pos) {
            return false;
        }
        self.advance(bytes, pos);
        self.waits_for_closer()
    }

    pub(crate) fn waits_for_closer(&self) -> bool {
        matches!(self.state, Dollars::Open { math: true, empty: false })
    }

    /// [`Self::closes_at`] for an under-indented line below a list item. The text
    /// before it is the item's raw lines, which may hold other blocks: each block
    /// start or blank line begins afresh, and a fenced code body does not count.
    pub(crate) fn closes_in_item(&mut self, bytes: &[u8], pos: usize, ctx: ScanCtx<'_>) -> bool {
        if !ctx.math || !line_starts_with_dollars(bytes, pos) {
            return false;
        }
        while self.upto < pos {
            let next = line_end(bytes, self.upto);
            let line = &bytes[self.upto..next];
            let text = &line[line.iter().take_while(|&&b| matches!(b, b' ' | b'\t')).count()..];
            self.upto = next;
            if let Some((fc, len)) = self.fence {
                if is_closing_fence(text, 0, fc, len) {
                    self.fence = None;
                }
                continue;
            }
            self.fence = fence_marker(text);
            let no_math = ScanCtx { math: false, ..ctx };
            if self.fence.is_some()
                || is_blank_line(text, 0)
                || would_start_other_block(text, 0, no_math)
            {
                self.state = Dollars::Closed;
            }
            if self.fence.is_none() {
                self.state = dollars_after(line, self.state);
            }
        }
        self.waits_for_closer()
    }
}

/// Inline `$$` state at a line start of paragraph text.
#[derive(Clone, Copy, Debug)]
enum Dollars {
    Closed,
    /// `math`: the opener reads as math and not as a stray `$$` in prose.
    /// `empty`: nothing but whitespace has followed it.
    Open { math: bool, empty: bool },
}

fn line_starts_with_dollars(bytes: &[u8], start: usize) -> bool {
    let (indent, body) = strip_indent(line_slice(bytes, start), 3);
    indent <= 3 && body.starts_with(b"$$")
}

/// The inline `$$` state after `line`, given the state before it. Follows the
/// inline parser: a backslash escapes the next byte, a code span hides its
/// content, any run of two or more `$` opens, and the next such run closes. Code
/// spans are matched within the line only, because later lines may not have
/// arrived yet.
fn dollars_after(line: &[u8], mut state: Dollars) -> Dollars {
    let run_at = |i: usize| line[i..].iter().take_while(|&&b| b == b'$').count();
    if let Dollars::Open { empty, .. } = &mut state {
        // In a quote the line still carries its `>` markers.
        *empty &= line.iter().all(|b| matches!(b, b' ' | b'\t' | b'\n' | b'\r' | b'>'));
    }
    let mut i = 0;
    while i < line.len() {
        let open = matches!(state, Dollars::Open { .. });
        match line[i] {
            b'$' => {
                let run = run_at(i);
                // A closer takes two `$`; an opener's extra `$`s are content.
                i += if open { run.min(2) } else { run };
                if open && run >= 2 {
                    state = Dollars::Closed;
                } else if run >= 2 {
                    let rest = &line[i..];
                    let empty = is_blank_line(rest, 0);
                    state = Dollars::Open { math: empty || reads_as_display_math(rest), empty };
                }
            }
            b'\\' if !open => i += 2,
            b'`' if !open => {
                let run = crate::inline::backtick_run_len(line, i);
                i = crate::inline::matching_backtick_close(line, i + run, run).unwrap_or(i + run);
            }
            _ => i += 1,
        }
    }
    state
}

/// Does the text after an unclosed `$$` on its line read as math? A `$$` in prose
/// (`Rated $$ on the map.`) must not claim the opener of a real block below it, or
/// that block's closer would open a new one and swallow the rest of the document.
fn reads_as_display_math(rest: &[u8]) -> bool {
    rest.iter().any(|b| crate::inline::TEX_SIGNS.contains(b))
        || (rest.iter().any(u8::is_ascii_alphabetic) && !crate::inline::has_word(rest))
}

/// An allowlisted component open tag at the line start interrupts a paragraph,
/// so `text` followed by `<Thinking>` splits cleanly into a paragraph and a
/// component (rather than the tag being absorbed as paragraph text).
fn line_starts_component(bytes: &[u8], start: usize, ctx: ScanCtx<'_>) -> bool {
    if ctx.component_tags.is_empty() || ctx.component_depth >= MAX_COMPONENT_DEPTH {
        return false;
    }
    let line = line_slice(bytes, start);
    let (indent, body) = strip_indent(line, 3);
    indent <= 3 && component_block_open(body, ctx).is_some()
}

/// True iff the line at `start` is a bare INLINE-component open tag (an
/// allowlisted inline tag whose `<tag …>` is the whole line). Such a line skips
/// type-7 HTML-block capture and falls to a paragraph for inline dispatch.
fn line_starts_inline_component(bytes: &[u8], start: usize, tags: &[Box<str>]) -> bool {
    if tags.is_empty() {
        return false;
    }
    let line = line_slice(bytes, start);
    let (indent, body) = strip_indent(line, 3);
    indent <= 3
        && component_open_tag(body, tags).is_some_and(|(_, _, end)| is_blank_line(&body[end..], 0))
}

/// HTML blocks of types 1-6 can interrupt a paragraph; type 7 cannot.
fn scan_html_block_interrupting(bytes: &[u8], start: usize) -> bool {
    if let Some((_, html_type)) = detect_html_block_open(bytes, start) {
        html_type < 7
    } else {
        false
    }
}

// ---------------------------------------------------------------------
// HTML block detection (CommonMark §4.6, all 7 types)
// ---------------------------------------------------------------------

const HTML_BLOCK_TAGS: &[&[u8]] = &[
    b"address", b"article", b"aside", b"base", b"basefont", b"blockquote",
    b"body", b"caption", b"center", b"col", b"colgroup", b"dd", b"details",
    b"dialog", b"dir", b"div", b"dl", b"dt", b"fieldset", b"figcaption",
    b"figure", b"footer", b"form", b"frame", b"frameset", b"h1", b"h2",
    b"h3", b"h4", b"h5", b"h6", b"head", b"header", b"hr", b"html",
    b"iframe", b"legend", b"li", b"link", b"main", b"menu", b"menuitem",
    b"nav", b"noframes", b"ol", b"optgroup", b"option", b"p", b"param",
    b"search", b"section", b"summary", b"table", b"tbody", b"td", b"tfoot",
    b"th", b"thead", b"title", b"tr", b"track", b"ul",
];

const TYPE1_TAGS: &[&[u8]] = &[b"script", b"pre", b"style", b"textarea"];

fn ascii_lower(b: u8) -> u8 {
    if b.is_ascii_uppercase() { b + 32 } else { b }
}

fn eq_ascii_ci(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(x, y)| ascii_lower(*x) == ascii_lower(*y))
}

pub(crate) fn detect_html_block_open(bytes: &[u8], start: usize) -> Option<(usize, u8)> {
    let line = line_slice(bytes, start);
    let (indent, body) = strip_indent(line, 3);
    if indent > 3 || body.len() < 2 || body[0] != b'<' {
        return None;
    }
    // Type 2: <!--
    if body.starts_with(b"<!--") {
        return Some((start, 2));
    }
    // Type 3: <?
    if body.starts_with(b"<?") {
        return Some((start, 3));
    }
    // Type 5: <![CDATA[
    if body.starts_with(b"<![CDATA[") {
        return Some((start, 5));
    }
    // Type 4: <! + uppercase letter
    if body.len() >= 3 && body[1] == b'!' && body[2].is_ascii_uppercase() {
        return Some((start, 4));
    }
    // Type 1: <script | <pre | <style | <textarea  (case-insensitive,
    // followed by whitespace, >, or end of line)
    let after_lt = 1 + if body.get(1) == Some(&b'/') { 1 } else { 0 };
    let name_end = body
        .iter()
        .enumerate()
        .skip(after_lt)
        .find(|(_, b)| !b.is_ascii_alphanumeric() && **b != b'-')
        .map(|(i, _)| i)
        .unwrap_or(body.len());
    if name_end <= after_lt {
        return None;
    }
    let name = &body[after_lt..name_end];
    let after_name = body.get(name_end).copied();
    let valid_after = matches!(
        after_name,
        Some(b' ') | Some(b'\t') | Some(b'\n') | Some(b'\r') | Some(b'>') | None
    );
    if valid_after && TYPE1_TAGS.iter().any(|t| eq_ascii_ci(name, t)) && body.get(1) != Some(&b'/') {
        return Some((start, 1));
    }
    // Type 6: block-level tag, valid after-char includes '/>'
    let valid6 = valid_after
        || (after_name == Some(b'/') && body.get(name_end + 1) == Some(&b'>'));
    if valid6 && HTML_BLOCK_TAGS.iter().any(|t| eq_ascii_ci(name, t)) {
        return Some((start, 6));
    }
    // Type 7: complete opening or closing tag, nothing else on the line
    if is_complete_html_tag_line(body) && !TYPE1_TAGS.iter().any(|t| eq_ascii_ci(name, t)) {
        return Some((start, 7));
    }
    None
}

fn is_complete_html_tag_line(body: &[u8]) -> bool {
    // A line is type 7 iff it's exactly one open or close tag with optional
    // whitespace after. We parse the tag and verify nothing else remains.
    let mut i = 0;
    if body.get(i) != Some(&b'<') {
        return false;
    }
    i += 1;
    let closing = body.get(i) == Some(&b'/');
    if closing {
        i += 1;
    }
    // Tag name: letter then alnum/-
    if i >= body.len() || !body[i].is_ascii_alphabetic() {
        return false;
    }
    while i < body.len() && (body[i].is_ascii_alphanumeric() || body[i] == b'-') {
        i += 1;
    }
    if closing {
        // Closing tag: optional whitespace then >.
        while i < body.len() && (body[i] == b' ' || body[i] == b'\t') {
            i += 1;
        }
        if body.get(i) != Some(&b'>') {
            return false;
        }
        i += 1;
    } else {
        // Opening tag: attributes, then optional / then >.
        loop {
            // Skip whitespace.
            let prev = i;
            while i < body.len() && matches!(body[i], b' ' | b'\t') {
                i += 1;
            }
            if body.get(i) == Some(&b'/') {
                i += 1;
                break;
            }
            if body.get(i) == Some(&b'>') {
                break;
            }
            if i == prev {
                return false; // no progress
            }
            // Attribute name.
            if i >= body.len() || !(body[i].is_ascii_alphabetic() || body[i] == b'_' || body[i] == b':') {
                return false;
            }
            while i < body.len()
                && (body[i].is_ascii_alphanumeric()
                    || matches!(body[i], b'_' | b':' | b'.' | b'-'))
            {
                i += 1;
            }
            // Optional value.
            while i < body.len() && (body[i] == b' ' || body[i] == b'\t') {
                i += 1;
            }
            if body.get(i) == Some(&b'=') {
                i += 1;
                while i < body.len() && (body[i] == b' ' || body[i] == b'\t') {
                    i += 1;
                }
                if body.get(i) == Some(&b'"') {
                    i += 1;
                    while i < body.len() && body[i] != b'"' {
                        i += 1;
                    }
                    if body.get(i) != Some(&b'"') {
                        return false;
                    }
                    i += 1;
                } else if body.get(i) == Some(&b'\'') {
                    i += 1;
                    while i < body.len() && body[i] != b'\'' {
                        i += 1;
                    }
                    if body.get(i) != Some(&b'\'') {
                        return false;
                    }
                    i += 1;
                } else {
                    // Unquoted value.
                    if i >= body.len() {
                        return false;
                    }
                    while i < body.len()
                        && !matches!(body[i], b' ' | b'\t' | b'>' | b'<' | b'\'' | b'"' | b'=' | b'`')
                    {
                        i += 1;
                    }
                }
            }
        }
        if body.get(i) != Some(&b'>') {
            return false;
        }
        i += 1;
    }
    // Only whitespace allowed after.
    while i < body.len() {
        match body[i] {
            b' ' | b'\t' | b'\n' | b'\r' => i += 1,
            _ => return false,
        }
    }
    true
}

/// True iff `line` (a full source line, terminator included) satisfies the
/// type-specific *closing* condition for an HTML block of the given `html_type`
/// (1–5). Types 6/7 have no per-line closer — they end on a blank line — so this
/// returns `false` for them. Extracted so the incremental cache in `parser.rs`
/// can detect the close with byte-for-byte the same predicate as `scan_html_block`.
pub(crate) fn html_block_line_closes(line: &[u8], html_type: u8) -> bool {
    match html_type {
        1 => line_contains_type1_close(line),
        2 => line.windows(3).any(|w| w == b"-->"),
        3 => line.windows(2).any(|w| w == b"?>"),
        4 => line.contains(&b'>'),
        5 => line.windows(3).any(|w| w == b"]]>"),
        _ => false,
    }
}

fn scan_html_block(bytes: &[u8], start: usize) -> Option<RawBlock> {
    let (_, html_type) = detect_html_block_open(bytes, start)?;
    let mut pos = start;
    // `closed` distinguishes "end condition met" from "ran out of input": a
    // type-1–5 block that hasn't seen its closing tag is still open and may
    // absorb more lines (including blank ones).
    let mut closed = false;
    loop {
        let line = line_slice(bytes, pos);
        let end_here = html_block_line_closes(line, html_type);
        let next = line_end(bytes, pos);
        if end_here {
            pos = next;
            closed = true;
            break;
        }
        if (html_type == 6 || html_type == 7) && is_blank_line(bytes, pos) {
            // The blank line terminates types 6/7 and is not part of the block.
            closed = true;
            break;
        }
        if next == pos {
            pos = next;
            break;
        }
        pos = next;
        if pos >= bytes.len() {
            break;
        }
    }
    Some(RawBlock { kind: RawBlockKind::HtmlBlock { closed }, range: start..pos })
}

/// If `body` (a line with leading indent already stripped) begins with an
/// allowlisted component open tag, return `(name, self_closing, end_in_body)`
/// where `end_in_body` is just past the tag's `>`. `None` if it isn't an
/// allowlisted open tag whose `>` is on this line (v1: single-line open tags).
/// Says nothing about what follows the `>`; see [`component_block_open`].
fn component_open_tag<'a>(body: &'a [u8], tags: &[Box<str>]) -> Option<(&'a [u8], bool, usize)> {
    if body.first() != Some(&b'<') {
        return None;
    }
    let name_start = 1;
    let mut i = name_start;
    while i < body.len() && (body[i].is_ascii_alphanumeric() || body[i] == b'-') {
        i += 1;
    }
    if i == name_start {
        return None;
    }
    let name = &body[name_start..i];
    if !tags.iter().any(|t| t.as_bytes() == name) {
        return None;
    }
    // Find the `>` that closes the open tag, tolerating quoted attribute values.
    let mut in_quote = 0u8;
    while i < body.len() {
        let c = body[i];
        if in_quote != 0 {
            if c == in_quote {
                in_quote = 0;
            }
        } else if c == b'"' || c == b'\'' {
            in_quote = c;
        } else if c == b'>' {
            // Self-closing iff the last non-space byte before `>` is `/`.
            let mut k = i;
            while k > name_start && matches!(body[k - 1], b' ' | b'\t') {
                k -= 1;
            }
            let self_closing = body[k - 1] == b'/';
            return Some((name, self_closing, i + 1));
        }
        i += 1;
    }
    None
}

/// The open tag of a component BLOCK (see [`component_block_open`]).
pub(crate) struct ComponentOpen<'a> {
    pub(crate) name: &'a [u8],
    pub(crate) self_closing: bool,
    /// Offset just past the tag's `>`.
    end: usize,
    /// The matching close tag is on the same line.
    closed: bool,
}

/// Does `body` (a line with its indent stripped) open a component BLOCK?
///
/// The tag may be followed by text (`<think>The user wants…`), but only when the
/// component then spans the rest of the line: either its close tag is not on this
/// line, or nothing comes after it (`<think>brief</think>`). Text after the close
/// (`<tik>AAPL</tik> is up.`) means the tag is used inline in a sentence, and
/// opening a block there would swallow the blocks that follow. A name that is
/// also an inline component keeps its inline reading unless it stands alone.
pub(crate) fn component_block_open<'a>(body: &'a [u8], ctx: ScanCtx<'_>) -> Option<ComponentOpen<'a>> {
    let (name, self_closing, end) = component_open_tag(body, ctx.component_tags)?;
    let rest = &body[end..];
    if opens_too_many_components(rest, ctx) {
        return None;
    }
    let mut open = ComponentOpen { name, self_closing, end, closed: false };
    if is_blank_line(rest, 0) {
        return Some(open);
    }
    if self_closing || ctx.inline_component_tags.iter().any(|t| t.as_bytes() == name) {
        return None;
    }
    if let Some(close) = crate::inline::find_inline_close(rest, 0, name) {
        if !is_blank_line(&rest[close + close_tag_len(name)..], 0) {
            return None;
        }
        open.closed = true;
    }
    Some(open)
}

/// Does a component's first line go on to open more than `MAX_STACKED_TAGS`
/// further ones (`<a><b>…`, or with list and quote markers in between)? Each would
/// nest another block that parses the rest of the line again, so such a line is
/// plain text. Real output stacks two or three.
///
/// Only the first `STACK_WINDOW` bytes count, which keeps the check constant-time.
pub(crate) fn opens_too_many_components(rest: &[u8], ctx: ScanCtx<'_>) -> bool {
    const MAX_STACKED_TAGS: usize = 4;
    const STACK_WINDOW: usize = 256;
    let window = &rest[..rest.len().min(STACK_WINDOW)];
    let is_marker = |b: &&u8| matches!(b, b' ' | b'\t' | b'>' | b'-' | b'*' | b'+' | b'.' | b')' | b'0'..=b'9');
    let mut at = 0;
    for _ in 0..=MAX_STACKED_TAGS {
        at += window[at..].iter().take_while(is_marker).count();
        match component_open_tag(&window[at..], ctx.component_tags) {
            Some((_, false, end)) => at += end,
            _ => return false,
        }
    }
    true
}

/// Length of `</name>`.
pub(crate) fn close_tag_len(name: &[u8]) -> usize {
    name.len() + 3
}

/// Line-by-line search for the close tag of an open component block. The one
/// definition of where such a block ends, shared by the scanner and the streaming
/// component cache.
#[derive(Clone, Copy)]
pub(crate) struct ComponentLines {
    /// Same-tag nesting depth; the block ends when it reaches 0.
    depth: usize,
    /// Inside a ``` / ~~~ fence, where tags are content.
    in_fence: bool,
    /// The same for a fence indented by 4+ spaces, which belongs to a nested list
    /// item. Kept apart because it hides only lines indented like itself: at that
    /// depth the marker may as well be the text of an indented code block.
    in_indented_fence: bool,
}

impl ComponentLines {
    pub(crate) fn new() -> Self {
        Self { depth: 1, in_fence: false, in_indented_fence: false }
    }

    /// Classify one line of the body. Returns the `(start, end)` of the close tag
    /// within `line` if it ends the block.
    ///
    /// `</name>` counts as a close at the start of a line, whatever follows
    /// (`</think>The answer is 4.`), and at the end of one (`…so 4.</think>`).
    /// Anywhere else, in a code span, or paired with an open tag on the same line,
    /// it is content. So is a tag alone behind 4+ spaces, as it is in Markdown.
    ///
    /// The end of a line is only known once its newline is there. Until then a tag
    /// after text (`use </think>`) does not close, or a sentence that goes on would
    /// close and reopen the block, reparsing all of it each time.
    pub(crate) fn step(&mut self, line: &[u8], name: &[u8], ctx: ScanCtx<'_>) -> Option<(usize, usize)> {
        use crate::inline::{backtick_run_len, inline_open_same, is_inline_close_tag, matching_backtick_close};
        let line_is_complete = !ctx.open_tail || line.ends_with(b"\n");
        let (_, mut body) = strip_indent(line, 3);
        let indented = matches!(body.first(), Some(b' ' | b'\t'));
        body = &body[body.iter().take_while(|&&b| matches!(b, b' ' | b'\t')).count()..];
        if body.is_empty() || is_blank_line(body, 0) {
            return None;
        }
        let base = line.len() - body.len();
        let is_fence = body.starts_with(b"```") || body.starts_with(b"~~~");
        if self.in_fence || !indented {
            self.in_indented_fence = false;
            if is_fence && !indented {
                self.in_fence = !self.in_fence;
                return None;
            }
        } else if is_fence {
            self.in_indented_fence = !self.in_indented_fence;
        }
        if self.in_fence || self.in_indented_fence || !body.contains(&b'<') {
            return None;
        }
        // Open tags on this line that wait for a close, and whether the first of
        // them starts the line and so opens a nested block if none arrives.
        let mut pending = 0usize;
        let mut nested_block = false;
        let mut i = 0;
        while i < body.len() {
            match body[i] {
                b'`' => {
                    let run = backtick_run_len(body, i);
                    i = matching_backtick_close(body, i + run, run).unwrap_or(i + run);
                }
                b'<' if is_inline_close_tag(body, i, name) => {
                    let end = i + close_tag_len(name);
                    if pending > 0 {
                        pending -= 1;
                    } else if (i == 0 && !indented)
                        || (i > 0 && line_is_complete && is_blank_line(&body[end..], 0))
                    {
                        self.depth -= 1;
                        if self.depth == 0 {
                            return Some((base + i, base + end));
                        }
                    }
                    i = end;
                }
                b'<' => match inline_open_same(body, i, name) {
                    Some(end) => {
                        if pending == 0 {
                            nested_block =
                                i == 0
                                    && !indented
                                    && (is_blank_line(&body[end..], 0)
                                        || component_block_open(body, ctx).is_some());
                        }
                        pending += 1;
                        i = end;
                    }
                    None => i += 1,
                },
                _ => i += 1,
            }
        }
        if pending > 0 && nested_block {
            self.depth += 1;
        }
        None
    }

    /// Does the unfinished line `partial` already close the block? Only a tag at
    /// its start can, and that is final whatever follows.
    pub(crate) fn closes_at_start(&self, partial: &[u8], name: &[u8]) -> bool {
        let (_, body) = strip_indent(partial, 3);
        self.depth == 1 && !self.in_fence && crate::inline::is_inline_close_tag(body, 0, name)
    }

    /// How many bytes at the end of the unfinished line `partial` may turn out to
    /// be the block's close tag: a whole one, or the beginning of one. They stay
    /// hidden until more text decides, so a tag that arrives after text neither
    /// flashes as text nor closes the block too early.
    pub(crate) fn held_len(&self, partial: &[u8], name: &[u8], ctx: ScanCtx<'_>) -> usize {
        if !ctx.open_tail || self.depth != 1 || self.in_fence || partial.ends_with(b"\n") {
            return 0;
        }
        let is_close = |at: usize| crate::inline::is_inline_close_tag(partial, at, name);
        let text = partial.trim_ascii_end().len();
        if text.checked_sub(close_tag_len(name)).is_some_and(is_close) {
            return partial.len() - (text - close_tag_len(name));
        }
        let from = partial.len().saturating_sub(close_tag_len(name));
        let Some(at) = partial[from..].iter().rposition(|&b| b == b'<').map(|r| from + r) else {
            return 0;
        };
        let begun = &partial[at + 1..];
        let is_begun = match begun.strip_prefix(b"/") {
            Some(typed) => name.starts_with(typed),
            None => begun.is_empty(),
        };
        if is_begun { partial.len() - at } else { 0 }
    }
}

/// Component container (`<Tag …>…</Tag>`) for an allowlisted `Tag`. The body is
/// markdown (rendered recursively). Scans line-by-line for the matching close
/// (see [`ComponentLines`]). Blank-line tolerant. Self-closing `<Tag/>` is a
/// terminated empty container.
fn scan_component_block(bytes: &[u8], start: usize, ctx: ScanCtx<'_>) -> Option<RawBlock> {
    let line = line_slice(bytes, start);
    let (indent, body) = strip_indent(line, 3);
    if indent > 3 {
        return None;
    }
    let open = component_block_open(body, ctx)?;
    let name = open.name;
    let mut pos = line_end(bytes, start);
    let mut terminated = open.self_closing || open.closed;
    let mut held = 0;
    if !terminated {
        let mut lines = ComponentLines::new();
        // Text after the open tag is the body's first line. It holds no close tag
        // that ends the block, or the block would not have opened.
        let first = &body[open.end..];
        held = lines.held_len(first, name, ctx);
        lines.step(first, name, ctx);
        while !terminated && pos < bytes.len() {
            let next = line_end(bytes, pos);
            let line = &bytes[pos..next];
            held = lines.held_len(line, name, ctx);
            let close = lines.step(line, name, ctx);
            terminated = close.is_some();
            pos = close.map_or(next, |(_, end)| end_after_closer(bytes, pos + end));
        }
    }
    if terminated {
        held = 0;
    }
    let tag = String::from_utf8_lossy(name).into_owned();
    Some(RawBlock {
        kind: RawBlockKind::ComponentBlock { tag, terminated, held },
        range: start..pos,
    })
}

/// Byte range of a component block's inner (markdown) content within its own
/// slice: from just past the open tag's `>` to the start of the matching close
/// tag (or the slice end if not terminated). The scanner ends a terminated block
/// right after its close tag, so that tag is simply the last one in the slice.
/// Returns `(open_end, inner_end)`.
pub(crate) fn component_inner_range(slice: &str, tag: &str, terminated: bool) -> (usize, usize) {
    // First unquoted `>` ends the open tag.
    let mut open_end = slice.len();
    let mut in_quote = 0u8;
    for (i, &c) in line_slice(slice.as_bytes(), 0).iter().enumerate() {
        if in_quote != 0 {
            if c == in_quote {
                in_quote = 0;
            }
        } else if c == b'"' || c == b'\'' {
            in_quote = c;
        } else if c == b'>' {
            open_end = i + 1;
            break;
        }
    }
    let close = if terminated { slice[open_end..].rfind(&format!("</{tag}>")) } else { None };
    (open_end, close.map_or(slice.len(), |at| open_end + at))
}

fn line_contains_type1_close(line: &[u8]) -> bool {
    let mut i = 0;
    while i + 1 < line.len() {
        if line[i] == b'<' && line[i + 1] == b'/' {
            let after = i + 2;
            for tag in TYPE1_TAGS {
                if after + tag.len() <= line.len() && eq_ascii_ci(&line[after..after + tag.len()], tag) {
                    return true;
                }
            }
        }
        i += 1;
    }
    false
}

// ---------------------------------------------------------------------
// Link reference definition: `[label]: url "title"`  (CommonMark §4.7)
// ---------------------------------------------------------------------

fn scan_link_ref_def(bytes: &[u8], start: usize) -> Option<RawBlock> {
    let (_label, end) = parse_link_ref_def(bytes, start)?;
    Some(RawBlock { kind: RawBlockKind::LinkRefDefinition, range: start..end })
}

/// Returns `((label, url, title_opt), end_byte_offset)` if `bytes[start..]`
/// begins with a valid link reference definition. Used by both scanner and
/// parser (no duplicate parsing logic).
pub fn parse_link_ref_def(
    bytes: &[u8],
    start: usize,
) -> Option<((String, String, Option<String>), usize)> {
    // Leading indent up to 3.
    let mut pos = start;
    let mut indent = 0;
    while pos < bytes.len() && bytes[pos] == b' ' && indent < 4 {
        pos += 1;
        indent += 1;
    }
    if indent > 3 || pos >= bytes.len() || bytes[pos] != b'[' {
        return None;
    }
    pos += 1;
    // Label (may span lines but not blank lines).
    let label_start = pos;
    let mut depth = 1;
    while pos < bytes.len() && depth > 0 {
        let b = bytes[pos];
        if b == b'\\' && pos + 1 < bytes.len() {
            pos += 2;
            continue;
        }
        if b == b'[' {
            depth += 1;
            pos += 1;
            continue;
        }
        if b == b']' {
            depth -= 1;
            if depth == 0 {
                break;
            }
            pos += 1;
            continue;
        }
        if b == b'\n' {
            if pos + 1 < bytes.len() && bytes[pos + 1] == b'\n' {
                return None;
            }
            pos += 1;
            continue;
        }
        pos += 1;
    }
    if depth != 0 || pos >= bytes.len() {
        return None;
    }
    let label_end = pos;
    if label_end == label_start || bytes[label_start..label_end].iter().all(|&b| matches!(b, b' ' | b'\t' | b'\n' | b'\r')) {
        return None;
    }
    // A label may not contain unescaped brackets (§6.3); such a "definition"
    // is just paragraph text.
    if let Ok(lbl) = std::str::from_utf8(&bytes[label_start..label_end]) {
        if !crate::render::valid_link_label(lbl) {
            return None;
        }
    }
    pos += 1; // past ]
    if bytes.get(pos) != Some(&b':') {
        return None;
    }
    pos += 1;
    // Skip whitespace, possibly one newline.
    let mut newlines = 0;
    while pos < bytes.len() && matches!(bytes[pos], b' ' | b'\t' | b'\n' | b'\r') {
        if bytes[pos] == b'\n' {
            newlines += 1;
            if newlines > 1 {
                return None;
            }
        }
        pos += 1;
    }
    if pos >= bytes.len() {
        return None;
    }
    // Read URL.
    let (url, after_url) = if bytes[pos] == b'<' {
        let mut j = pos + 1;
        while j < bytes.len() && bytes[j] != b'>' && bytes[j] != b'\n' && bytes[j] != b'<' {
            if bytes[j] == b'\\' && j + 1 < bytes.len() {
                j += 2;
            } else {
                j += 1;
            }
        }
        if j >= bytes.len() || bytes[j] != b'>' {
            return None;
        }
        let u = std::str::from_utf8(&bytes[pos + 1..j]).ok()?.to_string();
        (u, j + 1)
    } else {
        let s = pos;
        while pos < bytes.len()
            && !matches!(bytes[pos], b' ' | b'\t' | b'\n' | b'\r')
            && bytes[pos] >= 0x20
        {
            if bytes[pos] == b'\\' && pos + 1 < bytes.len() {
                pos += 2;
            } else {
                pos += 1;
            }
        }
        if pos == s {
            return None;
        }
        (std::str::from_utf8(&bytes[s..pos]).ok()?.to_string(), pos)
    };
    pos = after_url;
    // Optional title — may be on next line.
    let after_url_pos = pos;
    let mut title_pos = pos;
    let mut ws_nl = 0;
    while title_pos < bytes.len() && matches!(bytes[title_pos], b' ' | b'\t' | b'\n' | b'\r') {
        if bytes[title_pos] == b'\n' {
            ws_nl += 1;
            if ws_nl > 1 {
                break;
            }
        }
        title_pos += 1;
    }
    let mut title: Option<String> = None;
    let mut end_after_title = pos;
    let mut accepted_title = false;
    // A title must be separated from the destination by whitespace; if a
    // title-opener abuts the destination (e.g. `<bar>(baz)`) it is not a title,
    // and the trailing junk makes the whole definition invalid.
    if title_pos > after_url_pos
        && title_pos < bytes.len()
        && matches!(bytes[title_pos], b'"' | b'\'' | b'(')
        && ws_nl <= 1
    {
        let close = match bytes[title_pos] {
            b'"' => b'"',
            b'\'' => b'\'',
            _ => b')',
        };
        let mut j = title_pos + 1;
        let mut had_blank = false;
        let mut prev_nl = false;
        while j < bytes.len() && bytes[j] != close {
            if bytes[j] == b'\\' && j + 1 < bytes.len() {
                j += 2;
                prev_nl = false;
                continue;
            }
            if bytes[j] == b'\n' {
                if prev_nl {
                    had_blank = true;
                    break;
                }
                prev_nl = true;
            } else if !matches!(bytes[j], b' ' | b'\t' | b'\r') {
                prev_nl = false;
            }
            j += 1;
        }
        if !had_blank && j < bytes.len() && bytes[j] == close {
            let t = std::str::from_utf8(&bytes[title_pos + 1..j]).ok()?.to_string();
            // Rest of line after closing must be whitespace.
            let mut k = j + 1;
            while k < bytes.len() && matches!(bytes[k], b' ' | b'\t') {
                k += 1;
            }
            if k >= bytes.len() || bytes[k] == b'\n' || bytes[k] == b'\r' {
                title = Some(t);
                let next = if k < bytes.len() {
                    line_end(bytes, k)
                } else {
                    k
                };
                end_after_title = next;
                accepted_title = true;
            }
        }
    }
    let final_end = if accepted_title {
        end_after_title
    } else {
        // No (valid) title; URL line must end with whitespace + newline.
        let mut k = after_url_pos;
        while k < bytes.len() && matches!(bytes[k], b' ' | b'\t') {
            k += 1;
        }
        if k < bytes.len() && bytes[k] != b'\n' && bytes[k] != b'\r' {
            return None;
        }
        if k < bytes.len() {
            line_end(bytes, k)
        } else {
            k
        }
    };
    let label_bytes = &bytes[label_start..label_end];
    let label_str = std::str::from_utf8(label_bytes).ok()?;
    // CommonMark: label can't be only whitespace (already checked).
    Some(((label_str.to_string(), url, title), final_end))
}

/// CommonMark rule: an ordered list with start != 1 can NOT interrupt a
/// paragraph. Also: an EMPTY marker (e.g. just `*` on a line) does not
/// interrupt — that prevents `*foo bar\n*\n` from being chopped into a
/// paragraph + empty list mid-stream.
fn marker_can_interrupt_paragraph(bytes: &[u8], start: usize) -> bool {
    match detect_list_marker(bytes, start) {
        Some(m) => {
            if m.ordered && m.start_num != 1 {
                return false;
            }
            // Reject empty markers (marker char at end of line).
            let line = line_slice(bytes, start);
            let (indent, body) = strip_indent(line, 3);
            let _ = indent;
            let marker_w = if m.ordered {
                body.iter().position(|&b| !b.is_ascii_digit()).unwrap_or(0) + 1
            } else {
                1
            };
            // After the marker (and optional space), there must be non-ws.
            let mut i = marker_w;
            while i < body.len() && (body[i] == b' ' || body[i] == b'\t') {
                i += 1;
            }
            i < body.len() && body[i] != b'\n' && body[i] != b'\r'
        }
        None => false,
    }
}
