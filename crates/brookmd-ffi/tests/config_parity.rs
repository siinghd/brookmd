//! Every [`BrookConfig`] field reaches the parser: each case must give the bytes of
//! a core `StreamParser` configured directly, and must differ from the default
//! output, so a field that is accepted but never applied fails here.

use brook_md_core::wire::{blocks_to_json, patch_to_json, WirePatch};
use brook_md_core::{Block, StreamParser};
use brook_md_ffi::{BrookConfig, BrookSession};

/// The documented record defaults. Written out in full (no `..`), so a new field
/// does not compile until it is added here, next to the cases below.
fn defaults() -> BrookConfig {
    BrookConfig {
        gfm_autolinks: true,
        gfm_alerts: true,
        gfm_tagfilter: false,
        gfm_footnotes: false,
        gfm_math: false,
        dir_auto: false,
        a11y: false,
        unsafe_html: false,
        component_tags: None,
        inline_component_tags: None,
        html_allowlist: None,
        drop_html_tags: None,
        block_data: false,
        wire_delta: false,
        soft_breaks: false,
        allow_schemes: None,
        lenient_lists: false,
        block_html: false,
        cjk_friendly: false,
        footnote_id_prefix: None,
        html_attributes: true,
        retain_committed_html: true,
    }
}

/// `StreamParser` with the same defaults.
fn core() -> StreamParser {
    StreamParser::new().with_gfm_autolinks(true).with_gfm_alerts(true)
}

/// The patches of a two-chunk stream, then the whole document.
fn run_core(mut p: StreamParser, chunks: [&str; 2]) -> Vec<String> {
    let mut out: Vec<String> =
        chunks.iter().map(|c| patch_to_json(&WirePatch::from(p.append(c)))).collect();
    out.push(patch_to_json(&WirePatch::from(p.finalize())));
    let blocks: Vec<&Block> = p.all_blocks().collect();
    out.push(blocks_to_json(&blocks));
    out
}

fn run_ffi(session: &BrookSession, chunks: [&str; 2]) -> Vec<String> {
    let mut out: Vec<String> = chunks.iter().map(|c| session.append(c.to_string())).collect();
    out.push(session.finalize());
    out.push(session.all_blocks());
    out
}

fn list(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| s.to_string()).collect()
}

/// Assert that `config` gives the output of `expected`, before and after a reset.
fn assert_reaches(name: &str, chunks: [&str; 2], config: BrookConfig, expected: StreamParser) {
    let want = run_core(expected, chunks);
    let session = BrookSession::new_with_config(config);
    assert_eq!(run_ffi(&session, chunks), want, "{name}: differs from the core parser");
    session.reset();
    assert_eq!(run_ffi(&session, chunks), want, "{name}: lost by reset()");

    let default = run_ffi(&BrookSession::new_with_config(defaults()), chunks);
    assert_ne!(default, want, "{name}: the input does not show the option, so this proves nothing");
}

#[test]
fn defaults_match_the_core_parser() {
    let chunks = ["**注意：**请 https://a.co\n\n", "x[^1] <sup class=\"c\">y</sup>\n\n[^1]: n\n"];
    let got = run_ffi(&BrookSession::new_with_config(defaults()), chunks);
    assert_eq!(got, run_core(core(), chunks));
}

#[test]
fn flags_reach_the_parser() {
    let d = defaults;
    assert_reaches(
        "gfm_autolinks",
        ["see https://a.co ", "now\n"],
        BrookConfig { gfm_autolinks: false, ..d() },
        core().with_gfm_autolinks(false),
    );
    assert_reaches(
        "gfm_alerts",
        ["> [!NOTE]\n", "> hi\n"],
        BrookConfig { gfm_alerts: false, ..d() },
        core().with_gfm_alerts(false),
    );
    assert_reaches(
        "gfm_tagfilter",
        ["<title>\n", "x\n"],
        BrookConfig { unsafe_html: true, gfm_tagfilter: true, ..d() },
        core().with_unsafe_html(true).with_gfm_tagfilter(true),
    );
    assert_reaches(
        "gfm_footnotes",
        ["x[^1]\n\n", "[^1]: n\n"],
        BrookConfig { gfm_footnotes: true, ..d() },
        core().with_gfm_footnotes(true),
    );
    assert_reaches(
        "gfm_math",
        ["a $x$ ", "b\n"],
        BrookConfig { gfm_math: true, ..d() },
        core().with_gfm_math(true),
    );
    assert_reaches(
        "dir_auto",
        ["a ", "b\n"],
        BrookConfig { dir_auto: true, ..d() },
        core().with_dir_auto(true),
    );
    assert_reaches(
        "a11y",
        ["- [x] a\n", "- [ ] b\n"],
        BrookConfig { a11y: true, ..d() },
        core().with_a11y(true),
    );
    assert_reaches(
        "unsafe_html",
        ["a <b>b</b> ", "c\n"],
        BrookConfig { unsafe_html: true, ..d() },
        core().with_unsafe_html(true),
    );
    assert_reaches(
        "block_data",
        ["# a\n\n", "b\n"],
        BrookConfig { block_data: true, ..d() },
        core().with_block_data(true),
    );
    assert_reaches(
        "wire_delta",
        ["A sentence long enough to be worth splicing, which short ones are not", " and more"],
        BrookConfig { wire_delta: true, ..d() },
        core().with_wire_delta(true),
    );
    assert_reaches(
        "soft_breaks",
        ["a\n", "b\n"],
        BrookConfig { soft_breaks: true, ..d() },
        core().with_soft_breaks(true),
    );
    let mut lenient = core();
    lenient.set_lenient_lists(true);
    assert_reaches(
        "lenient_lists",
        ["-       a\n", "\nb\n"],
        BrookConfig { lenient_lists: true, ..d() },
        lenient,
    );
    assert_reaches(
        "cjk_friendly",
        ["**注意：**请看 ", "https://a.co。好\n"],
        BrookConfig { cjk_friendly: true, ..d() },
        core().with_cjk_friendly(true),
    );
    // Shows in the last entry only: patches are the same either way.
    assert_reaches(
        "retain_committed_html",
        ["# a\n\n", "b\n"],
        BrookConfig { retain_committed_html: false, ..d() },
        core().with_retain_committed_html(false),
    );
}

