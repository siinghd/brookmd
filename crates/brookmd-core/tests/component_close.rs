//! Where an opt-in component block opens and closes. A reasoning block that is
//! closed at the end of a line (`…so 4.</think>`) or opened with text on the
//! same line must not swallow the answer that follows it.

use brook_md_core::StreamParser;

fn parser() -> StreamParser {
    StreamParser::new().with_component_tags(vec!["think".into(), "Card".into()])
}

fn collect(p: &StreamParser) -> String {
    p.all_blocks().map(|b| b.html.as_str()).collect()
}

/// Settled HTML of `md`, after asserting that every two-way split and a
/// per-character feed settle on the same bytes and that each mid-stream view
/// equals a one-shot parse of the same prefix.
fn check_with(md: &str, parser: fn() -> StreamParser) -> String {
    let once = |s: &str| {
        let mut p = parser();
        p.append(s);
        p
    };
    let mut whole = once(md);
    whole.finalize();
    let want = collect(&whole);
    let mut live = parser();
    for (at, ch) in md.char_indices() {
        let mut p = once(&md[..at]);
        p.append(&md[at..]);
        p.finalize();
        assert_eq!(collect(&p), want, "split at {at} diverged for {md:?}");
        let next = at + ch.len_utf8();
        live.append(&md[at..next]);
        assert_eq!(collect(&live), collect(&once(&md[..next])), "open view at {:?}", &md[..next]);
    }
    live.finalize();
    assert_eq!(collect(&live), want, "per-char feed diverged for {md:?}");
    want
}

fn check(md: &str) -> String {
    check_with(md, parser)
}

#[test]
fn close_at_the_end_of_a_line_ends_the_block() {
    let want = "<think>\n<p>r.</p>\n</think><h1>Answer</h1>";
    for md in [
        "<think>\nr.</think>\n\n# Answer\n",
        "<think>\nr.\n</think>\n\n# Answer\n",
        "<think>r.</think>\n\n# Answer\n",
        "<think>r.\n</think>\n# Answer\n",
        "<think>r.</think>  \n# Answer\n",
    ] {
        assert_eq!(check(md), want, "{md:?}");
    }
    assert_eq!(
        check("<think>\n- a\n- b</think>\nAnswer\n"),
        "<think>\n<ul>\n<li>a</li>\n<li>b</li>\n</ul>\n</think><p>Answer</p>"
    );
}

#[test]
fn text_may_follow_the_open_tag() {
    assert_eq!(
        check("<think>The user\nwants **x**.\n\nSo y.\n</think>\n\nAnswer\n"),
        "<think>\n<p>The user\nwants <strong>x</strong>.</p>\n<p>So y.</p>\n</think><p>Answer</p>"
    );
    // The first body line takes part in fence tracking like any other.
    assert_eq!(
        check("<think>```\n</think>\n```\n</think>\nAnswer\n"),
        "<think>\n<pre><code>&lt;/think&gt;\n</code></pre>\n</think><p>Answer</p>"
    );
    // It interrupts a paragraph, as a tag alone on its line already did.
    assert_eq!(
        check("Hm\n<think>r</think>\nAnswer\n"),
        "<p>Hm</p><think>\n<p>r</p>\n</think><p>Answer</p>"
    );
}

#[test]
fn a_tag_used_inside_a_sentence_is_not_a_block() {
    for md in [
        "<Card>AAPL</Card> is up today.\n\n# Next\n",
        "text <Card>AAPL</Card>\n\n# Next\n",
        "<Card>a</Card> and <Card>b</Card>\n\n# Next\n",
        "<Card/> is up\n\n# Next\n",
    ] {
        let html = check(md);
        assert!(!html.contains("<Card>"), "{md:?}: {html}");
        assert!(html.ends_with("<h1>Next</h1>"), "{md:?}: {html}");
    }
}

#[test]
fn close_tag_in_code_or_mid_sentence_is_content() {
    for (md, inner) in [
        ("<think>\nuse `</think>`\n</think>\nA\n", "<p>use <code>&lt;/think&gt;</code></p>"),
        ("<think>use `</think>`\n</think>\nA\n", "<p>use <code>&lt;/think&gt;</code></p>"),
        ("<think>\n~~~\nx</think>\n~~~\n</think>\nA\n", "<pre><code>x&lt;/think&gt;\n</code></pre>"),
        ("<think>\nthe </think> tag\n</think>\nA\n", "<p>the &lt;/think&gt; tag</p>"),
    ] {
        assert_eq!(check(md), format!("<think>\n{inner}\n</think><p>A</p>"), "{md:?}");
    }
}

