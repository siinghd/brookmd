//! CommonMark §2.3: U+0000 in the input must be replaced with U+FFFD.
//!
//! Beyond spec conformance this is load-bearing for the footnote placeholder
//! tokens (`\u{0}F\u{1}…\u{0}`): the resolver can only tell a real token from
//! markdown source that merely contains those bytes if no source NUL ever
//! reaches rendered HTML. Fuzz #81 found `'\0F\x01 \0\0F\x01 \0` tripping the
//! "unresolved footnote placeholder token survived resolution" invariant, and
//! release builds leaked raw NUL/SOH into paragraphs, code, math, and raw HTML.
//!
//! Every syntax that copies source bytes to output is exercised with NULs at
//! every position, across option sets and chunkings, on EVERY patch.

use std::cell::RefCell;

use brook_md_core::StreamParser;

const FORGED: &str = "'\0F\x01 \0\0F\x01 \0";

thread_local! {
    static LEAKS: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
}

fn option_sets() -> Vec<(&'static str, fn() -> StreamParser)> {
    vec![
        ("default", || StreamParser::new()),
        ("fuzz", || {
            StreamParser::new()
                .with_gfm_autolinks(true)
                .with_gfm_alerts(true)
                .with_gfm_math(true)
                .with_gfm_footnotes(true)
        }),
        ("unsafe_html", || StreamParser::new().with_unsafe_html(true)),
        ("unsafe_html+tagfilter", || StreamParser::new().with_unsafe_html(true).with_gfm_tagfilter(true)),
        ("sanitize", || StreamParser::new().with_html_sanitize(true, Vec::new(), Vec::new())),
        ("sanitize+block_html", || {
            StreamParser::new().with_html_sanitize(true, Vec::new(), Vec::new()).with_block_html(true)
        }),
        ("components", || {
            StreamParser::new()
                .with_component_tags(vec!["Note".to_string()])
                .with_inline_component_tags(vec!["tik".to_string()])
        }),
        ("everything", || {
            StreamParser::new()
                .with_gfm_autolinks(true)
                .with_gfm_alerts(true)
                .with_gfm_math(true)
                .with_gfm_footnotes(true)
                .with_block_data(true)
                .with_wire_delta(true)
                .with_dir_auto(true)
                .with_soft_breaks(true)
                .with_lenient_lists(true)
                .with_retain_committed_html(true)
        }),
    ]
}

/// One document per syntax that has its own output path. A NUL is spliced in at
/// every char boundary of each.
const DOCS: &[&str] = &[
    "para *em* **st** ~~del~~ x",
    "# heading\n",
    "`code span`",
    "```rust\nfenced\n```\n",
    "    indented\n",
    "$inline$ and $$display$$",
    "$$\nmath block\n$$\n",
    "<div>\nraw block\n</div>\n",
    "a <span title=\"t\">raw inline</span> b",
    "<!-- comment -->\n",
    "[link](http://x.y \"title\") ![img](i.png)",
    "<http://auto.link> www.example.com",
    "| a | b |\n|---|---|\n| c | d |\n",
    "> quote\n> more\n",
    "- item\n- item two\n",
    "> [!NOTE]\n> alert\n",
    "text[^n]\n\n[^n]: note body\n",
    "<Note kind=\"k\">\ncomponent **body**\n</Note>\n",
    "inline <tik a=\"b\">comp</tik> tail",
];

fn check(html: &str, ctx: &dyn Fn() -> String) {
    if html.contains('\0') {
        LEAKS.with(|l| l.borrow_mut().push(format!("{}\n    html: {html:?}", ctx())));
    }
}

fn run(make: fn() -> StreamParser, md: &str, chunk: usize, ctx: &dyn Fn() -> String) -> String {
    let chars: Vec<char> = md.chars().collect();
    let mut p = make();
    for c in chars.chunks(chunk.max(1)) {
        let patch = p.append(&c.iter().collect::<String>());
        for b in patch.newly_committed.iter().chain(patch.active.iter()) {
            check(&b.html, ctx);
        }
    }
    let patch = p.finalize();
    for b in patch.newly_committed.iter().chain(patch.active.iter()) {
        check(&b.html, ctx);
    }
    let out: String = p.all_blocks().map(|b| b.html.clone()).collect();
    check(&out, ctx);
    out
}

/// Fail with every distinct leak (first sample per option set + doc), so one
/// run shows all remaining output paths instead of the first one.
fn assert_no_leaks() {
    let leaks = LEAKS.with(|l| std::mem::take(&mut *l.borrow_mut()));
    if leaks.is_empty() {
        return;
    }
    let mut seen = std::collections::BTreeSet::new();
    let mut samples = Vec::new();
    for leak in &leaks {
        let key: String = leak.split(" md=").next().unwrap_or(leak).replace(|c: char| c.is_ascii_digit(), "");
        let doc_key = leak.split(" md=").nth(1).map(|m| m.replace('\0', "").chars().take(12).collect::<String>());
        if seen.insert((key, doc_key)) {
            samples.push(leak.as_str());
        }
    }
    panic!("{} NUL leak(s); distinct samples:\n  {}", leaks.len(), samples.join("\n  "));
}

#[test]
fn nul_never_reaches_rendered_html() {
    for (name, make) in option_sets() {
        for doc in DOCS {
            let bounds: Vec<usize> = doc.char_indices().map(|(i, _)| i).chain([doc.len()]).collect();
            for &at in &bounds {
                for needle in ["\0", "\0F\x01 \0"] {
                    let md = format!("{}{}{}", &doc[..at], needle, &doc[at..]);
                    for chunk in [usize::MAX, 1, 3] {
                        let _ = run(make, &md, chunk, &|| format!("opts={name} chunk={chunk} md={md:?}"));
                    }
                }
            }
        }
    }
    assert_no_leaks();
}

#[test]
fn nul_is_replaced_with_the_replacement_character() {
    let render = |md: &str, p: StreamParser| {
        let mut p = p;
        p.append(md);
        p.finalize();
        p.all_blocks().map(|b| b.html.clone()).collect::<String>()
    };
    assert_eq!(render("a\0b", StreamParser::new()), "<p>a\u{FFFD}b</p>");
    assert_eq!(render("`a\0b`", StreamParser::new()), "<p><code>a\u{FFFD}b</code></p>");
    assert_eq!(render("```\na\0b\n```\n", StreamParser::new()), "<pre><code>a\u{FFFD}b\n</code></pre>");
    assert_eq!(
        render("<div>\na\0b\n</div>\n", StreamParser::new().with_unsafe_html(true)),
        "<div>\na\u{FFFD}b\n</div>\n"
    );
    assert_eq!(
        render("x <b>a\0b</b>", StreamParser::new().with_unsafe_html(true)),
        "<p>x <b>a\u{FFFD}b</b></p>"
    );
}

#[test]
fn fuzz_81_forged_footnote_token_is_inert() {
    // Debug builds assert the footnote-token invariant; this must not panic in
    // any chunking, and the forged bytes must render as plain replacement text.
    for chunk in [usize::MAX, 1, 3, 7, 64] {
        let out = run(
            || {
                StreamParser::new()
                    .with_gfm_autolinks(true)
                    .with_gfm_alerts(true)
                    .with_gfm_math(true)
            },
            FORGED,
            chunk,
            &|| format!("fuzz #81 chunk={chunk}"),
        );
        assert!(out.contains("\u{FFFD}F"), "forged token must render as text: {out:?}");
    }
    assert_no_leaks();
}
