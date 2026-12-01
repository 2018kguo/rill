//! A streaming answer: the text arrives a piece at a time and each update renders only
//! what can still change.
//!
//! The text is repaired as Streamdown repairs it (remend, kept incremental). Blocks
//! before the last open one are final: they are rendered once and never again. The
//! rest is rendered on every update (as tokens, see `tokens`) and diffed against what
//! the DOM shows into a short edit program.

use rill_remend::Stream as Remend;

use crate::diff::{Mark, Program, Tokens, diff};
use crate::inline::Inline;
use crate::tokens::Out;
use crate::{Fallback, Split, render_split_at};

#[derive(Default)]
pub struct Session {
    remend: Remend,
    /// The repaired text (remend's, in UTF-16 units) is final and in the DOM up to
    /// `stable`; the rest is rendered on every update.
    stable: usize,
    /// The citation markers in the text before `stable`.
    cites: crate::citations::Base,
    /// The repaired text equals the text as given up to here.
    pub agree: usize,
    /// The repaired text is as it was for the last update up to here.
    unchanged: usize,
    /// The final blocks ended because of what the open tail's first line is: a repair
    /// that changes the text before this reaches into them.
    decides: usize,
    /// This update's rendering: the blocks that became final (before `split`), then the
    /// open ones.
    next: Out,
    split: Split,
    /// The last update's rendering: from `shown_from` on, the open tail as the DOM shows it.
    shown: Out,
    shown_from: Split,
    /// The DOM edit for a `Patch`, from the shown tail to `html`.
    pub program: Program,
    /// Where the next diff may start walking `shown`.
    mark: Mark,
    /// The inline scanner, its buffers kept between updates.
    inline: Inline,
    /// How many root nodes of `addition` became final.
    pub final_nodes: u32,
    /// The last update fell back: the next one starts over.
    failed: bool,
}

/// What an update did.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// Append `addition`, then replace the pending nodes with `pending`.
    Patch = 0,
    /// Replace everything with `addition` then `pending`.
    Reset = 1,
    /// The text needs the exact path.
    Fallback = 2,
}

impl Session {
    /// Renders the text so far plus `appended` (with `reset`, `appended` is the whole text).
    /// Streamdown's props the DOM depends on (before the first update).
    pub fn options(&self) -> crate::tokens::Options {
        self.next.options
    }

    /// See [`crate::tokens::Out::href`].
    pub fn set_href(&mut self, href: crate::tokens::Href) {
        self.next.href = Some(href.clone());
        self.shown.href = Some(href);
    }

    /// See [`crate::tokens::Out::splitter`].
    pub fn set_splitter(&mut self, splitter: crate::tokens::Splitter) {
        self.next.splitter = Some(splitter.clone());
        self.shown.splitter = Some(splitter);
    }

    pub fn set_options(&mut self, options: crate::tokens::Options) {
        self.next.options = options;
        self.shown.options = options;
    }

    pub fn update(&mut self, appended: &str, reset: bool) -> Outcome {
        let (keep, ()) = self.remend.heal_with(appended, reset, |_, _| ());
        self.after_heal(keep, reset)
    }

    /// [`Session::update`] for text in UTF-16 units (as JavaScript holds it).
    pub fn update_units(&mut self, appended: &[u16], reset: bool) -> Outcome {
        let (keep, ()) = self.remend.heal_units_with(appended, reset, |_, _| ());
        self.after_heal(keep, reset)
    }