#[test]
fn same_tag_pairs_on_one_line_do_not_close_the_outer_block() {
    assert_eq!(
        check("<Card>\n<Card>foo</Card>\nbar\n</Card>\nA\n"),
        "<Card>\n<Card>\n<p>foo</p>\n</Card>\n<p>bar</p>\n</Card><p>A</p>"
    );
    assert_eq!(
        check("<Card>\n<Card>foo\n</Card>\nbar</Card>\nA\n"),
        "<Card>\n<Card>\n<p>foo</p>\n</Card>\n<p>bar</p>\n</Card><p>A</p>"
    );
    assert_eq!(
        check("<Card><Card>\nfoo</Card>\nbar</Card>\nA\n"),
        "<Card>\n<Card>\n<p>foo</p>\n</Card>\n<p>bar</p>\n</Card><p>A</p>"
    );
    // A pair inside a sentence is balanced; the last tag closes the block.
    let html = check("<Card>\nsee <Card>foo</Card>\nbar</Card>\nA\n");
    assert!(html.ends_with("bar</p>\n</Card><p>A</p>"), "{html}");
}

#[test]
fn a_name_that_is_also_inline_keeps_its_inline_reading() {
    let both = || {
        parser().with_inline_component_tags(vec!["Card".into()])
    };
    assert_eq!(
        check_with("<Card>AAPL</Card>\n\n# Next\n", both),
        "<p><Card>AAPL</Card></p><h1>Next</h1>"
    );
    assert_eq!(
        check_with("<Card>\nAAPL</Card>\n\n# Next\n", both),
        "<Card>\n<p>AAPL</p>\n</Card><h1>Next</h1>"
    );
}

#[test]
fn inside_containers() {
    assert_eq!(
        check("- <think>r.</think>\n- b\n"),
        "<ul>\n<li>\n<think>\n<p>r.</p>\n</think>\n</li>\n<li>b</li>\n</ul>"
    );
    assert_eq!(
        check("> <think>\n> r.</think>\n>\n> A\n"),
        "<blockquote>\n<think>\n<p>r.</p>\n</think>\n<p>A</p>\n</blockquote>"
    );
}

#[test]
fn text_right_after_a_close_tag_is_kept() {
    let block = "<think>\n<p>r</p>\n</think>";
    for (md, rest) in [
        ("<think>\nr\n</think>Answer\n", "<p>Answer</p>"),
        ("<think>r\n</think> Answer **x**\nmore\n\n# H\n", "<p>Answer <strong>x</strong>\nmore</p><h1>H</h1>"),
        ("<think>\nr\n</think># Not a heading\n", "<p># Not a heading</p>"),
        ("<think>\nr\n</think><Card>\nc\n", "<p>&lt;Card&gt;\nc</p>"),
    ] {
        assert_eq!(check(md), format!("{block}{rest}"), "{md:?}");
    }
    // Settled only: a half-typed `</th` is a raw HTML line for a moment, which a component inside a quote shows without its trailing newline.
    for chunk in [1, 3, usize::MAX] {
        let md = "> <think>\n> r\n> </think>Answer\n";
        let mut p = parser();
        for part in md.as_bytes().chunks(chunk) {
            p.append(std::str::from_utf8(part).unwrap());
        }
        p.finalize();
        assert_eq!(
            collect(&p),
            format!("<blockquote>\n{block}\n<p>Answer</p>\n</blockquote>"),
            "chunk {chunk}"
        );
    }
}

/// Every split and every prefix of random tag soup agrees with a one-shot parse.
#[test]
fn random_component_streaming_matches_oneshot() {
    const LINES: &[&str] = &[
        "<think>", "</think>", "<think>r", "r</think>", "<think>r</think>", "<think>r</think> t",
        "the </think> tag", "`</think>` q", "```", "~~~", "text **b**", "- item", "- x</think>", "> q",
        "# H", "", "", "<Card>", "</Card>", "<Card>c</Card>", "c</Card>", "<think/>", "    </think>", "| a | b |",
        "|---|---|",
        "</think>Answer", "</think># A", "</Card> - x",
    ];
    let mut seed = 0x9e37_79b9_7f4a_7c15u64;
    let mut next = |n: usize| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        (seed % n as u64) as usize
    };
    for _ in 0..3000 {
        let mut md = String::new();
        for _ in 0..2 + next(7) {
            md.push_str(LINES[next(LINES.len())]);
            md.push('\n');
        }
        let run = |cut: &[usize]| {
            let mut p = parser();
            let mut from = 0;
            for &at in cut {
                p.append(&md[from..at]);
                from = at;
            }
            p.append(&md[from..]);
            p.finalize();
            collect(&p)
        };
        let want = run(&[]);
        let every: Vec<usize> = (1..md.len()).collect();
        assert_eq!(run(&every), want, "per-char feed diverged for {md:?}");
        for at in 1..md.len() {
            assert_eq!(run(&[at]), want, "split at {at} diverged for {md:?}");
        }
    }
}
