//! Emphasis that is still being typed is shown as emphasis: `this is **bol` renders
//! bold, and none of its delimiters is ever visible.
//!
//! Three things are checked throughout: the open view itself, that it does not depend
//! on how the text was cut into chunks, and that finalizing gives the bytes a parser
//! that never streamed gives.

use brook_md_core::blocks::BlockKind;
use brook_md_core::StreamParser;

#[derive(Clone, Copy, Default, Debug)]
struct Config {
    cjk: bool,
    block_data: bool,
    footnotes: bool,
    sanitize: bool,
    components: bool,
}

impl Config {
    fn parser(self) -> StreamParser {
        let mut p = StreamParser::new()
            .with_gfm_autolinks(true)
            .with_gfm_alerts(true)
            .with_gfm_math(true)
            .with_cjk_friendly(self.cjk)
            .with_block_data(self.block_data)
            .with_gfm_footnotes(self.footnotes);
        if self.sanitize {
            p = p.with_html_sanitize(true, Vec::new(), Vec::new());
        }
        if self.components {
            p = p.with_component_tags(vec!["Card".into()]);
        }
        p
    }

    fn all() -> impl Iterator<Item = Config> {
        (0..8).map(|n| Config {
            cjk: n & 1 != 0,
            block_data: n & 2 != 0,
            footnotes: n & 4 != 0,
            sanitize: n & 4 != 0,
            components: n & 6 != 6,
        })
    }
}

fn html(p: &StreamParser) -> String {
    p.all_blocks().map(|b| b.html.as_str()).collect()
}

/// The HTML and the structured data, which must agree about what is shown.
fn view(p: &StreamParser) -> (String, String) {
    let data: String = p
        .all_blocks()
        .map(|b| serde_json::to_string::<BlockKind>(&b.kind).unwrap() + "\n")
        .collect();
    (html(p), data)
}

fn open(md: &str) -> String {
    let mut p = Config::default().parser();
    p.append(md);
    html(&p)
}

fn settled(md: &str) -> String {
    let mut p = Config::default().parser();
    p.append(md);
    p.finalize();
    html(&p)
}

fn text(html: &str) -> String {
    let mut out = String::new();
    let mut tag = false;
    for c in html.chars() {
        match c {
            '<' => tag = true,
            '>' => tag = false,
            c if !tag => out.push(c),
            _ => {}
        }
    }
    out
}

/// Feed `md` one character at a time. Every view must equal the view of the same
/// prefix given at once, and the end must equal one-shot.
fn assert_stream(md: &str, config: Config) {
    let mut p = config.parser();
    let mut buf = [0u8; 4];
    for (at, ch) in md.char_indices() {
        p.append(ch.encode_utf8(&mut buf));
        let prefix = &md[..at + ch.len_utf8()];
        let mut once = config.parser();
        once.append(prefix);
        assert_eq!(view(&p), view(&once), "open view of {prefix:?} with {config:?}");
        once.append("");
        assert_eq!(view(&p).0, view(&once).0, "after a cache armed: {prefix:?} with {config:?}");
    }
    p.finalize();
    let mut once = config.parser();
    once.append(md);
    once.finalize();
    assert_eq!(html(&p), html(&once), "finalize of {md:?} with {config:?}");
}

