//! Character classes behind the opt-in `cjk_friendly` mode.
//!
//! CommonMark decides whether `**` opens or closes by the spaces and punctuation
//! around it, which assumes that words are separated by spaces. Chinese, Japanese
//! and Korean text has none there, so `**注意：**请先` stays literal. The rules used
//! instead, and the character ranges below (Unicode 18), are those of the published
//! CommonMark CJK-friendly amendments:
//! <https://github.com/tats-u/markdown-cjk-friendly/blob/main/specification.md>

/// "CJK character": East Asian Width W, F or H and not an emoji by default, or
/// Hangul. Punctuation such as `。` and `（` is included, curly quotes are not (they
/// are shared with Latin text). Small gaps of unassigned code points are merged.
static CJK_RANGES: &[(u32, u32)] = &[
    (0x1100, 0x11FF),
    (0x20A9, 0x20A9),
    (0x2329, 0x232A),
    (0x2630, 0x2637),
    (0x268A, 0x268F),
    (0x2E80, 0x303E),
    (0x3041, 0x3247),
    (0x3250, 0xA4C6),
    (0xA960, 0xA97C),
    (0xAC00, 0xD7FB),
    (0xF900, 0xFAFF),
    (0xFE10, 0xFE19),
    (0xFE30, 0xFE6B),
    (0xFF01, 0xFFEE),
    (0x16FE0, 0x16FF6),
    (0x17000, 0x191D2),
    (0x1AFF0, 0x1B2FB),
    (0x1D300, 0x1D376),
    (0x1F1AE, 0x1F1AE),
    (0x1F200, 0x1F200),
    (0x1F202, 0x1F202),
    (0x1F210, 0x1F219),
    (0x1F21B, 0x1F22E),
    (0x1F230, 0x1F231),
    (0x1F237, 0x1F237),
    (0x1F23B, 0x1F23B),
    (0x1F240, 0x1F248),
    (0x1F260, 0x1F265),
    (0x1F7DA, 0x1F7DA),
    (0x20000, 0x3FFFD),
];

pub(crate) fn is_cjk(c: char) -> bool {
    let cp = c as u32;
    cp >= CJK_RANGES[0].0 && CJK_RANGES.iter().any(|&(lo, hi)| (lo..=hi).contains(&cp))
}

fn is_curly_quote(c: char) -> bool {
    matches!(c, '\u{2018}' | '\u{2019}' | '\u{201C}' | '\u{201D}')
}

/// The character that ends `before`, and whether it counts as CJK. A variation
/// selector only picks a glyph, so the character it applies to is the one that
/// matters: an ideograph for the supplementary selectors (U+E0100–E01EF), anything
/// for U+FE00–FE0E. A curly quote with U+FE01 is the fullwidth form, hence CJK.
pub(crate) fn last_char(before: &str) -> (Option<char>, bool) {
    let mut chars = before.chars();
    let last = chars.next_back();
    match last {
        Some('\u{E0100}'..='\u{E01EF}') => (chars.next_back(), true),
        Some(selector @ '\u{FE00}'..='\u{FE0E}') => {
            let base = chars.next_back();
            let fullwidth = selector == '\u{FE01}' && base.is_some_and(is_curly_quote);
            (base, fullwidth || base.is_some_and(is_cjk))
        }
        _ => (last, last.is_some_and(is_cjk)),
    }
}

/// Is there a variation selector at `at`? Splitting it from the character before it
/// would change what [`last_char`] sees.
pub(crate) fn is_variation_selector_at(bytes: &[u8], at: usize) -> bool {
    matches!(bytes[at..], [0xEF, 0xB8, 0x80..=0x8F, ..] | [0xF3, 0xA0, 0x84..=0x87, _, ..])
}

/// May a bare URL start right after the text `before`?
pub(crate) fn url_may_follow(before: &str) -> bool {
    let (last, last_is_cjk) = last_char(before);
    last_is_cjk || last.is_some_and(is_curly_quote)
}

/// Punctuation that ends a clause or a quotation, and so ends a bare URL too:
/// `。．，、？！：；（）【】「」『』〈〉《》“”`. Every one is three bytes long.
pub(crate) fn is_clause_punct_at(bytes: &[u8], at: usize) -> bool {
    match bytes[at..] {
        [0xE2, 0x80, b, ..] => matches!(b, 0x9C | 0x9D),
        [0xE3, 0x80, b, ..] => matches!(b, 0x81 | 0x82 | 0x88..=0x91),
        [0xEF, 0xBC, b, ..] => {
            matches!(b, 0x81 | 0x88 | 0x89 | 0x8C | 0x8E | 0x9A | 0x9B | 0x9F)
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges_are_sorted_and_disjoint() {
        assert!(CJK_RANGES.iter().all(|r| r.0 <= r.1));
        assert!(CJK_RANGES.windows(2).all(|w| w[0].1 < w[1].0));
    }

    #[test]
    fn classes() {
        for c in "汉字かなカナ한글ㄅ。、「」（）！～ｱ𠮷〆々".chars() {
            assert!(is_cjk(c), "{c}");
        }
        for c in "aé“”‘’…—·😀🈁✅❤ц٣".chars() {
            assert!(!is_cjk(c), "{c}");
        }
    }

    #[test]
    fn clause_punctuation_is_exactly_the_documented_list() {
        let all: String = (0x80..0x1_0000u32)
            .filter_map(char::from_u32)
            .filter(|c| is_clause_punct_at(c.to_string().as_bytes(), 0))
            .collect();
        assert_eq!(all, "“”、。〈〉《》「」『』【】！（），．：；？");
    }

    #[test]
    fn variation_selectors_are_looked_through() {
        assert_eq!(last_char("葛\u{E0100}"), (Some('葛'), true));
        assert_eq!(last_char("。\u{FE00}"), (Some('。'), true));
        assert_eq!(last_char("”\u{FE01}"), (Some('”'), true));
        assert_eq!(last_char("”\u{FE00}"), (Some('”'), false));
        assert_eq!(last_char(""), (None, false));
        for c in ['\u{FE00}', '\u{FE0E}', '\u{E0100}', '\u{E01EF}'] {
            assert!(is_variation_selector_at(c.to_string().as_bytes(), 0));
        }
    }
}
