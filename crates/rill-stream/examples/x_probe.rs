// Finds what makes rill-stream fall back: smallest failing line prefix, repeatedly
// cutting the offending paragraph (to the next blank line) out.
fn ok(text: &str) -> bool {
    let mut h = String::new();
    rill_stream::render(text, &mut h).is_ok()
}
fn main() {
    let path = std::env::args().nth(1).unwrap();
    let mut text = std::fs::read_to_string(path).unwrap();
    for _ in 0..40 {
        if ok(&text) {
            println!("OK now");
            return;
        }
        let lines: Vec<usize> = std::iter::once(0)
            .chain(text.match_indices('\n').map(|(i, _)| i + 1))
            .collect();
        let (mut lo, mut hi) = (0, lines.len() - 1); // prefix to lines[hi] fails?
        if ok(&text[..lines[hi]]) {
            hi = lines.len();
        }
        while lo + 1 < hi {
            let mid = (lo + hi) / 2;
            let end = if mid == lines.len() {
                text.len()
            } else {
                lines[mid]
            };
            if ok(&text[..end]) { lo = mid } else { hi = mid }
        }
        let bad_line_start = lines[lo];
        let start = text[..bad_line_start]
            .rfind("\n\n")
            .map(|i| i + 2)
            .unwrap_or(0);
        let end = text[bad_line_start..]
            .find("\n\n")
            .map(|i| bad_line_start + i + 2)
            .unwrap_or(text.len());
        println!("--- {:?}", &text[start..end.min(start + 300)]);
        text.replace_range(start..end, "");
    }
}
