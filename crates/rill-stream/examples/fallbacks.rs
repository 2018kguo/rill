//! `cargo run --release -p rill-stream --example fallbacks -- FILE [CHUNK]`: streams FILE and, at each
//! fallback, prints the text around it and restarts a session at the next blank line.
fn main() {
    let mut args = std::env::args().skip(1);
    let source = std::fs::read_to_string(args.next().expect("file")).unwrap();
    let chunk: usize = args.next().map_or(256, |c| c.parse().unwrap());
    let (mut session, mut start, mut end, mut count) = (rill_stream::Session::default(), 0, 0, 0);
    while end < source.len() {
        end = (end + chunk).min(source.len());
        while !source.is_char_boundary(end) {
            end += 1;
        }
        if session.update(&source[start..end], start == 0) == rill_stream::Outcome::Fallback {
            count += 1;
            println!("fallback {count} at {end}");
            session = rill_stream::Session::default();
            end = source[end..]
                .find("\n\n")
                .map_or(source.len(), |at| end + at + 2);
            while !source.is_char_boundary(end) {
                end += 1;
            }
            start = end;
        }
    }
    println!("{count} fallbacks");
}
