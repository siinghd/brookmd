//! Math support: inline `$…$` / `\(…\)` and display `$$…$$` / `\[…\]`.
//! Covers the LaTeX `\(…\)` / `\[…\]` delimiters, the pandoc currency-safety
//! rule, HTML-escaping of the LaTeX body, streaming convergence, and
//! composition with lists / quotes / links / code spans.

use brook_md_core::StreamParser;

/// One-shot render with math on.
fn render(md: &str) -> String {
    let mut p = StreamParser::new().with_gfm_math(true);
    p.append(md);
    p.finalize();
    collect(&p)
}

/// Render fed one character at a time (the streaming path), math on.
fn render_streamed(md: &str) -> String {
    let mut p = StreamParser::new().with_gfm_math(true);
    let mut buf = [0u8; 4];
    for ch in md.chars() {
        p.append(ch.encode_utf8(&mut buf));
    }
    p.finalize();
    collect(&p)
}

/// One-shot render with math OFF (the default) — `$` must stay literal.
fn render_no_math(md: &str) -> String {
    let mut p = StreamParser::new();
    p.append(md);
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

// --------------------------------------------------------------------------
// Inline math
// --------------------------------------------------------------------------

#[test]
fn inline_dollar_math() {
    assert_eq!(render("$x$\n"), "<p><span class=\"math math-inline\">x</span></p>");
    assert!(render("the value $a^2 + b^2$ here\n").contains(
        "<span class=\"math math-inline\">a^2 + b^2</span>"
    ));
}

#[test]
fn inline_latex_paren_delim() {
    // #522: `\(…\)` is inline math, not literal escaped parens.
    assert_eq!(render("\\(x\\)\n"), "<p><span class=\"math math-inline\">x</span></p>");
    assert!(render("so \\(E = mc^2\\) holds\n").contains(
        "<span class=\"math math-inline\">E = mc^2</span>"
    ));
}

#[test]
fn inline_display_dollar_stays_inline() {
    // `$$x$$` with trailing prose is NOT a standalone block — render inline
    // (display) within the paragraph.
    let out = render("$$x$$ and more text\n");
    assert!(out.contains("<span class=\"math math-display\">x</span>"), "{out}");
    assert!(out.contains("and more text"), "{out}");
    assert!(out.starts_with("<p>") && out.ends_with("</p>"), "{out}");
}

#[test]
fn math_mid_paragraph_is_pure_inline() {
    // Math that is NOT at a line start never reaches the block scanner — it
    // goes straight through the inline parser. Both `$$…$$` (display) and
    // `\(…\)` (inline) must render in place inside the surrounding paragraph.
    let dollars = render("the identity $$e^{i\\pi} = -1$$ is famous\n");
    assert!(dollars.contains("the identity <span class=\"math math-display\">e^{i\\pi} = -1</span> is famous"), "{dollars}");
    assert!(dollars.starts_with("<p>") && dollars.ends_with("</p>"), "{dollars}");

    let paren = render("recall \\(a + b\\) before\n");
    assert!(paren.contains("recall <span class=\"math math-inline\">a + b</span> before"), "{paren}");
}

#[test]
fn math_body_is_html_escaped_not_markdown() {
    // `<`, `&`, `"` escaped; `*emph*` and `_x_` inside math are NOT processed.
    let out = render("$a < b & *c*$\n");
    assert!(out.contains("a &lt; b &amp; *c*"), "{out}");
    assert!(!out.contains("<em>"), "math body must not be markdown-processed: {out}");
}

// --------------------------------------------------------------------------
// Currency / pandoc disambiguation — must stay literal
// --------------------------------------------------------------------------

#[test]
fn currency_is_not_math() {
    // Pandoc rule: closer needs a non-space to its left, so `$5 and $10` is text.
    let out = render("I have $5 and $10 left.\n");
    assert!(!out.contains("class=\"math"), "currency became math: {out}");
    assert_eq!(out, "<p>I have $5 and $10 left.</p>");
}

#[test]
fn lone_dollar_and_open_only_stay_literal() {
    assert_eq!(render("costs $5 today\n"), "<p>costs $5 today</p>");
    // Opener immediately followed by space is rejected (pandoc).
    assert_eq!(render("a $ x$ b\n"), "<p>a $ x$ b</p>");
    // Closer followed by a digit is rejected.
    assert_eq!(render("$x$5\n"), "<p>$x$5</p>");
}

#[test]
fn escaped_dollar_is_literal() {
    let out = render("price \\$5 and \\$9\n");
    assert!(!out.contains("class=\"math"), "{out}");
    assert!(out.contains("price $5 and $9"), "{out}");
}

// --------------------------------------------------------------------------
// Block (display) math
// --------------------------------------------------------------------------

#[test]
fn block_dollar_single_line() {
    assert_eq!(render("$$x$$\n"), "<div class=\"math math-display\">x</div>");
}

#[test]
fn block_dollar_multiline_blank_tolerant() {
    // A blank line inside the fence must NOT split it (like a code fence).
    let out = render("$$\n\\begin{aligned}\na &= b \\\\\n\nc &= d\n\\end{aligned}\n$$\n");
    assert!(out.starts_with("<div class=\"math math-display\">"), "{out}");
    assert!(out.contains("\\begin{aligned}"), "{out}");
    assert!(out.contains("c &amp;= d"), "{out}");
    assert_eq!(out.matches("<div class=\"math math-display\">").count(), 1, "one block: {out}");
}

#[test]
fn block_latex_bracket_delim() {
    // #522: `\[…\]` display block.
    assert_eq!(render("\\[x\\]\n"), "<div class=\"math math-display\">x</div>");
    let out = render("\\[\nE = mc^2\n\\]\n");
    assert!(out.contains("<div class=\"math math-display\">E = mc^2</div>"), "{out}");
}

#[test]
fn block_math_interrupts_paragraph() {
    // `text` then a `$$` line with no blank between → paragraph then math block.
    let out = render("Here:\n$$\nx = 1\n$$\n");
    assert!(out.contains("<p>Here:</p>"), "{out}");
    assert!(out.contains("<div class=\"math math-display\">x = 1</div>"), "{out}");
}

// --------------------------------------------------------------------------
// Composition with other constructs
// --------------------------------------------------------------------------

#[test]
fn code_span_wins_over_math() {
    let out = render("`$x$` literally\n");
    assert!(out.contains("<code>$x$</code>"), "{out}");
    assert!(!out.contains("class=\"math"), "{out}");
}

#[test]
fn math_in_list_item() {
    let out = render("- $x$\n- plain\n");
    assert!(out.starts_with("<ul>"), "{out}");
    assert!(out.contains("<li><span class=\"math math-inline\">x</span></li>"), "{out}");
}

#[test]
fn math_in_blockquote() {
    let out = render("> $x$\n");
    assert!(out.contains("<blockquote>"), "{out}");
    assert!(out.contains("<span class=\"math math-inline\">x</span>"), "{out}");
}

#[test]
fn math_in_link_text() {
    let out = render("[$x$](http://example.com)\n");
    assert!(out.contains("href=\"http://example.com\""), "{out}");
    assert!(out.contains("<span class=\"math math-inline\">x</span>"), "{out}");
}

// --------------------------------------------------------------------------
// Off by default
// --------------------------------------------------------------------------

#[test]
fn math_off_keeps_dollars_literal() {
    assert_eq!(render_no_math("$x$\n"), "<p>$x$</p>");
    assert_eq!(render_no_math("$$x$$\n"), "<p>$$x$$</p>");
    // `\(x\)` with math off is the plain backslash-escape behavior: `(x)`.
    assert_eq!(render_no_math("\\(x\\)\n"), "<p>(x)</p>");
}

// --------------------------------------------------------------------------
// Streaming convergence + graceful degradation
// --------------------------------------------------------------------------

#[test]
fn streaming_matches_one_shot() {
    for md in [
        "$x$\n",
        "the value $a + b$ is here\n",
        "\\(x + y\\)\n",
        "$$x$$\n",
        "$$\nE = mc^2\n$$\n",
        "\\[\na = b\n\\]\n",
        "Here:\n$$\nx = 1\n$$\n",
        "- $x$\n- $y$\n",
        "I have $5 and $10 left.\n",
        "text with $a$ and then\n\nmore text $b$ after\n",
    ] {
        assert_eq!(render_streamed(md), render(md), "stream≠oneshot for {md:?}");
    }
}

#[test]
fn partial_math_degrades_gracefully() {
    // An open `$$` block (no closer yet) renders speculatively, never panics.
    let mut p = StreamParser::new().with_gfm_math(true);
    p.append("$$\nE = mc^2\n");
    let mid = collect(&p);
    assert!(mid.contains("<div class=\"math math-display\">"), "open block should render: {mid}");
    assert!(mid.contains("E = mc^2"), "{mid}");
    p.append("$$\n");
    p.finalize();
    assert_eq!(collect(&p), "<div class=\"math math-display\">E = mc^2</div>");

    // Unclosed inline forms stay literal at FINALIZE; nothing crashes at any cut
    // point. (open_tail is forced false at finalize → speculation is dead.)
    for md in ["$x", "$$x", "\\(x", "\\[x", "a $ b $ c", "$$$", "$"] {
        let _ = render(md);
        let _ = render_streamed(md);
    }
    assert!(!render("$x\n").contains("class=\"math"), "unclosed inline must stay literal");

    // ...but while the SAME inline forms are still streaming (open tail, no
    // finalize), they render speculatively as the resolved `<span class="math
    // …">` instead of flashing the raw `$`/`\(` source. Mid-stream view = no
    // finalize.
    let open = |md: &str| {
        let mut p = StreamParser::new().with_gfm_math(true);
        p.append(md);
        collect(&p)
    };
    assert!(
        open("$x^2").contains("<span class=\"math math-inline\">x^2</span>"),
        "open `$x^2` should speculate an inline-math span: {}",
        open("$x^2")
    );
    assert!(
        open("text \\(a+b").contains("<span class=\"math math-inline\">a+b</span>"),
        "open `\\(a+b` should speculate an inline-math span: {}",
        open("text \\(a+b")
    );
    // Inline display `$$…$$` inside a paragraph (`x $$y`, not a LEADING `$$`
    // which would open a block-math `<div>`): the open tail speculates an inline
    // display span over the partial body...
    assert!(
        open("x $$y").contains("<span class=\"math math-display\">y</span>"),
        "open `x $$y` should speculate an inline display-math span: {}",
        open("x $$y")
    );
    // ...and finalizing that very prefix collapses to literal (speculation is
    // streaming-only), byte-identical to the one-shot literal oracle.
    assert_eq!(render_streamed("x $$y"), render("x $$y"), "finalize of `x $$y` must be literal-parity");
    assert!(!render("x $$y").contains("class=\"math"), "finalized `x $$y` must be literal");
}

// --------------------------------------------------------------------------
// Currency next to real math
// --------------------------------------------------------------------------

/// Every way of feeding `md` must settle on the one-shot bytes (all two-way
/// splits plus one character at a time), and every mid-stream view must equal a
/// one-shot parse of the same prefix. Returns the settled HTML.
fn check(md: &str) -> String {
    let want = render(md);
    assert_eq!(render_streamed(md), want, "per-char feed diverged for {md:?}");
    let mut live = StreamParser::new().with_gfm_math(true);
    for (at, ch) in md.char_indices() {
        let mut p = StreamParser::new().with_gfm_math(true);
        p.append(&md[..at]);
        p.append(&md[at..]);
        p.finalize();
        assert_eq!(collect(&p), want, "split at {at} diverged for {md:?}");

        let seen = &md[..at + ch.len_utf8()];
        live.append(&md[at..at + ch.len_utf8()]);
        let mut once = StreamParser::new().with_gfm_math(true);
        once.append(seen);
        assert_eq!(collect(&live), collect(&once), "open view diverged at {seen:?}");
    }
    want
}

fn inline(body: &str) -> String {
    format!("<span class=\"math math-inline\">{body}</span>")
}

#[test]
fn a_price_never_pairs_with_later_math() {
    let x3 = inline("x = 3");
    assert_eq!(
        check("A shirt costs $20 and $x = 3$ shirts\n"),
        format!("<p>A shirt costs $20 and {x3} shirts</p>")
    );
    assert_eq!(
        check("If each costs $5, then for $n$ units the cost is $5n$ dollars.\n"),
        format!(
            "<p>If each costs $5, then for {} units the cost is {} dollars.</p>",
            inline("n"),
            inline("5n")
        )
    );
    assert_eq!(
        check("from $5 to $10 per $x$ unit\n"),
        format!("<p>from $5 to $10 per {} unit</p>", inline("x"))
    );
    assert_eq!(
        check("**Total: $5** and *$x$*\n"),
        format!("<p><strong>Total: $5</strong> and <em>{}</em></p>", inline("x"))
    );
    assert_eq!(check("**$5** or **$6**\n"), "<p><strong>$5</strong> or <strong>$6</strong></p>");
}

#[test]
fn a_digit_led_span_may_run_into_a_letter() {
    // The price rule needs whitespace in the body, so these stay math.
    assert_eq!(
        check("the $3$D space and the $2$nd item\n"),
        format!("<p>the {}D space and the {}nd item</p>", inline("3"), inline("2"))
    );
}

#[test]
fn a_digit_led_formula_may_run_into_a_letter() {
    assert_eq!(
        check("A $3 \\times 3$x grid and $2n + 1$th item\n"),
        format!("<p>A {}x grid and {}th item</p>", inline("3 \\times 3"), inline("2n + 1"))
    );
    assert_eq!(
        check("$2 \\times 3$D and $2 x^2$s and $3 (n + 1)$th\n"),
        format!("<p>{}D and {}s and {}th</p>", inline("2 \\times 3"), inline("2 x^2"), inline("3 (n + 1)"))
    );
    // Prices before real math, with nothing in between that makes a formula.
    let x = inline("x");
    assert_eq!(check("$5 ($x$ units)\n"), format!("<p>$5 ({x} units)</p>"));
    assert_eq!(check("$5 and _$x$_\n"), format!("<p>$5 and <em>{x}</em></p>"));
    assert_eq!(check("**$5** / *$x$*\n"), format!("<p><strong>$5</strong> / <em>{x}</em></p>"));
}

/// Text behind a price streams through a provisional prefix that must give way as
/// soon as something settles the `$` otherwise.
#[test]
fn text_behind_a_price_streams_like_one_shot() {
    let long = "per **seat** and [a](b) *or* `so` for www.a.org and me@b.org";
    for lead in ["$5 ", "It is $5 ", "a *b* $5.99, ", "$HOME=", "Set ${HOME} ", "$foo ", "$5", "- $5 ", "# $5 "] {
        for tail in [
            "", " x = 3 so on", " and $x$ too", "$ too", " \\$ too", " $6 for more *of* it",
            "\nmore *of* it $y$", "\n\nNext", "\n---\nq", " [^1] and [^1]\n\n[^1]: note", " <b>x</b> a^b",
        ] {
            let md = format!("{lead}{long}{tail}");
            for footnotes in [false, true] {
                if tail.contains("[^1]") && !footnotes {
                    continue; // a link definition then, which reaches back when it arrives
                }
                let parser = || {
                    StreamParser::new()
                        .with_gfm_math(true)
                        .with_gfm_autolinks(true)
                        .with_gfm_footnotes(footnotes)
                };
                let mut live = parser();
                for at in 0..md.len() {
                    live.append(&md[at..at + 1]);
                    let mut once = parser();
                    once.append(&md[..=at]);
                    assert_eq!(collect(&live), collect(&once), "open view at {:?}", &md[..=at]);
                }
                live.finalize();
                let mut once = parser();
                once.append(&md);
                once.finalize();
                assert_eq!(collect(&live), collect(&once), "settled: {md:?}");
            }
        }
    }
}

#[test]
fn escaped_dollars_inside_math() {
    assert_eq!(check("$\\$5$ fee\n"), format!("<p>{} fee</p>", inline("\\$5")));
    // Only the `$` right after the backslash is escaped; the next one closes.
    assert_eq!(check("$5\\$$ fee\n"), format!("<p>{} fee</p>", inline("5\\$")));
    // An even number of backslashes escapes nothing.
    assert_eq!(check("$a\\\\$ b\n"), format!("<p>{} b</p>", inline("a\\\\")));
    assert_eq!(check("$5\\$ fee\n"), "<p>$5$ fee</p>");
}

#[test]
fn price_dense_paragraph_streams_like_one_shot() {
    // Long enough that the paragraph's settled prefix is frozen mid-stream.
    let mut md = String::new();
    for i in 0..12 {
        md.push_str(&format!("item {i} is $5 or $x or $1{i} and $k_{i}$, *so* `$y` [$z](u) "));
    }
    check(&md);
}

/// The open view after every character of `md`.
fn open_views(md: &str) -> Vec<String> {
    let mut p = StreamParser::new().with_gfm_math(true);
    let mut buf = [0u8; 4];
    md.chars()
        .map(|ch| {
            p.append(ch.encode_utf8(&mut buf));
            collect(&p)
        })
        .collect()
}

#[test]
fn prices_and_shell_variables_never_flash_as_math() {
    for md in [
        "It costs $5 per seat",
        "$5 per seat, billed yearly",
        "Set $HOME to foo",
        "Set $PATH=/usr/bin and $MY_VAR_2 first",
        "Set ${HOME}/bin",
        "- costs $5 per seat",
        "> costs $5 per seat",
        "| a |\n|---|\n| $5 per seat",
        "# From $5 per seat",
    ] {
        check(md);
        for view in open_views(md) {
            assert!(!view.contains("class=\"math"), "{md:?} flashed: {view}");
        }
    }
}

#[test]
fn tex_still_speculates_while_streaming() {
    for (md, literal) in [
        ("$x^2 + y^2$", "$x"),
        ("$\\alpha + 1$", "$\\"),
        ("so $x = 3$", "$x"),
        ("$E = mc^2 + a_b$", "$E "),
    ] {
        check(md);
        for view in open_views(md) {
            assert!(!view.contains(literal), "{md:?} showed raw source: {view}");
        }
    }
}

// --------------------------------------------------------------------------
// Display math that opens after prose
// --------------------------------------------------------------------------

fn display(body: &str) -> String {
    format!("<span class=\"math math-display\">{body}</span>")
}

#[test]
fn closing_dollars_end_inline_display_math() {
    let eq = display("\nE=mc^2\n");
    assert_eq!(
        check("The energy is $$\nE=mc^2\n$$\n\n## Next\n"),
        format!("<p>The energy is {eq}</p><h2>Next</h2>")
    );
    assert_eq!(
        check("The energy is $$E=mc^2\n$$ as shown\nby him.\n\n## Next\n"),
        format!("<p>The energy is {} as shown\nby him.</p><h2>Next</h2>", display("E=mc^2\n"))
    );
    // Inside a list item, with the closer indented or not, and inside a quote.
    let item = format!("<ul>\n<li>The energy is {eq}</li>\n<li>two</li>\n</ul>");
    assert_eq!(check("- The energy is $$\n  E=mc^2\n  $$\n- two\n"), item);
    // An under-indented line keeps the re-indent that every lazy line gets.
    let lazy = |html: &str| html.replace("\nE=mc^2\n", "\n    E=mc^2\n    ");
    assert_eq!(check("- The energy is $$\nE=mc^2\n$$\n- two\n"), lazy(&item));
    let quote = format!("<blockquote>\n<p>The energy is {eq}</p>\n</blockquote><h2>Next</h2>");
    assert_eq!(check("> The energy is $$\n> E=mc^2\n> $$\n\n## Next\n"), quote);
    assert_eq!(check("> The energy is $$\nE=mc^2\n$$\n\n## Next\n"), lazy(&quote));
}

#[test]
fn closing_brackets_end_inline_display_math() {
    assert_eq!(
        check("The energy is \\[\nE=mc^2\n\\]\n\n## Next\n"),
        format!("<p>The energy is {}</p><h2>Next</h2>", display("\nE=mc^2\n"))
    );
}

#[test]
fn dollars_that_open_nothing_leave_a_following_block_alone() {
    let block = "<div class=\"math math-display\">x</div>";
    // In a code span, escaped, or already closed.
    for (lead, html) in [
        ("Use `$$` as in", "Use <code>$$</code> as in"),
        ("Use \\$$ as in", "Use $$ as in"),
        ("Use $$y$$ as in", &*format!("Use {} as in", display("y"))),
    ] {
        assert_eq!(check(&format!("{lead}\n$$\nx\n$$\n")), format!("<p>{html}</p>{block}"));
    }
    // A `$$` in prose: a price range or a rating.
    for lead in ["Rated $$ on the map.", "Rated $$.", "Cheap ($$)", "Rated $$ (4.5/5)", "Runs $ to $$$ here.", "Rated $$"] {
        assert_eq!(
            check(&format!("{lead}\n$$\nx\n$$\nThen text.\n\n# H\n")),
            format!("<p>{lead}</p>{block}<p>Then text.</p><h1>H</h1>")
        );
        let html = check(&format!("- {lead}\n$$\nx\n$$\n\nAfter\n"));
        assert_eq!(html, format!("<ul>\n<li>{lead}</li>\n</ul>{block}<p>After</p>"));
        let html = check(&format!("> {lead}\n> $$\n> x\n> $$\n\nAfter\n"));
        assert_eq!(html, format!("<blockquote>\n<p>{lead}</p>\n{block}\n</blockquote><p>After</p>"));
    }
    // A fence or an earlier paragraph of the same item does not leave one open.
    let html = check("- a\n  ```\n  $$\n  ```\n$$\nx\n$$\n");
    assert!(html.ends_with(block), "{html}");
    let html = check("- a $$\n\n  b\n$$\nx\n$$\n");
    assert!(html.ends_with(block), "{html}");
}

// --------------------------------------------------------------------------
// Text after the closer of a multi-line display block
// --------------------------------------------------------------------------

fn display_block(body: &str) -> String {
    format!("<div class=\"math math-display\">{body}</div>")
}

#[test]
fn text_after_a_multi_line_closer_is_kept() {
    let m = inline("m");
    assert_eq!(
        check("$$\nE = mc^2\n$$ where $m$ is mass.\n\nNext\n"),
        format!("{}<p>where {m} is mass.</p><p>Next</p>", display_block("E = mc^2"))
    );
    assert_eq!(
        check("\\[\nE\n\\] where $m$ is\nmass.\n# H\n"),
        format!("{}<p>where {m} is\nmass.</p><h1>H</h1>", display_block("E"))
    );
    assert_eq!(check("$$\nE$$, so\n"), format!("{}<p>, so</p>", display_block("E")));
    // The first closer ends the block; a later `$$` belongs to what follows.
    assert_eq!(
        check("$$\na\n$$ and $$\nb\n$$ too\n"),
        format!("{}<p>and <span class=\"math math-display\">\nb\n</span> too</p>", display_block("a"))
    );
    // Only whitespace after the closer: as before.
    assert_eq!(check("$$\nE\n$$  \nword\n"), format!("{}<p>word</p>", display_block("E")));
}

#[test]
fn text_after_a_closer_is_always_a_paragraph() {
    for (tail, html) in [
        ("- 1", "- 1"),
        ("# x", "# x"),
        ("(1)", "(1)"),
        ("> q", "&gt; q"),
        ("1. one", "1. one"),
        ("    four", "four"),
        ("***", "***"),
        ("```", "```"),
        ("[a]: /b", "[a]: /b"),
        ("| a | b |\n|---|---|\n| c | d |", "| a | b |\n|---|---|\n| c | d |"),
        ("# a long enough line to freeze\nand *more* of it", "# a long enough line to freeze\nand <em>more</em> of it"),
        ("- a long line, then\n|---|", "- a long line, then\n|---|"),
    ] {
        let md = format!("$$\nE\n$$ {tail}\n");
        assert_eq!(check(&md), format!("{}<p>{html}</p>", display_block("E")), "{md:?}");
    }
    // Later lines of that paragraph follow the usual rules.
    assert_eq!(
        check("$$\nE\n$$ so\n- a\n"),
        format!("{}<p>so</p><ul>\n<li>a</li>\n</ul>", display_block("E"))
    );
}

#[test]
fn text_after_a_closer_inside_containers() {
    let e = display_block("E");
    assert_eq!(
        check("> $$\n> E\n> $$ where\n> it is\n\nA\n"),
        format!("<blockquote>\n{e}\n<p>where\nit is</p>\n</blockquote><p>A</p>")
    );
    let html = check("- $$\n  E\n  $$ where\n- b\n");
    assert!(html.contains(&e) && html.contains("where") && html.contains("<li>b</li>"), "{html}");
}

/// A definition in the text after a closer is text, both when it is rendered and
/// when definitions are collected.
#[test]
fn text_after_a_closer_defines_no_links() {
    assert_eq!(
        check("$$\nE\n$$ [a]: /b\n\n[a]\n"),
        format!("{}<p>[a]: /b</p><p>[a]</p>", display_block("E"))
    );
}
