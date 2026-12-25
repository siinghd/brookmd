//! Correctness net for committing a long trailing run of definition blocks
//! (link-reference defs and footnote defs) while streaming. Such a run produces
//! no renderable blocks, so the parser must still advance its committed offset
//! over the completed defs — otherwise the whole run is re-scanned every append
//! (O(n²)). Streaming char-by-char must produce byte-identical HTML to a
//! one-shot parse for every shape below.

use brook_md_core::StreamParser;

fn collect(p: &StreamParser) -> String {
    let mut out = String::new();
    for b in p.all_blocks() {
        out.push_str(&b.html);
    }
    out
}

fn render_with(md: &str, footnotes: bool) -> String {
    let mut p = StreamParser::new().with_gfm_autolinks(true).with_gfm_footnotes(footnotes);
    p.append(md);
    p.finalize();
    collect(&p)
}

fn render_streamed_with(md: &str, footnotes: bool) -> String {
    let mut p = StreamParser::new().with_gfm_autolinks(true).with_gfm_footnotes(footnotes);
    let mut buf = [0u8; 4];
    for ch in md.chars() {
        p.append(ch.encode_utf8(&mut buf));
    }
    p.finalize();
    collect(&p)
}

fn parity(md: &str, footnotes: bool) {
    assert_eq!(
        render_streamed_with(md, footnotes),
        render_with(md, footnotes),
        "streamed != one-shot for {:?}",
        &md[..md.len().min(60)]
    );
}

#[test]
fn long_ref_def_run_at_tail() {
    // The bench shape (sans forward references, which are a separate documented
    // limitation): some prose, then a long run of single-line definitions with no
    // blank lines between them. The def run is what must commit incrementally.
    let mut md = String::new();
    for i in 0..200 {
        md.push_str(&format!("Plain paragraph number {i} with ordinary prose text.\n\n"));
    }
    for i in 0..200 {
        md.push_str(&format!("[r{i}]: https://example.com/page/{i} \"Title {i}\"\n"));
    }
    // Resolve a couple of them via backward references after the run.
    md.push_str("\nSee [first][r0] and [mid][r100].\n");
    parity(&md, false);
}

#[test]
fn paragraph_before_def_run_commits_incrementally() {
    // Regression for the ref_heavy O(n²) cliff. A paragraph immediately before a
    // long run of link-ref definitions used to stay speculative forever — a def
    // is not "renderable", so the paragraph never became "the last block", which
    // stalled `committed_offset`, so the whole growing def run was re-scanned on
    // every append (235 KB streamed at chunk=256 took ~59 s). Stream char-by-char:
    // O(n²) would take many seconds, O(n) is milliseconds.
    let mut md = String::from("Intro paragraph immediately before the definitions.\n\n");
    for i in 0..1500 {
        md.push_str(&format!("[r{i}]: https://example.com/page/{i} \"Title {i}\"\n"));
    }
    // Backward references that must still resolve after the (now committed) run.
    md.push_str("\nUses [a][r0] and [b][r1499].\n");
    let t = std::time::Instant::now();
    let streamed = render_streamed_with(&md, false);
    let elapsed = t.elapsed();
    assert_eq!(streamed, render_with(&md, false), "streamed != one-shot");
    assert!(
        streamed.contains("href=\"https://example.com/page/0\"")
            && streamed.contains("href=\"https://example.com/page/1499\""),
        "backward references did not resolve",
    );
    assert!(
        elapsed.as_secs() < 5,
        "def run after a paragraph must commit incrementally (O(n)); took {elapsed:?} — the O(n²) cliff is back"
    );
}

#[test]
fn multiline_title_defs() {
    // The critical case for "commit all but the last def": each title is on the
    // line *after* its def, so a def isn't complete until the next line proves
    // it isn't a title continuation.
    let md = "[a]: /url-a\n\"Title A\"\n[b]: /url-b\n\"Title B\"\n[c]: /url-c\n\"Title C\"\n";
    parity(md, false);
    // And with backward references that should resolve.
    let md2 = "[a]: /url-a\n\"Title A\"\n[b]: /url-b\n\"Title B\"\n\nSee [one][a] and [two][b].\n";
    parity(md2, false);
}

#[test]
fn same_line_title_defs() {
    let md = "[a]: /url-a \"Title A\"\n[b]: /url-b \"Title B\"\n[c]: /url-c \"Title C\"\n";
    parity(md, false);
}

#[test]
fn backward_ref_resolves_after_commit() {
    // A definition arrives first (and commits), then a paragraph references it.
    // Backward references must still resolve once the def run has committed.
    let mut md = String::new();
    for i in 0..100 {
        md.push_str(&format!("[r{i}]: https://example.com/{i}\n"));
    }
    md.push_str("\nSee [first][r0] and [last][r99].\n");
    parity(&md, false);
}

#[test]
fn footnote_def_run() {
    // Footnotes on: references in earlier paragraphs, then a long run of footnote
    // definitions (also non-renderable, collected into the section at finalize).
    let mut md = String::from("Intro with [^1] and [^2] and [^3] refs.\n\n");
    for i in 1..=100 {
        md.push_str(&format!("[^{i}]: Footnote body number {i}.\n"));
    }
    parity(&md, true);
}

#[test]
fn blank_lines_interspersed_in_def_run() {
    let md = "[a]: /a\n\n[b]: /b\n\n\n[c]: /c\n[d]: /d\n\n[e]: /e\n";
    parity(md, false);
}