#[test]
fn open_emphasis_is_shown_closed() {
    for (md, want) in [
        ("this is **bol", "<p>this is <strong>bol</strong></p>"),
        ("this is *it", "<p>this is <em>it</em></p>"),
        ("this is __bol", "<p>this is <strong>bol</strong></p>"),
        ("this is _it", "<p>this is <em>it</em></p>"),
        ("***bo", "<p><em><strong>bo</strong></em></p>"),
        ("~~go", "<p><del>go</del></p>"),
        ("**bold *it", "<p><strong>bold <em>it</em></strong></p>"),
        ("*it **bo", "<p><em>it <strong>bo</strong></em></p>"),
        ("***both* bo", "<p><strong><em>both</em> bo</strong></p>"),
        ("~~a **b _c", "<p><del>a <strong>b <em>c</em></strong></del></p>"),
        // The closer goes before the whitespace that the end of a block drops.
        ("**bold ", "<p><strong>bold</strong></p>"),
        ("**two\nlines", "<p><strong>two\nlines</strong></p>"),
        ("**two\n", "<p><strong>two</strong></p>"),
        // Together with the other constructs that are still open.
        ("**run `np", "<p><strong>run <code>np</code></strong></p>"),
        ("**`npm i`** and **[do", "<p><strong><code>npm i</code></strong> and <strong><a data-brook-pending=\"\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">do</a></strong></p>"),
        ("[**do", "<p><a data-brook-pending=\"\" target=\"_blank\" rel=\"noopener noreferrer nofollow\"><strong>do</strong></a></p>"),
        // Every other place inline text can be.
        ("# A **he", "<h1>A <strong>he</strong></h1>"),
        ("- **Ter", "<ul>\n<li><strong>Ter</strong></li>\n</ul>"),
        ("- [ ] **Ter", "<ul>\n<li><input disabled=\"\" type=\"checkbox\"> <strong>Ter</strong></li>\n</ul>"),
        ("- a\n  1. **Ter", "<ul>\n<li>a\n<ol>\n<li><strong>Ter</strong></li>\n</ol>\n</li>\n</ul>"),
        ("> **quo", "<blockquote>\n<p><strong>quo</strong></p>\n</blockquote>"),
        ("> a\n> > - **quo", "<blockquote>\n<p>a</p>\n<blockquote>\n<ul>\n<li><strong>quo</strong></li>\n</ul>\n</blockquote>\n</blockquote>"),
        ("| a | b |\n|-|-|\n| 1 | **ce", "<table>\n<thead>\n<tr>\n<th>a</th>\n<th>b</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td>1</td>\n<td><strong>ce</strong></td>\n</tr>\n</tbody>\n</table>"),
    ] {
        assert_eq!(open(md), want, "{md:?}");
    }
    assert!(open("> [!NOTE]\n> **no").ends_with("<p><strong>no</strong></p>\n</div>"));
    let mut p = Config { components: true, ..Config::default() }.parser();
    p.append("<Card>\n- **no");
    assert_eq!(html(&p), "<Card>\n<ul>\n<li><strong>no</strong></li>\n</ul>\n</Card>");
}

#[test]
fn a_delimiter_run_at_the_end_waits_for_the_next_character() {
    for (md, want) in [
        // Half of the closer.
        ("**bold*", "<p><strong>bold</strong></p>"),
        ("__bold_", "<p><strong>bold</strong></p>"),
        ("~~gone~", "<p><del>gone</del></p>"),
        ("***both*", "<p><em><strong>both</strong></em></p>"),
        ("***both**", "<p><em><strong>both</strong></em></p>"),
        ("**bold *it*", "<p><strong>bold <em>it</em></strong></p>"),
        ("**bold *it**", "<p><strong>bold <em>it</em></strong></p>"),
        // An opener, or half of one.
        ("a *", "<p>a</p>"),
        ("a **", "<p>a</p>"),
        ("a ~", "<p>a</p>"),
        ("**a _", "<p><strong>a</strong></p>"),
        ("*it* **", "<p><em>it</em></p>"),
        ("*it**", "<p><em>it</em></p>"),
        // Nothing can come after these that would make them delimiters.
        ("snake_", "<p>snake_</p>"),
        ("a ****", "<p>a ****</p>"),
        ("a \\*", "<p>a *</p>"),
        // Decided.
        ("2 * ", "<p>2 *</p>"),
        ("2 * 3", "<p>2 * 3</p>"),
        ("**bold* a", "<p><em><em>bold</em> a</em></p>"),
    ] {
        assert_eq!(open(md), want, "{md:?}");
    }
}

#[test]
fn asterisks_that_are_not_emphasis_stay() {
    for md in [
        "5*3", "2**10", "f(a*b", "a**b", "x~~y", "* ", "a * b", "a ** b", "*.ts", "all *.ts files",
        "**/*.js", "src/*.rs and", "src/*test", "~5 min", "~/dir", "****bold", "\\*not", "\\*\\*not",
        "snake_case", "a_b_c", "(5 *)", "*, and", "a ~~~b", "`**a` b", "$2 ** 3",
    ] {
        if md == "* " {
            continue; // a list
        }
        assert_eq!(open(md), settled(md), "{md:?}");
    }
    // A bold file name is not a wildcard, and neither is a bold path.
    assert_eq!(open("**.env"), "<p><strong>.env</strong></p>");
    assert_eq!(open("**/api/us"), "<p><strong>/api/us</strong></p>");
    assert_eq!(open("cron */5 * *, hourly"), "<p>cron */5 * *, hourly</p>");
}

#[test]
fn a_bold_path_never_shows_its_asterisks() {
    for path in ["/api/users", "/etc", "/_next/x", "/.env", "/:id/", "/{id}"] {
        for mark in ["**", "__", "~~", "***"] {
            let md = format!("Path {mark}{path}{mark}");
            for at in 1..=md.len() {
                let seen = text(&open(&md[..at]));
                assert!("Path /".starts_with(&seen) || seen.starts_with("Path /"), "{seen:?} for {:?}", &md[..at]);
                assert!(!seen.contains(mark), "{seen:?} for {:?}", &md[..at]);
            }
            assert_stream(&md, Config::default());
        }
    }
}

#[test]
fn a_quoted_delimiter_is_the_character_itself() {
    for md in [
        "say \"*\" is x", "the '*' char means", "use “**” for bold", "a ‘_’ or", "«*» x", "„~~“ x", "say \"***\" x",
    ] {
        assert_eq!(open(md), settled(md), "{md:?}");
        for config in Config::all() {
            assert_stream(md, config);
        }
    }
    // Quoted text in emphasis is another matter.
    assert_eq!(open("*\"Dune\" is"), "<p><em>&quot;Dune&quot; is</em></p>");
    assert_eq!(open("\"*Dune\" is"), "<p>&quot;<em>Dune&quot; is</em></p>");
}

fn raw(md: &str) -> String {
    let mut p = Config { sanitize: true, ..Config::default() }.parser();
    p.append(md);
    html(&p)
}

#[test]
fn emphasis_does_not_reach_out_of_a_raw_element() {
    for (md, want) in [
        ("Price<sup>*</sup> is $9 a month", "<p>Price<sup>*</sup> is $9 a month</p>"),
        ("Price<SUP>*</sup> is", "<p>Price<SUP>*</sup> is</p>"),
        ("<b>**a</b> x", "<p><b>**a</b> x</p>"),
        ("**a <b>*</b> x", "<p><strong>a <b>*</b> x</strong></p>"),
        ("**a <b>*b</b> _c", "<p><strong>a <b>*b</b> <em>c</em></strong></p>"),
        ("<i>**a <b>x</b> y", "<p><i><strong>a <b>x</b> y</strong></p>"),
        ("<i>**a <b>x</b></i> y", "<p><i>**a <b>x</b></i> y</p>"),
        ("<b>x</b> *y", "<p><b>x</b> <em>y</em></p>"),
        // Nothing shows where this element started, so it may be around the emphasis.
        ("**a</b> x", "<p>**a</b> x</p>"),
        // These hold no text.
        ("**a<br>b", "<p><strong>a<br>b</strong></p>"),
        ("**a</br>b", "<p><strong>a</br>b</strong></p>"),
        // Dropped, so there is no element.
        ("**a</script> x", "<p><strong>a x</strong></p>"),
        // Emphasis that has its closer is as CommonMark has it.
        ("<b>*a</b> x*", "<p><b><em>a</b> x</em></p>"),
    ] {
        assert_eq!(raw(md), want, "{md:?}");
    }
    // An escaped tag is text.
    assert_eq!(open("<b>**a</b> x"), "<p>&lt;b&gt;<strong>a&lt;/b&gt; x</strong></p>");
    // The same with tags that pass through, and with an allowlist.
    let mut p = StreamParser::new().with_unsafe_html(true);
    p.append("Price<sup>*</sup> is");
    assert_eq!(html(&p), "<p>Price<sup>*</sup> is</p>");
    let mut p = StreamParser::new().with_html_sanitize(true, vec!["sup".into()], Vec::new());
    p.append("<b>**a</b> Price<sup>*</sup> is");
    assert_eq!(html(&p), "<p>&lt;b&gt;<strong>a&lt;/b&gt; Price<sup>*</sup> is</strong></p>");
}

#[test]
fn random_raw_elements_and_shown_emphasis_nest() {
    let mut rng = Rng(0x2545_f491_4f6c_dd1d);
    for _ in 0..500 {
        // Each kind of delimiter once, so nothing is paired and all emphasis is a guess.
        let mut delims = vec!["**", "_", "~~"];
        let mut open_tags: Vec<&str> = Vec::new();
        let mut md = "w".to_string();
        for _ in 0..rng.below(14) + 3 {
            match rng.below(5) {
                0 if !delims.is_empty() => {
                    md.push(' ');
                    md.push_str(delims.swap_remove(rng.below(delims.len())));
                }
                1 => {
                    open_tags.push(["b", "sup", "i"][rng.below(3)]);
                    md.push_str(&format!("<{}>", open_tags.last().unwrap()));
                }
                2 => {
                    if let Some(tag) = open_tags.pop() {
                        md.push_str(&format!("</{tag}>"));
                    }
                }
                3 => md.push(' '),
                _ => md.push_str("ab"),
            }
        }
        let config = Config { sanitize: true, ..Config::all().nth(rng.below(8)).unwrap() };
        assert_stream(&md, config);
        for at in 1..=md.len() {
            let mut p = config.parser();
            p.append(&md[..at]);
            let html = html(&p);
            let mut stack: Vec<&str> = Vec::new();
            for tag in html.split('<').skip(1).map(|t| t.split_once('>').unwrap().0) {
                let Some(name) = tag.strip_prefix('/') else {
                    stack.push(tag);
                    continue;
                };
                // A raw element that is still open ends with whatever is around it.
                while stack.last().is_some_and(|t| *t != name && matches!(*t, "b" | "sup" | "i")) {
                    stack.pop();
                }
                assert_eq!(stack.pop(), Some(name), "{html} for {:?}", &md[..at]);
            }
        }
    }
}

#[test]
fn only_the_text_being_typed_speculates() {
    // Settled as soon as the next item, block, cell or line of a quote begins, or a
    // blank line ends the paragraph.
    for (md, literal) in [
        ("- **a\n- b", "<li>**a</li>"),
        ("- **a\n- ", "<li>**a</li>"),
        ("- **a\n  - b", "<li>**a\n<ul>"),
        ("- **a\n\n", "<li>**a</li>"),
        ("**a\n\n", "<p>**a</p>"),
        ("**a\n\nb", "<p>**a</p>"),
        ("# **a\nb", "<h1>**a</h1>"),
        ("**a\n===", "<h1>**a</h1>"),
        ("> **a\n>\n", "<p>**a</p>"),
        ("> **a\n> - b", "<p>**a</p>"),
        ("> **a\n> > b", "<p>**a</p>"),
        ("| a |\n|-|\n| **b |", "<td>**b</td>"),
        ("| a |\n|-|\n| **b\n", "<td>**b</td>"),
        ("| **a |\n|-|\n| b", "<th>**a</th>"),
    ] {
        assert!(open(md).contains(literal), "{md:?} gave {}", open(md));
    }
}

#[test]
fn no_delimiter_is_ever_visible() {
    for md in [
        "- **Term**: some *text* here",
        "1. **Term**: some __more__ _text_ and ~~less~~\n2. ***Both***: `code` and **[link](https://a.b)**\n",
        "Intro with **bold *and italic* text** and *italic **and bold** text*.\n\nNext **one**.",
        "## The **big** *one*\n\n> **Note** that *this*\n> spans **two\n> lines** of it\n\nEnd.",
        "> [!TIP]\n> **Use** it\n>\n> - **a**: *b*\n>   - **c**: ~~d~~\n",
        "| **a** | *b* |\n|---|---|\n| **c** d | *e* |\n| f | ***g*** |\n\nx",
        "<Card>\n**a** and\n\n- **b**: *c*\n</Card>\n",
    ] {
        for config in Config::all().filter(|c| c.components) {
            let mut p = config.parser();
            let mut buf = [0u8; 4];
            for (at, ch) in md.char_indices() {
                p.append(ch.encode_utf8(&mut buf));
                let seen = text(&html(&p));
                assert!(!seen.contains(['*', '~']) && !seen.contains("_"), "{seen:?} at {:?}", &md[..=at]);
            }
        }
    }
}

#[test]
fn nesting_stays_bounded() {
    for unit in ["*a ", "**a ", "_a ", "*a _b ~~c **d __e ***f ", "*a\n", "[*a "] {
        let html = open(&unit.repeat(3000));
        for tag in ["<em>", "<strong>", "<del>"] {
            assert!(html.matches(tag).count() <= 4, "{unit:?}: {tag}");
        }
        assert_eq!(html.matches("<em>").count(), html.matches("</em>").count());
    }
}

#[test]
fn raw_html_is_not_let_through() {
    for md in ["**<img src=x onerror=alert(1)>", "*<script>", "**a <b onclick=x>*", "~~\"><i>", "**<b"] {
        for sanitize in [false, true] {
            let mut p = Config { sanitize, ..Config::default() }.parser();
            p.append(md);
            let html = html(&p);
            assert!(!html.contains("onerror=alert(1)>") || html.contains("&lt;img"), "{html}");
            assert!(!html.contains("<script") && !html.contains("onclick=x>"), "{html}");
        }
    }
}

#[test]
fn views_do_not_depend_on_chunks() {
    let long = "word ".repeat(120);
    let docs = [
        "5*3* and 2**10** or *.ts* src/*x* **.env** *a* *b".to_string(),
        "**a\n  \n".to_string(),
        "> **a\n>   \n>\n> **b\n   \n".to_string(),
        "> **a\n> > **b\n>   \n> > c".to_string(),
        "> > **a\n> > > **b\n>  \n".to_string(),
        ">\t**a\n>\t\n> *b".to_string(),
        "- > **a\n  >\n  > b\n  >\n  >\n".to_string(),
        "- | a |\n  |-|\n  | **b\n  | *c | d\n".to_string(),
        "| a | b |\n|-|-|\n| **x\\| y | *z* | ***w\n  \n".to_string(),
        "a**bc* c* c*\n".to_string(),
        "**[a](b* c** [*d](e) [**f*".to_string(),
        "中**重点*和**文字 *中_文_ **（注意）**后 ~~删~除~~".to_string(),
        // Long enough for the caches of an open item, with a blank line after each of
        // them that settles it for a moment.
        format!("- **T** {long}\n  - *x {long}\n\n  - **y\n\n    *z\n\n  > **q\n\n  # *h\n\n- w"),
        format!("- a {long}\n\n  > - **x\n  >\n  >   *y {long}\n\n  <Card>\n  **c\n\n  *d\n"),
        format!("<Card>\n**a {long}\n\n- **b\n\n  *c\n\n<Card>\n*d\n\n**e\n</Card>\n*f\n</Card>\n"),
        format!("> 1. **a {long}\n>\n>    *b\n>\n>    - **c\n>\n> > *d\n>\n"),
    ];
    for md in &docs {
        for config in Config::all() {
            assert_stream(md, config);
        }
    }
}

/// xorshift; the seeds make a failure reproducible.
struct Rng(u64);

impl Rng {
    fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % n as u64) as usize
    }
}

