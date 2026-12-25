//! GFM footnotes (gated on gfm_footnotes). References render speculatively
//! (committed blocks freeze), the section is emitted at finalize, numbering is
//! by first-reference order and stable across streaming.

use brook_md_core::StreamParser;

fn render(md: &str) -> String {
    let mut p = StreamParser::new().with_gfm_footnotes(true);
    p.append(md);
    p.finalize();
    collect(&p)
}

fn render_streamed(md: &str) -> String {
    let mut p = StreamParser::new().with_gfm_footnotes(true);
    for ch in md.chars() {
        let mut buf = [0u8; 4];
        p.append(ch.encode_utf8(&mut buf));
    }
    p.finalize();
    collect(&p)
}

fn collect(p: &StreamParser) -> String {
    let mut out = String::new();
    for b in p.all_blocks() {
        out.push_str(&b.html);
    }
    out
}

#[test]
fn basic_reference_and_definition() {
    let out = render("Text[^1].\n\n[^1]: A note.\n");
    assert!(
        out.contains("<sup class=\"footnote-ref\"><a href=\"#fn-1\" id=\"fnref-1\">1</a></sup>"),
        "ref: {out}"
    );
    assert!(out.contains("<section class=\"footnotes\""), "section: {out}");
    assert!(out.contains("<li id=\"fn-1\">A note."), "def: {out}");
    assert!(out.contains("href=\"#fnref-1\""), "backref: {out}");
    // The definition line must NOT render as a paragraph.
    assert!(!out.contains("<p>[^1]:"), "def leaked as paragraph: {out}");
    assert!(!out.contains("[^1]: A note."), "raw def text leaked: {out}");
}

#[test]
fn numbered_by_reference_order_not_definition_order() {
    // [^b] is referenced first → 1; [^a] second → 2, regardless of def order.
    let out = render("First [^b] then [^a].\n\n[^a]: Apple\n\n[^b]: Banana\n");
    assert!(out.contains("#fn-1\" id=\"fnref-1\">1</a></sup> then"), "b should be 1: {out}");
    assert!(out.contains("id=\"fnref-2\">2</a></sup>."), "a should be 2: {out}");
    // Section ordered by number: 1 = Banana (b), 2 = Apple (a).
    let one = out.find("<li id=\"fn-1\">Banana").unwrap();
    let two = out.find("<li id=\"fn-2\">Apple").unwrap();
    assert!(one < two, "section order: {out}");
}

#[test]
fn repeated_reference_same_label_reuses_number() {
    let out = render("[^1] and [^1] again.\n\n[^1]: once.\n");
    let refs = out.matches("href=\"#fn-1\"").count();
    assert!(refs >= 2, "both refs link to fn-1: {out}");
    // Only one definition item.
    assert_eq!(out.matches("<li id=\"fn-1\">").count(), 1, "one def item: {out}");
    assert!(!out.contains("fn-2"), "no second footnote: {out}");
}

#[test]
fn definition_before_reference() {
    let out = render("[^1]: Defined first.\n\nThen [^1].\n");
    assert!(out.contains("id=\"fnref-1\">1</a></sup>"), "ref renders: {out}");
    assert!(out.contains("<li id=\"fn-1\">Defined first."), "def: {out}");
}

#[test]
fn dangling_reference_without_definition_is_honest() {
    // Speculative render (streaming can't see the future); empty section item.
    let out = render("See [^x].\n");
    assert!(out.contains("id=\"fnref-1\">1</a></sup>"), "still renders a ref: {out}");
    assert!(out.contains("<li id=\"fn-1\">"), "empty section item exists: {out}");
}

#[test]
fn unreferenced_definition_is_omitted() {
    let out = render("Just text.\n\n[^unused]: nobody references me.\n");
    assert!(!out.contains("<section class=\"footnotes\""), "no section when no refs: {out}");
    assert!(!out.contains("nobody references me"), "unused def not rendered: {out}");
}