    fn after_heal(&mut self, keep: usize, reset: bool) -> Outcome {
        // After a fallback, remend's state still holds: only the rendering starts over.
        let fresh = reset || self.failed;
        self.failed = false;
        if reset {
            self.next.options.whole = false;
            self.shown.options.whole = false;
        }
        let mut outcome = if fresh {
            Outcome::Reset
        } else {
            Outcome::Patch
        };
        if fresh || keep < self.stable || keep < self.decides {
            // A new text, or a repair reaching back into final blocks: render it all.
            self.stable = 0;
            outcome = Outcome::Reset;
        }
        // A lone surrogate takes the exact path.
        let (healed, input) = (self.remend.healed(), self.remend.input());
        // The repair keeps `..keep` of the last repaired text, and the text only grows.
        let limit = healed.len().min(input.len());
        let mut agree = if outcome == Outcome::Reset {
            0
        } else {
            self.agree.min(keep)
        };
        while agree < limit && healed[agree] == input[agree] {
            agree += 1;
        }
        self.agree = agree;
        self.unchanged = if outcome == Outcome::Reset { 0 } else { keep };
        let checked = &healed[if outcome == Outcome::Reset { 0 } else { keep }..];
        let surrogates = checked
            .iter()
            .fold(false, |any, &unit| any | (unit & 0xF800 == 0xD800));
        if surrogates && char::decode_utf16(checked.iter().copied()).any(|c| c.is_err()) {
            self.failed = true;
            return Outcome::Fallback;
        }
        let setup = self.next.options.setup;
        // (From the unit before: a pair may straddle the chunks.)
        let from = if outcome == Outcome::Reset {
            0
        } else {
            keep.saturating_sub(1)
        };
        if setup & (crate::tokens::setup::MATH | crate::tokens::setup::CJK) != 0
            && exact_only(&self.remend.healed()[from..], setup)
        {
            self.failed = true;
            return Outcome::Fallback;
        }
        let mut rendered = self.render_tail();
        if rendered.is_ok() && self.next.flipped {
            // The text became one block, or stopped being one: render it all again.
            self.next.flipped = false;
            self.shown.options.whole = self.next.options.whole;
            if outcome != Outcome::Reset || self.split.source > 0 || self.stable > 0 {
                self.stable = 0;
                self.unchanged = 0;
                outcome = Outcome::Reset;
                rendered = self.render_tail();
            }
        }
        match rendered {
            Ok(()) => {
                self.program.clear();
                if outcome == Outcome::Patch {
                    let old = Tokens {
                        words: &self.shown.words[self.shown_from.words..],
                        text: &self.shown.text[self.shown_from.text..],
                        origins: &self.shown.origins[self.shown_from.words..],
                        source: self.remend.input(),
                    };
                    let new = Tokens {
                        words: &self.next.words,
                        text: &self.next.text,
                        origins: &self.next.origins,
                        source: self.remend.input(),
                    };
                    let strings = self.shown.strings.borrow();
                    let island = |id: u32| {
                        id >= crate::tokens::tag::INTERNED
                            && strings.list[(id - crate::tokens::tag::INTERNED) as usize]
                                .starts_with(crate::tokens::ISLAND)
                    };
                    diff(old, new, &mut self.program, &mut self.mark, island);
                }
                // The mark is in `next`; the next diff starts from `next` after `split`.
                if outcome != Outcome::Patch || self.split.words != 0 {
                    self.mark.clear();
                }
                std::mem::swap(&mut self.shown, &mut self.next);
                self.shown_from = self.split;
                outcome
            }
            Err(Fallback) => {
                self.failed = true;
                Outcome::Fallback
            }
        }
    }

    /// Whether the repair changed the text (Streamdown's static mode renders it unrepaired).
    pub fn repaired(&self) -> bool {
        self.remend.healed() != self.remend.input()
    }

    /// Whether the text renders as one block (as Streamdown's static mode renders it).
    pub fn whole(&self) -> bool {
        self.shown.options.whole
    }

    /// The last update's rendering (the edit program's positions are in it).
    pub fn rendering(&self) -> &Out {
        &self.shown
    }

    /// The last update's HTML (the blocks that became final, then the open ones).
    pub fn html(&self) -> String {
        let mut html = String::new();
        let shown = &self.shown;
        let strings = shown.strings.borrow();
        crate::tokens::to_html(
            &shown.words,
            &shown.text,
            &shown.origins,
            self.remend.input(),
            &strings,
            &mut html,
        );
        html
    }

