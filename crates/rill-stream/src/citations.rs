//! Citation markers ([`crate::tokens::Options::citations`]): each `[n]` in the text
//! becomes `<span data-citation-id="n" data-citation-markers-before="k"
//! class="citation-marker"></span>`, `k` counting the `[n]` before it in the whole text,
//! as a pass over a rendering's text tokens (the HAST's text nodes) after it is written.

use crate::tokens::{ISLAND, NOWHERE, Out, TAGS, kind, overrides, tag};
use crate::{Fallback, Result};

/// `/\[(\d+)\]/g` over `units`: each (start, end).
fn matches(units: &[u16], mut each: impl FnMut(usize, usize)) {
    let mut at = 0;
    while let Some(found) = units[at..].iter().position(|&unit| unit == u16::from(b'[')) {
        let open = at + found;
        let mut end = open + 1;
        while end < units.len() && (0x30..=0x39).contains(&units[end]) {
            end += 1;
        }
        if end > open + 1 && units.get(end) == Some(&u16::from(b']')) {
            each(open, end + 1);
            at = end + 1;
        } else {
            at = open + 1;
        }
    }
}

/// The markers in the text before the open tail (the blocks that are final), counted by
/// number, so each update scans only the tail: the stable text never changes while the
/// session keeps it.
#[derive(Default)]
pub(crate) struct Base {
    scanned: usize,
    counts: Vec<(Vec<u16>, u32)>,
}

impl Base {
    /// Counts the markers in `source[..to]` not counted yet; starts over when the text
    /// before `to` is not the one counted (a reset).
    fn advance(&mut self, source: &[u16], to: usize) {
        if to < self.scanned {
            *self = Self::default();
        }
        let from = self.scanned;
        matches(&source[from..to], |open, close| {
            let number = &source[from + open + 1..from + close - 1];
            match self.counts.iter_mut().find(|(key, _)| key == number) {
                Some((_, count)) => *count += 1,
                None => self.counts.push((number.to_vec(), 1)),
            }
        });
        self.scanned = to;
    }

    fn count(&self, number: &[u16]) -> usize {
        self.counts
            .iter()
            .find(|(key, _)| key == number)
            .map_or(0, |(_, count)| *count as usize)
    }
}

/// Splits `out`'s text tokens at their markers; `source` is the whole text the tokens'
/// origins count in, `stable` how much of it is final (`base` counts the markers there).
/// Returns how many words it inserted before word `split`.
pub(crate) fn split(
    out: &mut Out,
    source: &[u16],
    split: usize,
    base: &mut Base,
    stable: usize,
) -> Result<usize> {
    // Most renderings have none.
    let mut literal = 0;
    let any = out.words.iter().zip(&out.origins).any(|(&word, &origin)| {
        if word & 3 != kind::TEXT {
            return false;
        }
        let length = (word >> 2) as usize;
        let units = if origin == NOWHERE {
            literal += length;
            &out.text[literal - length..literal]
        } else {
            &source[origin as usize..origin as usize + length]
        };
        units.contains(&u16::from(b'['))
    });
    if !any {
        return Ok(0);
    }
    // Each marker's position in the open tail, by its number (the final text's are in
    // `base`). ponytail: a list searched by content, for a few distinct numbers.
    base.advance(source, stable);
    let mut positions: Vec<(&[u16], Vec<usize>)> = Vec::new();
    matches(&source[stable..], |open, close| {
        let number = &source[stable + open + 1..stable + close - 1];
        match positions.iter_mut().find(|(key, _)| *key == number) {
            Some((_, at)) => at.push(stable + open),
            None => positions.push((number, vec![stable + open])),
        }
    });
    let mut words = Vec::with_capacity(out.words.len() + 8);
    let mut origins = Vec::with_capacity(out.words.len() + 8);
    let mut inserted = 0;
    // Open elements: whether each is in a code block (its text is code, not text).
    let mut code = Vec::new();
    let mut literal = 0;
    // The text token before ends in what may start a marker (`[`, digits).
    let mut pending = false;
    let digit = |unit: u16| (0x30..=0x39).contains(&unit);
    for (index, (&word, &origin)) in out.words.iter().zip(&out.origins).enumerate() {
        if index == split {
            inserted = words.len() - split;
        }
        if word & 3 != kind::TEXT {
            pending = false;
            match word & 3 {
                kind::OPEN => {
                    let id = word >> 2;
                    let strings = out.strings.borrow();
                    let html = if id >= tag::INTERNED {
                        strings.get(id)
                    } else {
                        TAGS[id as usize]
                    };
                    let island_code = html
                        .strip_prefix(ISLAND)
                        .is_some_and(|html| html.starts_with("<code"));
                    code.push(
                        code.last() == Some(&true) || html.starts_with("<pre") || island_code,
                    );
                }
                kind::CLOSE => {
                    code.pop();
                }
                _ => {}
            }
            words.push(word);
            origins.push(origin);
            continue;
        }
        let length = (word >> 2) as usize;
        let units = if origin == NOWHERE {
            literal += length;
            &out.text[literal - length..literal]
        } else {
            &source[origin as usize..origin as usize + length]
        };
        // A marker across text tokens (one HAST text node): ponytail, the exact path.
        if pending
            && units
                .first()
                .is_some_and(|&unit| digit(unit) || unit == u16::from(b']'))
        {
            return Err(Fallback);
        }
        let tail = units.iter().rev().take_while(|&&unit| digit(unit)).count();
        pending = units.len() > tail && units[units.len() - tail - 1] == u16::from(b'[');
        let mut found = Vec::new();
        matches(units, |open, close| found.push((open, close)));
        if found.is_empty() {
            words.push(word);
            origins.push(origin);
            continue;
        }
        // ponytail: markers in a code block, or in text that is not the source's.
        if origin == NOWHERE || code.last() == Some(&true) {
            return Err(Fallback);
        }
        let start = origin as usize;
        let mut last = 0;
        for (open, close) in found {
            if open > last {
                words.push(kind::TEXT | ((open - last) as u32) << 2);
                origins.push((start + last) as u32);
            }
            let number = &units[open + 1..close - 1];
            let tail = positions
                .iter()
                .find(|(key, _)| *key == number)
                .map_or(0, |(_, at)| at.partition_point(|&at| at < start + open));
            let before = base.count(number) + tail;
            #[cfg(debug_assertions)]
            {
                // The whole text's count, as the pass once made it on every update.
                let mut every = 0;
                matches(&source[..start + open], |a, b| {
                    every += usize::from(&source[a + 1..b - 1] == number);
                });
                debug_assert_eq!(before, every, "markers before {number:?}");
            }
            let island = if out.options.overrides & overrides::SPAN != 0 {
                "\u{1}"
            } else {
                ""
            };
            let html = format!(
                r#"{island}<span data-citation-id="{}" data-citation-markers-before="{before}" class="citation-marker">"#,
                String::from_utf16_lossy(number)
            );
            let id = out.strings.borrow_mut().id(&html);
            words.push(kind::OPEN | id << 2);
            origins.push(NOWHERE);
            words.push(kind::CLOSE);
            origins.push(NOWHERE);
            last = close;
        }
        if last < units.len() {
            words.push(kind::TEXT | ((units.len() - last) as u32) << 2);
            origins.push((start + last) as u32);
        }
    }
    if split >= out.words.len() {
        inserted = words.len() - out.words.len();
    }
    out.words = words;
    out.origins = origins;
    Ok(inserted)
}
