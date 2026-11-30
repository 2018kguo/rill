//! MiB/s of the event stream over files: cargo run --release --example throughput FILES
fn main() {
    for path in std::env::args().skip(1) {
        let text = std::fs::read_to_string(&path).unwrap();
        let rounds = (200_000_000 / text.len().max(1)).clamp(3, 2000);
        let start = std::time::Instant::now();
        let mut events = 0usize;
        for _ in 0..rounds {
            events += rill_cmark::Parser::new(&text).into_offset_iter().count();
        }
        let secs = start.elapsed().as_secs_f64();
        println!(
            "{:24} {:7.1} MiB/s  {} events",
            path.rsplit('/').next().unwrap(),
            (text.len() * rounds) as f64 / secs / 1048576.0,
            events / rounds
        );
    }
}