    /// The interned strings.
    pub fn strings(&self) -> std::cell::Ref<'_, crate::tokens::Strings> {
        self.shown.strings.borrow()
    }

    fn render_tail(&mut self) -> crate::Result {
        self.next.clear();
        // Both renderings name the same strings.
        if !std::rc::Rc::ptr_eq(&self.next.strings, &self.shown.strings) {
            self.next.strings = self.shown.strings.clone();
        }
        // What comes before the last block is final.
        let split = render_split_at(
            &self.remend.healed()[self.stable..],
            self.stable,
            self.unchanged,
            self.agree,
            &mut self.next,
            &mut self.inline,
        )?;
        let mut split = split;
        if self.next.options.setup & crate::tokens::setup::CITATIONS != 0 {
            split.words += crate::citations::split(
                &mut self.next,
                self.remend.healed(),
                split.words,
                &mut self.cites,
                self.stable,
            )?;
        }
        self.final_nodes = split.nodes;
        if split.source > 0 || self.stable == 0 {
            self.decides = if split.decides > 0 {
                self.stable + split.decides
            } else {
                0
            };
        }
        self.split = split;
        self.stable += split.source;
        Ok(())
    }
}

/// What a page's own pipeline renders that the stream does not: `$$` math, and CJK
/// beside an emphasis marker (remark-cjk-friendly's flanking rules).
fn exact_only(text: &[u16], setup: u8) -> bool {
    let cjk = |unit: u16| matches!(unit, 0x2E80..=0x9FFF | 0xAC00..=0xD7AF | 0xF900..=0xFAFF | 0xFE30..=0xFE4F | 0xFF00..=0xFFEF);
    text.windows(2).any(|pair| {
        (setup & crate::tokens::setup::MATH != 0 && pair == [0x24, 0x24])
            || (setup & crate::tokens::setup::CJK != 0
                && ((matches!(pair[0], 0x2A | 0x5F | 0x7E) && cjk(pair[1]))
                    || (cjk(pair[0]) && matches!(pair[1], 0x2A | 0x5F | 0x7E))))
    })
}

#[cfg(test)]
mod tests {
    /// After every chunk, the session's HTML is the whole repaired text rendered from
    /// scratch: what each update keeps (final blocks, the inline resume point) is what
    /// rendering again would make. Random texts dense in what the renderer handles.
    /// `STREAM_REPLAY=<json text> STREAM_ENDS=7,20`: each update's HTML, and the whole.
    #[test]
    fn replay() {
        let (Ok(text), Ok(ends)) = (std::env::var("STREAM_REPLAY"), std::env::var("STREAM_ENDS"))
        else {
            return;
        };
        let text: String = text.replace("\\n", "\n");
        let mut session = super::Session::default();
        let mut start = 0;
        for end in ends.split(',').map(|e| e.parse::<usize>().unwrap()) {
            let outcome = session.update(&text[start..end], start == 0);
            let healed = String::from_utf16(session.remend.healed()).unwrap();
            let mut whole = String::new();
            let _ = crate::render(&healed, &mut whole);
            println!(
                "{end} {outcome:?} stable={} healed={healed:?}\n  session: {}\n  whole:   {whole}",
                session.stable,
                session.html()
            );
            let r = session.rendering();
            let literal: usize = r
                .words
                .iter()
                .zip(&r.origins)
                .filter(|(w, o)| *w & 3 == 3 && **o == crate::tokens::NOWHERE)
                .map(|(w, _)| (*w >> 2) as usize)
                .sum();
            println!(
                "  literal units {literal} text {} words {:?} origins {:?}",
                r.text.len(),
                r.words.iter().map(|w| (w & 3, w >> 2)).collect::<Vec<_>>(),
                r.origins
            );
            start = end;
        }
    }

    /// With citations on, each marker's count of earlier markers (kept across updates for
    /// the final text) is the whole text's: `citations::split` checks it in debug builds.
    #[test]
    fn citation_counts_stay_whole_text_counts() {
        const PIECES: [&str; 20] = [
            "[1]", "[2]", "[12]", "[1] ", "[", "]", "1", "a ", "word", "\n", "\n\n", "> ", "- ",
            "# ", "**", "`", "[1][2]", "\n\n[1]", "https://", "é",
        ];
        let mut seed = 0x1234_5678_9abc_def1u64;
        let mut next = |bound: usize| {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            (seed % bound as u64) as usize
        };
        for _ in 0..3000 {
            let mut text = String::new();
            for _ in 0..next(60) {
                text.push_str(PIECES[next(PIECES.len())]);
            }
            let mut session = super::Session::default();
            let mut options = session.options();
            options.setup = crate::tokens::setup::CITATIONS;
            session.set_options(options);
            let mut start = 0;
            while start < text.len() {
                let mut end = (start + 1 + next(12)).min(text.len());
                while !text.is_char_boundary(end) {
                    end += 1;
                }
                session.update(&text[start..end], start == 0);
                start = end;
            }
        }
    }

