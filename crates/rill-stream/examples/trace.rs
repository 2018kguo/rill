//! `cargo run --release -p rill-stream --example trace -- 'TEXT'`: each one-character update's outcome and HTML.
fn main() {
    let text = std::env::args().nth(1).expect("text").replace("\\n", "\n");
    let mut session = rill_stream::Session::default();
    for (index, (at, c)) in text.char_indices().enumerate() {
        let outcome = session.update(&text[at..at + c.len_utf8()], index == 0);
        println!(
            "{:?} {outcome:?} {:?}",
            &text[..at + c.len_utf8()],
            session.html()
        );
    }
}