#[test]
fn off_by_default_renders_literal() {
    let mut p = StreamParser::new(); // footnotes OFF
    p.append("Text[^1].\n\n[^1]: A note.\n");
    p.finalize();
    let out = collect(&p);
    assert!(!out.contains("footnote-ref"), "no footnote markup when off: {out}");
    assert!(out.contains("[^1]"), "ref stays literal: {out}");
}

#[test]
fn streaming_converges_to_oneshot() {
    // The numbering-stability contract: committed <sup>N</sup> must match a
    // one-shot parse even when fed one character at a time.
    for md in [
        "Body [^1] and [^2].\n\n[^1]: first\n\n[^2]: second\n",
        "Para one [^a].\n\nPara two [^b] and [^a] again.\n\n[^a]: AA\n\n[^b]: BB\n",
        "No defs here [^x] [^y].\n",
    ] {
        assert_eq!(render_streamed(md), render(md), "diverged for {md:?}");
    }
}

#[test]
fn repeated_references_get_unique_ids() {
    let out = render("[^a] foo [^a] bar [^a].\n\n[^a]: note.\n");
    // Each of the three references to the same label gets a unique id.
    assert!(out.contains("id=\"fnref-1\""), "1st ref id: {out}");
    assert!(out.contains("id=\"fnref-1-2\""), "2nd ref id: {out}");
    assert!(out.contains("id=\"fnref-1-3\""), "3rd ref id: {out}");
    // No duplicate plain fnref-1 id (would be 1 occurrence: the first).
    assert_eq!(out.matches("id=\"fnref-1\"").count(), 1, "no duplicate fnref-1: {out}");
}

#[test]
fn section_has_one_backref_per_reference() {
    let out = render("[^a] and [^a] again.\n\n[^a]: note.\n");
    // Find the section, count backrefs in it.
    let sec = &out[out.find("<section").unwrap()..];
    assert!(sec.contains("href=\"#fnref-1\""), "backref 1: {sec}");
    assert!(sec.contains("href=\"#fnref-1-2\""), "backref 2: {sec}");
    assert_eq!(sec.matches("class=\"footnote-backref\"").count(), 2, "exactly 2 backrefs: {sec}");
}

#[test]
fn repeated_references_converge_under_streaming() {
    // Cross-boundary occurrence stability: a [^a] that commits, then more [^a]
    // in the tail, must keep continuing ids (1, 1-2, 1-3), not restart.
    for md in [
        "[^a] foo [^a] bar [^a].\n\n[^a]: x\n",
        "First [^a].\n\nThen [^a] and [^b] and [^a].\n\n[^a]: A\n\n[^b]: B\n",
    ] {
        assert_eq!(render_streamed(md), render(md), "diverged for {md:?}");
    }
}

#[test]
fn adjacent_definitions_without_blank_lines() {
    // GitHub allows footnote defs on consecutive lines; the scanner groups them
    // into one paragraph block, so the extractor must split them.
    let md = "See [^a] and [^b].\n\n[^a]: First note.\n[^b]: Second note.\n";
    let out = render(md);
    assert!(out.contains("<li id=\"fn-1\">First note."), "def a: {out}");
    assert!(out.contains("<li id=\"fn-2\">Second note."), "def b: {out}");
    // Exactly two reference sups in the body (no third from a swallowed def).
    assert_eq!(out.matches("class=\"footnote-ref\"").count(), 2, "exactly 2 refs: {out}");
    assert_eq!(render_streamed(md), out, "streaming diverged");
}

/// Every place a footnote id or link can come from: paragraph, heading, list item,
/// table cell, quote, the section, a definition that refers to another note.
const EVERYWHERE: &str = "# H[^a]\n\nText [^a] and [^b], *again [^a]*.\n\n- item [^b]\n- two [^c]\n\n\
    | h [^a] | k |\n|---|---|\n| c [^c] | [^b] |\n\n> quote [^d]\n\n\
    [^a]: see [^b]\n\n[^b]: B\n\n[^c]: C\n\n[^d]: D\n";