#[test]
fn lists_reach_the_parser() {
    let d = defaults;
    assert_reaches(
        "component_tags",
        ["<Note>\n\n*a*\n\n", "</Note>\n"],
        BrookConfig { component_tags: Some(list(&["Note"])), ..d() },
        core().with_component_tags(list(&["Note"])),
    );
    assert_reaches(
        "inline_component_tags",
        ["a <tik>b</tik> ", "c\n"],
        BrookConfig { inline_component_tags: Some(list(&["tik"])), ..d() },
        core().with_inline_component_tags(list(&["tik"])),
    );
    // An empty allowlist still engages the sanitizer.
    assert_reaches(
        "html_allowlist",
        ["a <sup>b</sup> ", "c\n"],
        BrookConfig { html_allowlist: Some(vec![]), ..d() },
        core().with_html_sanitize(true, vec![], vec![]),
    );
    assert_reaches(
        "drop_html_tags",
        ["a <sup>b</sup> ", "c\n"],
        BrookConfig { drop_html_tags: Some(list(&["sup"])), ..d() },
        core().with_html_sanitize(true, vec![], list(&["sup"])),
    );
    let mut files = core();
    files.set_allow_schemes(list(&["file"]));
    assert_reaches(
        "allow_schemes",
        ["[a](file:///b) ", "c\n"],
        BrookConfig { allow_schemes: Some(list(&["file"])), ..d() },
        files,
    );
    let mut block_html = core().with_html_sanitize(true, vec![], vec![]);
    block_html.set_block_html(true);
    assert_reaches(
        "block_html",
        ["<details>\n<summary>a</summary>\n", "b\n</details>\n"],
        BrookConfig { html_allowlist: Some(vec![]), block_html: true, ..d() },
        block_html,
    );
}

#[test]
fn footnote_id_prefix_reaches_the_parser() {
    let chunks = ["x[^1] y[^1]\n\n", "[^1]: n\n"];
    let config = |prefix: Option<&str>| BrookConfig {
        gfm_footnotes: true,
        footnote_id_prefix: prefix.map(str::to_string),
        ..defaults()
    };
    let footnotes = || core().with_gfm_footnotes(true);
    assert_reaches(
        "footnote_id_prefix",
        chunks,
        config(Some("m1")),
        footnotes().with_footnote_id_prefix("m1"),
    );

    let html = run_ffi(&BrookSession::new_with_config(config(Some("m1"))), chunks).concat();
    assert!(html.contains("fn-m1-1") && html.contains("fnref-m1-1"), "no prefixed ids: {html}");
    // The prefix is untrusted: nothing that could close the attribute survives.
    let hostile = run_ffi(&BrookSession::new_with_config(config(Some("\"><img src=x>"))), chunks);
    assert!(!hostile.concat().contains("<img"), "prefix reached the HTML unfiltered");
    // No prefix and an empty one are the same, plain ids.
    let plain = run_core(footnotes(), chunks);
    for prefix in [None, Some("")] {
        assert_eq!(run_ffi(&BrookSession::new_with_config(config(prefix)), chunks), plain);
    }
}

#[test]
fn html_attributes_reaches_the_parser() {
    let chunks = ["a <sup class=\"fixed\">b</sup> ", "c\n"];
    let config = |on: bool| BrookConfig {
        html_allowlist: Some(list(&["sup"])),
        html_attributes: on,
        ..defaults()
    };
    let sanitize = || core().with_html_sanitize(true, list(&["sup"]), vec![]);
    let on = run_ffi(&BrookSession::new_with_config(config(true)), chunks);
    assert_eq!(on, run_core(sanitize(), chunks), "true is the parser's own default");
    assert!(on.concat().contains("fixed"));

    let off = run_ffi(&BrookSession::new_with_config(config(false)), chunks);
    assert_eq!(off, run_core(sanitize().with_html_attributes(false), chunks));
    assert!(!off.concat().contains("fixed"), "the attribute survived");
}
