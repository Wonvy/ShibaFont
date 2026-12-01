use pinyin::ToPinyinMulti;
use std::collections::BTreeSet;

/// Build space-separated `(pinyin_full, pinyin_initials)` index strings from
/// one or more font names (Chinese name, English family, PostScript name, etc.).
pub fn build_pinyin_fields(inputs: &[&str]) -> (String, String) {
    let mut full_set: BTreeSet<String> = BTreeSet::new();
    let mut init_set: BTreeSet<String> = BTreeSet::new();

    for raw in inputs {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let (full_variants, init_variants) = expand_text_pinyin(trimmed);
        for v in full_variants {
            if !v.is_empty() {
                full_set.insert(v);
            }
        }
        for v in init_variants {
            if !v.is_empty() {
                init_set.insert(v);
            }
        }

        // Add ASCII word initials (e.g. "Source Han Sans" -> "shs")
        let word_inits: String = trimmed
            .split(|c: char| !c.is_alphanumeric())
            .filter_map(|w| w.chars().next())
            .filter(|c| c.is_ascii_alphanumeric())
            .map(|c| c.to_ascii_lowercase())
            .collect();
        if word_inits.len() >= 2 {
            init_set.insert(word_inits);
        }
    }

    let full = full_set.into_iter().collect::<Vec<_>>().join(" ");
    let initials = init_set.into_iter().collect::<Vec<_>>().join(" ");
    (full, initials)
}

fn expand_text_pinyin(text: &str) -> (Vec<String>, Vec<String>) {
    const MAX_VARIANTS: usize = 24;
    let mut fulls = vec![String::new()];
    let mut inits = vec![String::new()];

    for ch in text.chars() {
        if ch.is_ascii_alphanumeric() {
            let lc = ch.to_ascii_lowercase();
            for s in &mut fulls {
                s.push(lc);
            }
            for s in &mut inits {
                s.push(lc);
            }
            continue;
        }

        if let Some(multi) = ch.to_pinyin_multi() {
            let mut syls: Vec<&'static str> = Vec::new();
            for p in multi {
                let plain = p.plain();
                if !syls.contains(&plain) {
                    syls.push(plain);
                }
            }
            if syls.is_empty() {
                continue;
            }

            // Expand full pinyin variants (capped)
            if syls.len() == 1 || fulls.len() >= MAX_VARIANTS {
                let first = syls[0];
                for s in &mut fulls {
                    s.push_str(first);
                }
            } else {
                let mut next = Vec::with_capacity((fulls.len() * syls.len()).min(MAX_VARIANTS));
                for base in &fulls {
                    for syl in &syls {
                        if next.len() >= MAX_VARIANTS {
                            break;
                        }
                        let mut item = base.clone();
                        item.push_str(syl);
                        next.push(item);
                    }
                }
                fulls = next;
            }

            // Expand initials variants (dedup first chars)
            let mut letters: Vec<char> = Vec::new();
            for syl in &syls {
                if let Some(c) = syl.chars().next() {
                    if !letters.contains(&c) {
                        letters.push(c);
                    }
                }
            }
            if letters.len() == 1 || inits.len() >= MAX_VARIANTS {
                if let Some(&c) = letters.first() {
                    for s in &mut inits {
                        s.push(c);
                    }
                }
            } else {
                let mut next = Vec::with_capacity((inits.len() * letters.len()).min(MAX_VARIANTS));
                for base in &inits {
                    for &c in &letters {
                        if next.len() >= MAX_VARIANTS {
                            break;
                        }
                        let mut item = base.clone();
                        item.push(c);
                        next.push(item);
                    }
                }
                inits = next;
            }
        }
    }

    (fulls, inits)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_pinyin_and_initials_for_chinese_fonts() {
        let (full, init) = build_pinyin_fields(&["思源黑体", "Source Han Sans"]);
        assert!(full.contains("siyuanheiti"), "full was: {}", full);
        assert!(init.contains("syht"), "init was: {}", init);
        assert!(init.contains("shs"), "init was: {}", init);
    }

    #[test]
    fn handles_polyphone_characters() {
        let (full, init) = build_pinyin_fields(&["重庆黑体"]);
        assert!(
            init.contains("cqht") && init.contains("zqht"),
            "expected polyphone initials in: {}",
            init
        );
        assert!(
            full.contains("chongqingheiti") || full.contains("zhongqingheiti"),
            "full was: {}",
            full
        );
    }

    #[test]
    fn handles_mixed_cjk_and_ascii() {
        let (full, init) = build_pinyin_fields(&["方正兰亭黑Pro"]);
        assert!(full.contains("fangzhenglantingheipro"), "full was: {}", full);
        assert!(init.contains("fzlthpro"), "init was: {}", init);
    }
}