#[test]
fn incomplete_then_complete_trailing_def_converges() {
    // The trailing def is incomplete at intermediate prefixes (no URL yet, then a
    // title continuation), and must converge once finalized. render_streamed
    // feeds one char at a time, so it passes through every incomplete prefix.
    parity("[a]: /a\n[b]: /b\n[c]:", false); // ends mid-def (no url)
    parity("[a]: /a\n[b]: /b\n[c]: /c\n\"Late title\"\n", false); // last def gains a title
    parity("[a]: /a\n[b]: /b\n[c]: /c", false); // last def complete but no trailing newline
}

fn hrefs(html: &str) -> Vec<&str> {
    html.split("href=\"").skip(1).filter_map(|s| s.split('"').next()).collect()
}

/// The finished document after appending `pieces` one by one.
fn feed(pieces: &[&str]) -> String {
    let mut p = StreamParser::new().with_gfm_alerts(true);
    for piece in pieces {
        p.append(piece);
    }
    p.finalize();
    collect(&p)
}

/// `[note]: This` looks like a definition until the line goes on. A block that
/// closed in the same append used to be committed as a link to `This`.
#[test]
fn half_a_line_does_not_define_a_reference_for_good() {
    let sentence = "See [note] now.\n\n[note]: This is important.\n";
    let definition = "See [note] now.\n\n[note]: https://example.com/page \"Title\"\n\nEnd.\n";
    for at in 0..=sentence.len() {
        let html = feed(&[&sentence[..at], &sentence[at..]]);
        assert_eq!(html, feed(&[sentence]), "split at {at}");
    }
    let linked = feed(&[definition]);
    assert!(linked.contains("<a href=\"https://example.com/page\" title=\"Title\""), "{linked}");
    let plain = linked.replacen(&linked[linked.find("<a ").unwrap()..linked.find("</a>").unwrap() + 4], "[note]", 1);
    let closed = "See [note] now.\n\n".len();
    let line_end = definition.find("\n\nEnd").unwrap() + 1;
    for at in 0..=definition.len() {
        // Whole, or not at all: the reference stays text if the block closed while
        // there was no definition yet (or none any more: `/page "Ti` is not one).
        // Never half of the URL.
        let has_url = "[note]: h".len()..="[note]: https://example.com/page ".len();
        let known = at < closed || has_url.contains(&(at - closed)) || at + 1 >= line_end;
        let html = feed(&[&definition[..at], &definition[at..]]);
        assert_eq!(&html, if known { &linked } else { &plain }, "split at {at}");
    }
    // No newline at the end of the document.
    assert_eq!(hrefs(&feed(&["See [note].\n\n[note]: /url"])), ["/url"]);
}

/// While its line is unfinished the definition may already be shown, but the block
/// that uses it stays active, and the blocks before it do not wait.
#[test]
fn only_blocks_that_use_the_unfinished_definition_wait() {
    let mut p = StreamParser::new();
    let patch = p.append("First.\n\nSee [note].\n\nLast.\n\n[note]: https://example.c");
    assert_eq!(patch.newly_committed.len(), 1);
    assert_eq!(patch.active.len(), 2);
    let ids: Vec<u64> = patch.active.iter().map(|b| b.id).collect();
    let patch = p.append("om/x\n");
    assert_eq!(patch.newly_committed.iter().map(|b| b.id).collect::<Vec<_>>(), ids);
    assert_eq!(hrefs(&patch.newly_committed[0].html), ["https://example.com/x"]);
}

/// A definition line that never ends must not make every append render the waiting
/// blocks again for ever.
#[test]
fn an_endless_definition_line_stops_the_wait() {
    let mut p = StreamParser::new();
    let body = "word ".repeat(500);
    p.append(&format!("See [note]. {body}\n\n[note]: https://example.com/"));
    assert_eq!(p.all_blocks().filter(|b| b.open).count(), 1);
    for _ in 0..4_000 {
        p.append("aaaa");
    }
    assert_eq!(p.all_blocks().filter(|b| b.open).count(), 0, "the paragraph was committed");
    p.append(" and more words\n");
    p.finalize();
    let html = collect(&p);
    assert!(html.contains("See [note]."), "{}", &html[..80]);
}

/// Every two-way split of documents made of definition lookalikes, in and out of
/// containers. A reference whose definition arrives after its block closed stays
/// text, so a stream may have fewer links than one-shot, but never another one.
#[test]
fn no_split_leaves_a_link_one_shot_does_not_have() {
    let pieces = [
        "See [a] now.\n\n", "[a]: /url", "[a]: This", " is a sentence.", "\n", "\n\n", "[a]:", " /b", " \"title\"",
        " 'ti\ntle'", " junk", "> [a]: /q", "> See [a].\n>\n", "- [a] item\n", "- [a]: /li", "[A][a] and ![i][a]\n\n",
        "# [a]\n", "[a\nb]: /m", "[a b] x\n\n", "> [!NOTE]\n> [a]\n\n", "| [a] |\n|---|\n", "[a]: <u", "v>", "  ", "text",
    ];
    let mut state = 0x9E37_79B9_7F4A_7C15u64;
    let mut next = |n: usize| {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        (state % n as u64) as usize
    };
    for _ in 0..3_000 {
        let md: String = (0..2 + next(7)).map(|_| pieces[next(pieces.len())]).collect();
        let one_shot = feed(&[&md]);
        for at in 0..=md.len() {
            let html = feed(&[&md[..at], &md[at..]]);
            let mut allowed = hrefs(&one_shot);
            for href in hrefs(&html) {
                let found = allowed.iter().position(|a| *a == href);
                assert!(found.is_some(), "{md:?} split at {at}: {href:?}\n streamed {html}\n one-shot {one_shot}");
                allowed.remove(found.unwrap());
            }
        }
    }
}
