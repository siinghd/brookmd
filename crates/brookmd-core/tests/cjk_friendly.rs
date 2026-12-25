//! `cjk_friendly`: emphasis and bare URLs in Chinese, Japanese and Korean text,
//! which has no spaces around them. Opt-in; everything else must stay as it was.

use brook_md_core::StreamParser;

fn parser(cjk: bool) -> StreamParser {
    StreamParser::new()
        .with_gfm_autolinks(true)
        .with_gfm_math(true)
        .with_gfm_footnotes(true)
        .with_gfm_alerts(true)
        .with_component_tags(vec!["Card".into()])
        .with_cjk_friendly(cjk)
}

fn collect(p: &StreamParser) -> String {
    p.all_blocks().map(|b| b.html.as_str()).collect()
}

fn open_view(md: &str) -> String {
    let mut p = parser(true);
    p.append(md);
    collect(&p)
}

/// Settled HTML of `md`, after asserting that every two-way split and a
/// per-character feed settle on the same bytes, and that each mid-stream view
/// equals a one-shot parse of the same prefix.
fn check(md: &str) -> String {
    let settle = |parts: &[&str]| {
        let mut p = parser(true);
        for part in parts {
            p.append(part);
        }
        p.finalize();
        collect(&p)
    };
    let want = settle(&[md]);
    let mut live = parser(true);
    for (at, ch) in md.char_indices() {
        assert_eq!(settle(&[&md[..at], &md[at..]]), want, "split at {at} diverged for {md:?}");
        let next = at + ch.len_utf8();
        live.append(&md[at..next]);
        assert_eq!(collect(&live), open_view(&md[..next]), "open view at {:?}", &md[..next]);
    }
    live.finalize();
    assert_eq!(collect(&live), want, "per-char feed diverged for {md:?}");
    want
}

fn off(md: &str) -> String {
    let mut p = parser(false);
    p.append(md);
    p.finalize();
    collect(&p)
}