fn render_prefixed(md: &str, prefix: &str, chunk: usize) -> String {
    let mut p = StreamParser::new().with_gfm_footnotes(true).with_footnote_id_prefix(prefix);
    let chars: Vec<char> = md.chars().collect();
    for c in chars.chunks(chunk) {
        p.append(&c.iter().collect::<String>());
    }
    p.finalize();
    collect(&p)
}

/// The values of every `id` in `html`, and the targets of every `href="#…"`.
fn ids_and_targets(html: &str) -> (Vec<&str>, Vec<&str>) {
    let values = |start: &str| -> Vec<&str> {
        html.split(start).skip(1).map(|rest| rest.split('"').next().unwrap()).collect()
    };
    (values(" id=\""), values(" href=\"#"))
}

/// `EVERYWHERE` as it must look with the normalized prefix `kept`: the plain render
/// with the prefix in every id and link, and `_K` for the Kth reference to a note.
fn expect_prefixed(kept: &str) -> String {
    let mut html = render(EVERYWHERE);
    if !kept.is_empty() {
        for (n, k) in (1..=4).flat_map(|n| (2..=9).map(move |k| (n, k))) {
            html = html.replace(&format!("fnref-{n}-{k}\""), &format!("fnref-{n}_{k}\""));
        }
    }
    html.replace("fn-", &format!("fn-{kept}")).replace("fnref-", &format!("fnref-{kept}"))
}

#[test]
fn id_prefix_goes_into_every_id_and_link_and_nowhere_else() {
    let want = expect_prefixed("m1-");
    assert!(want.contains("id=\"fnref-m1-1_3\"") && want.contains("href=\"#fn-m1-4\""), "{want}");
    for chunk in [1, 2, 7, usize::MAX] {
        assert_eq!(render_prefixed(EVERYWHERE, "m1-", chunk), want, "chunk {chunk}");
        assert_eq!(render_prefixed(EVERYWHERE, "m1", chunk), want, "a missing `-` is added");
        assert_eq!(render_prefixed(EVERYWHERE, "", chunk), render(EVERYWHERE), "chunk {chunk}");
    }
}

#[test]
fn documents_with_different_prefixes_share_no_ids() {
    // `m1`/`m11` and `1`/`11` would meet at `m111` without a separator.
    // Each note is referenced three times: `x` and `x-1`, or no prefix and `1`, would
    // meet at `x-1-2` and `1-2` if the reference number also followed a `-`.
    let many = (1..=12).map(|i| format!("[^n{i}] ")).collect::<String>().repeat(3);
    let docs = [
        "m1-", "m2-", "m11", "1", "11", "", "x", "x-1", "x-1-2", "x-1_2", "x_1", "1-2", "1_2", "-", "--", "-1", "_",
    ]
    .map(|p| render_prefixed(&many, p, 3));
    let mut seen = std::collections::HashSet::new();
    for html in &docs {
        let (ids, targets) = ids_and_targets(html);
        assert_eq!(ids.len(), 48, "{html}");
        for id in &ids {
            assert!(seen.insert(id.to_string()), "id {id} is used twice");
        }
        for target in targets {
            assert!(ids.contains(&target), "#{target} leads nowhere in its own document");
        }
    }
}

#[test]
fn hostile_id_prefixes_cannot_leave_the_attribute() {
    for (raw, kept) in [
        ("\"><script>alert(1)</script>", "scriptalert1script-"),
        ("' onclick='x", "onclickx-"),
        ("a b\tc\nd", "abcd-"),
        ("&quot;&#34;", "quot34-"),
        ("\u{0}F\u{1}9\u{1}a\u{0}", "F9a-"),
        ("m\u{441}\u{1F600}\u{202E}/..?#%22:", "m22-"),
        ("\"<>&", ""),
        ("--", "--"),
        ("7", "7--"),
        ("7-", "7--"),
        ("7-1", "7-1-"),
    ] {
        assert_eq!(render_prefixed(EVERYWHERE, raw, 5), expect_prefixed(kept), "prefix {raw:?}");
    }
    let long = render_prefixed("x[^1]", &"ab".repeat(5_000), 1);
    assert!(long.contains(&format!("href=\"#fn-{}-1\"", "ab".repeat(32))), "{long}");
}
