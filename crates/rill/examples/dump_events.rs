//! rill-cmark's events with their ranges for each argument (`\n` escapes allowed).
fn main() {
    let syntax = rill::Options::default().syntax();
    for text in std::env::args().skip(1) {
        let text = text.replace("\\n", "\n");
        for (event, range) in
            rill_cmark::Parser::with_footnotes(&text, syntax, Default::default()).into_offset_iter()
        {
            println!("{range:?} {event:?}");
        }
    }
}