fn link(url: &str) -> String {
    let href = if url.starts_with("www.") { format!("http://{url}") } else { url.to_string() };
    format!("<a href=\"{href}\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">{url}</a>")
}

#[test]
fn emphasis_next_to_cjk_text() {
    for (md, want) in [
        ("**注意：**请先备份。", "<p><strong>注意：</strong>请先备份。</p>"),
        ("1. **步骤一：**安装", "<ol>\n<li><strong>步骤一：</strong>安装</li>\n</ol>"),
        ("**「開く」**をクリック", "<p><strong>「開く」</strong>をクリック</p>"),
        ("これは**太字(強調)**です。", "<p>これは<strong>太字(強調)</strong>です。</p>"),
        ("**한국어(Korean)**는", "<p><strong>한국어(Korean)</strong>는</p>"),
        ("这是**“重点”**的内容", "<p>这是<strong>“重点”</strong>的内容</p>"),
        ("~~删除。~~这", "<p><del>删除。</del>这</p>"),
        ("请*注意！*然后", "<p>请<em>注意！</em>然后</p>"),
        ("用**`npm i`**安装", "<p>用<strong><code>npm i</code></strong>安装</p>"),
        ("*__強調。__*次", "<p><em><strong>強調。</strong></em>次</p>"),
        // Supplementary ideographs, and variation selectors after an ideograph,
        // after CJK punctuation, and making a quote fullwidth.
        ("**(a)**𠮷", "<p><strong>(a)</strong>𠮷</p>"),
        ("葛\u{E0100}**(a)**b", "<p>葛\u{E0100}**(a)**b</p>"),
        ("葛\u{E0100}**(a)**", "<p>葛\u{E0100}<strong>(a)</strong></p>"),
        ("**。\u{FE00}**a", "<p><strong>。\u{FE00}</strong>a</p>"),
        ("**x”\u{FE01}**a", "<p><strong>x”\u{FE01}</strong>a</p>"),
        ("**x”**a", "<p>**x”**a</p>"),
        // An intraword `_` stays literal.
        ("变量_名_字", "<p>变量_名_字</p>"),
        // `_` keeps its rule that it is literal inside a word.
        ("_注意：_请", "<p>_注意：_请</p>"),
        ("__注意：__请", "<p>__注意：__请</p>"),
        // Spaces inside the markers still mean "not emphasis".
        ("请** 注意 **看", "<p>请** 注意 **看</p>"),
        ("请**\u{3000}注意\u{3000}**看", "<p>请**\u{3000}注意\u{3000}**看</p>"),
    ] {
        assert_eq!(check(md), want, "{md:?}");
    }
}

#[test]
fn off_by_default() {
    assert_eq!(off("**注意：**请"), "<p>**注意：**请</p>");
    let mut p = StreamParser::new();
    p.append("**注意：**请");
    p.finalize();
    assert_eq!(collect(&p), "<p>**注意：**请</p>");
}

#[test]
fn bare_urls_next_to_cjk_text() {
    let com = link("https://example.com");
    for (md, want) in [
        ("https://example.com/a。谢谢", format!("{}。谢谢", link("https://example.com/a"))),
        ("访问https://example.com。这", format!("访问{com}。这")),
        ("（https://example.com）", format!("（{com}）")),
        ("**https://example.com**，请", format!("<strong>{com}</strong>，请")),
        ("见「www.example.com」和", format!("见「{}」和", link("www.example.com"))),
        ("“https://example.com”", format!("“{com}”")),
        ("다음https://example.com/a?b=1&c=2、", {
            "다음<a href=\"https://example.com/a?b=1&amp;c=2\" target=\"_blank\" \
             rel=\"noopener noreferrer nofollow\">https://example.com/a?b=1&amp;c=2</a>、"
                .to_string()
        }),
        // A path may contain CJK letters, and ASCII trimming still applies.
        ("看https://example.com/路径/甲.。好", format!("看{}.。好", {
            "<a href=\"https://example.com/路径/甲\" target=\"_blank\" \
             rel=\"noopener noreferrer nofollow\">https://example.com/路径/甲</a>"
        })),
        // A variation selector belongs to the character before it.
        ("葛\u{E0100}https://example.com。", format!("葛\u{E0100}{com}。")),
        ("。\u{FE00}https://example.com", format!("。\u{FE00}{com}")),
        ("“\u{FE01}https://example.com”", format!("“\u{FE01}{com}”")),
        ("é\u{FE00}https://example.com", "é\u{FE00}https://example.com".into()),
        // Not a URL: no dot, or a word that only starts like one.
        ("访问https://localhost。", "访问https://localhost。".into()),
        ("访问http和www，好", "访问http和www，好".into()),
        // Email addresses still need a space or `(` in front.
        ("邮箱a@example.com", "邮箱a@example.com".into()),
    ] {
        assert_eq!(check(md), format!("<p>{want}</p>"), "{md:?}");
    }
    // Two in one run, in a list item, a table cell and a component.
    let md = "- 甲https://a.com，乙https://b.com。\n\n| 甲https://a.com。 |\n|---|\n| 乙https://b.com、 |\n\n\
              <Card>\n甲https://a.com，乙https://b.com。\n</Card>\n";
    let html = check(md);
    assert_eq!(html.matches(&link("https://a.com")).count(), 3, "{html}");
    assert_eq!(html.matches(&link("https://b.com")).count(), 3, "{html}");
}

#[test]
fn a_url_never_becomes_a_link_inside_a_link_or_an_attribute() {
    let html = check("[访问https://a.com](https://b.com)");
    assert_eq!(html.matches("<a ").count(), 1, "{html}");
    let html = check("访问https://a.com/\"onmouseover=alert(1)。");
    assert!(html.contains("href=\"https://a.com/&quot;onmouseover=alert(1)\""), "{html}");
    assert!(!check("看javascript://a.com。").contains("<a "));
}

#[test]
fn works_in_every_kind_of_block() {
    for md in [
        "# **注意：**请", "**注意：**请\n===", "> **注意：**请", "> [!NOTE]\n> **注意：**请",
        "- a\n\n  **注意：**请", "| **注意：**请 |\n|---|\n| **注意：**请 |", "<Card>\n**注意：**请\n</Card>",
        "[**注意：**请](https://a.com)", "x[^1]\n\n[^1]: **注意：**请",
    ] {
        assert!(check(md).contains("<strong>注意：</strong>请"), "{md:?}: {}", check(md));
    }
    assert!(check("![**注意：**请](https://a.com/x.png)").contains("alt=\"注意：请\""));
}

/// Once shown bold, text stays bold while more of it arrives.
#[test]
fn bold_does_not_revert_while_streaming() {
    for md in ["**该文章。**这是", "这是**“重点”**的内容", "**한국어(Korean)**는 말", "~~删除。~~这个"] {
        let marker = if md.contains("~~") { "<del>" } else { "<strong>" };
        for step in [1, 2, 3] {
            let mut p = parser(true);
            let mut seen = false;
            for part in md.chars().collect::<Vec<_>>().chunks(step) {
                p.append(&part.iter().collect::<String>());
                let html = collect(&p);
                assert!(!seen || html.contains(marker), "{md:?} went back to literal: {html}");
                seen |= html.contains(marker);
            }
            assert!(seen, "{md:?}");
        }
    }
}

#[test]
fn conformance_suites_are_unaffected() {
    for spec in [include_str!("cmark-spec.json"), include_str!("gfm-spec.json")] {
        let cases: Vec<serde_json::Value> = serde_json::from_str(spec).unwrap();
        assert!(cases.len() > 20);
        for case in cases {
            let md = case["markdown"].as_str().unwrap();
            let render = |cjk| {
                let mut p = StreamParser::new()
                    .with_unsafe_html(true)
                    .with_gfm_autolinks(true)
                    .with_cjk_friendly(cjk);
                p.append(md);
                p.finalize();
                collect(&p)
            };
            assert_eq!(render(true), render(false), "example {}", case["example"]);
        }
    }
}

struct Rng(u64);
impl Rng {
    fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % n as u64) as usize
    }
    fn doc(&mut self, tokens: &[&str], max: usize) -> String {
        (0..1 + self.below(max)).map(|_| tokens[self.below(tokens.len())]).collect()
    }
}