#[test]
fn random_text_streams_like_one_shot() {
    // Inline text only, in one container at a time. A line of nothing but delimiters
    // can be a rule or a list, whose own mid-stream views are other tests' business, so
    // each line starts with a word.
    const PIECES: &[&str] = &[
        "*", "**", "***", "_", "__", "~", "~~", "*", "**", "*", "a", "bc ", " ", "1", ".", "/", "(", "）",
        "中文", "`", "[", "](u)", "$", "\\", "<b>", "&amp;", "NEWLINE",
    ];
    // How the first line starts, and every other one.
    const PLACES: &[(&str, &str)] = &[
        ("w", "\nw"), ("# w", "\n\n# w"), ("- w", "\n- w"), ("- w", "\n  w"), ("- a\n  - w", "\n  - w"),
        ("- w", "\n\n- w"), ("> w", "\n> w"), ("> w", "\n>\n> w"), ("> - w", "\n> - w"), ("> > w", "\n> > w"),
        ("> [!NOTE]\n> w", "\n> w"), ("| a | b |\n|-|-|\n| w", " | w"), ("<Card>\nw", "\n\nw"),
    ];
    let mut rng = Rng(0x9e37_79b9_7f4a_7c15);
    for round in 0..600 {
        let (start, line) = PLACES[round % PLACES.len()];
        let mut md = start.to_string();
        for _ in 0..rng.below(24) + 2 {
            let piece = PIECES[rng.below(PIECES.len())];
            md.push_str(if piece == "NEWLINE" { line } else { piece });
        }
        let config = Config::all().nth(rng.below(8)).unwrap();
        assert_stream(&md, config);
    }
}