    #[test]
    fn streaming_render_is_whole_text_render() {
        const PIECES: [&str; 77] = [
            "https://",
            "@",
            ".co",
            "~",
            "~~",
            "- [x] ",
            "    ",
            "a",
            "b",
            "word",
            " ",
            " ",
            "  ",
            "\n",
            "\n\n",
            "*",
            "**",
            "***",
            "_",
            "__",
            "`",
            "``",
            "\\",
            "&",
            "<",
            "é",
            "😀",
            "# ",
            "- ",
            "1. ",
            "---",
            "x.",
            ":",
            "  \n",
            "www.",
            "=",
            "\\*",
            "[",
            "]",
            "(",
            ")",
            "](",
            "[x](/u)",
            "<a:b>",
            "&amp;",
            "&#",
            ";",
            "](javascript:x)",
            "\"t\"",
            "> ",
            "\n> ",
            ">",
            "\n  ",
            "\n    ",
            "  - ",
            "\n- ",
            "\n\n  ",
            "```",
            "\n```\n",
            "~~~",
            "```js\n",
            "  ```",
            "| ",
            "\n\n",
            "|",
            "--",
            ":",
            "\n|--|\n",
            "| a |",
            "[^a]",
            "\n[^a]: ",
            "[c]",
            "\n[c]: /u",
            "[c][]",
            "<br>",
            "<BR />",
            "<b",
        ];
        let mut seed =
            std::env::var("STREAM_SEED").map_or(0x9e37_79b9_7f4a_7c15u64, |s| s.parse().unwrap());
        let mut next = |bound: usize| {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            (seed % bound as u64) as usize
        };
        let rounds = std::env::var("STREAM_ROUNDS").map_or(3000, |n| n.parse().unwrap());
        for _ in 0..rounds {
            let mut text = String::new();
            for _ in 0..next(60) {
                text.push_str(PIECES[next(PIECES.len())]);
            }
            let mut session = super::Session::default();
            // The blocks earlier updates made final, as the DOM keeps them.
            let mut kept = String::new();
            let mut start = 0;
            let mut ends = Vec::new();
            while start < text.len() {
                let mut end = (start + 1 + next(16)).min(text.len());
                while !text.is_char_boundary(end) {
                    end += 1;
                }
                ends.push(end);
                let outcome = session.update(&text[start..end], start == 0);
                if outcome == super::Outcome::Reset {
                    kept.clear();
                }
                if outcome != super::Outcome::Fallback {
                    let (shown, split) = (&session.shown, session.shown_from);
                    let input = session.remend.input();
                    let strings = shown.strings.borrow();
                    let (words, origins) =
                        (&shown.words[..split.words], &shown.origins[..split.words]);
                    crate::tokens::to_html(
                        words,
                        &shown.text[..split.text],
                        origins,
                        input,
                        &strings,
                        &mut kept,
                    );
                    let mut now = kept.clone();
                    let (words, origins) =
                        (&shown.words[split.words..], &shown.origins[split.words..]);
                    crate::tokens::to_html(
                        words,
                        &shown.text[split.text..],
                        origins,
                        input,
                        &strings,
                        &mut now,
                    );
                    let healed =
                        String::from_utf16(session.remend.healed()).expect("no lone surrogates");
                    let mut whole = String::new();
                    if crate::render(&healed, &mut whole).is_ok() && now != whole {
                        let at = now
                            .bytes()
                            .zip(whole.bytes())
                            .take_while(|(a, b)| a == b)
                            .count();
                        let at = (at.saturating_sub(80)..=at)
                            .rev()
                            .find(|&at| now.is_char_boundary(at) && whole.is_char_boundary(at))
                            .unwrap_or(0);
                        panic!(
                            "{:?} (updates ending at {ends:?})\n  streamed: …{}\n  whole:    …{}",
                            &text[..end],
                            &now[at..],
                            &whole[at..]
                        );
                    }
                }
                start = end;
            }
        }
    }
}