const ASCII: &[&str] = &[
    "*", "**", "***", "_", "__", "~~", "~", "(", ")", "\"", "'", ".", "!", ",", ":", ";", "&", "&amp;", " ", "  ",
    "\n", "\n\n", "a", "word", "x_n", "http://a.b/c", "https://", "www.a.co", "www.", "ftp://a.b", "a@b.co", "`",
    "$x$", "$5", "[", "](u)", "![a](b)", "- ", "> ", "# ", "|", "<b>", "/", "?", "\\*", "é", "ц", "—", "😀", "…",
];

const CJK: &[&str] = &[
    "*", "**", "**", "_", "__", "~~", "(", ")", "“", "”", "”\u{FE01}", "葛\u{E0100}", "。\u{FE00}", "\u{FE00}",
    "。", "，", "：", "！", "（", "）", "「", "」", "\u{3000}", "中", "文字", "カナ", "한글", "𠮷", "😀", "é", " ", "\n",
    "\n\n", "a", "h", "w", "http", "https://a.co", "https://a.co/b", "www.a.co", "https://", "://", ".", "/", "a@b.co",
    "`", "$x$", "$", "[", "](u)", "[^1]", "&", "&amp;", ";", "- ", "> ", "|", "<b>", "?", "!",
];

/// No CJK character and no curly quote: not one byte differs.
#[test]
fn other_text_is_identical() {
    let mut rng = Rng(0x9e37_79b9_7f4a_7c15);
    for _ in 0..20_000 {
        let md = rng.doc(ASCII, 24);
        let mut p = parser(true);
        p.append(&md);
        p.finalize();
        assert_eq!(collect(&p), off(&md), "{md:?}");
    }
}

#[test]
fn random_cjk_streaming_matches_oneshot() {
    let mut rng = Rng(0x2545_f491_4f6c_dd1d);
    for i in 0..4_000 {
        let md = rng.doc(CJK, 16);
        // Only the settled bytes for tables, whose cells do not guess at unclosed
        // constructs mid-stream, and for raw HTML in a quote, whose open view
        // differs with the flag off as well (`> <b>`).
        if md.contains(['|', '<']) {
            let mut whole = parser(true);
            whole.append(&md);
            whole.finalize();
            let mut live = parser(true);
            md.chars().for_each(|c| {
                live.append(&c.to_string());
            });
            live.finalize();
            assert_eq!(collect(&live), collect(&whole), "doc {i}: {md:?}");
        } else {
            check(&md);
        }
    }
}

/// Long enough for the streaming caches to freeze text many times over, including
/// at the cuts that only exist in text without spaces.
#[test]
fn long_paragraphs_stream_to_the_same_bytes() {
    let mut rng = Rng(0xdead_beef_cafe_f00d);
    let words: Vec<&str> = CJK.iter().copied().filter(|t| !t.contains(['\n', '|'])).collect();
    for i in 0..60 {
        let plain = rng.below(3) == 0;
        let lead = ["", "- ", "> ", "# ", "| a |\n|---|\n| ", "<Card>\n"][i % 6];
        let mut md = String::from(lead);
        while md.len() < 9_000 {
            if plain {
                md.push_str(["中", "文字。", "カナ", "”\u{FE01}", "\u{FE00}", "h", "，"][rng.below(7)]);
            } else {
                md.push_str(&"长文".repeat(rng.below(5)));
                md.push_str(words[rng.below(words.len())]);
            }
        }
        md.push_str("**终。**尾");
        let mut whole = parser(true);
        whole.append(&md);
        whole.finalize();
        let mut live = parser(true);
        let mut fed = 0;
        for (n, part) in md.chars().collect::<Vec<_>>().chunks(1 + rng.below(40)).enumerate() {
            let part: String = part.iter().collect();
            live.append(&part);
            fed += part.len();
            if n % 50 == 0 && !lead.contains('|') {
                assert_eq!(collect(&live), open_view(&md[..fed]), "doc {i}, open view at {fed}");
            }
        }
        live.finalize();
        assert_eq!(collect(&live), collect(&whole), "doc {i}");
    }
}

/// A paragraph may also settle before clause punctuation with ASCII in front of it.
/// Whatever comes right before or after such a cut, the bytes stay the same.
#[test]
fn text_cut_at_clause_punctuation_streams_to_the_same_bytes() {
    const BEFORE: &[&str] = &[
        "https://a.co/b", "www.a.co", "https://a.co/b?", "https://a.co.", "https://a.co/&amp;", "https://a", "a@b.co",
        "a", "5", "$", "$5", "$x$", "$$x$$", "(", ")", "?", "&amp;", "&amp", "&#32;", "&", ";", "\\", "!", "`c`", "[t](u)",
        "![a](u)", "[^1]", "]", "**b**", "*c*", "~~d~~", "_e_", "*", "**", "~~", " ", "  ", "\t", "<https://a.co>", "",
    ];
    const PUNCT: &[&str] = &["、", "“", "”", "（", "）", "。", "，", "”\u{FE01}", "、\u{FE00}", "中", "“ ", "。  \n", "、\n "];
    let mut rng = Rng(0x0bad_5eed_1234_5678);
    for i in 0..600 {
        // (A quote that starts with `&#32;` has a different open view with or
        // without the flag, hence the `始`.)
        let lead = ["", "- ", "> 始", "# ", "<Card>\n"][i % 5];
        // Few different pieces in each document: an opener that never pairs keeps the
        // rest from settling, and most documents should settle.
        let before: Vec<&str> = (0..1 + rng.below(4)).map(|_| BEFORE[rng.below(BEFORE.len())]).collect();
        let mut md = String::from(lead);
        while md.len() < 400 {
            md.push_str(before[rng.below(before.len())]);
            let punct = PUNCT[rng.below(PUNCT.len())];
            md.push_str(if lead == "# " { punct.trim_end_matches([' ', '\n']) } else { punct });
        }
        let mut whole = parser(true);
        whole.append(&md);
        whole.finalize();
        let mut live = parser(true);
        for (at, ch) in md.char_indices() {
            let next = at + ch.len_utf8();
            live.append(&md[at..next]);
            // Open math at the end of a line may show differently, with or without the
            // flag. The settled bytes are still compared.
            if !md.contains('$') {
                assert_eq!(collect(&live), open_view(&md[..next]), "doc {i}, open view at {:?}", &md[..next]);
            }
        }
        live.finalize();
        assert_eq!(collect(&live), collect(&whole), "doc {i}: {md:?}");
    }
}
