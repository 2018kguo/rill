# Working on rill

## Try it

```sh
npm install
npm run demo          # http://localhost:4173: edit Markdown, compare both, replay a stream
```

The demo builds the WebAssembly, so it needs Rust with the `wasm32-unknown-unknown`
target and `cargo install wasm-bindgen-cli --version 0.2.129`.

## Benchmarks

```sh
npm run bench          # the browser benchmark behind benchmarks.md
npm run bench:bytes    # what each page downloads
npm run bench:native   # rill natively, no browser
node conformance/bench-js.mjs   # the Markdown pipeline alone, in Node
```

[benchmarks.md](benchmarks.md) explains what each one measures. The browser numbers come
from `bench/browser`: a chat page built once with each engine, traced in Chromium on a
phone-sized screen with the CPU throttled 10×. Its README has a script per scenario and
the check that both engines' final HTML is byte-identical.

## Tests

```sh
cd js && npm test          # node --test, one process per file: what CI runs
cd js && bun test          # faster; one process for all files
```

Run the tests both ways before you change anything that reads Streamdown's dependencies:
Bun shares one process between files, so it can hide a test that forgot to load the
drop-in, and four tests (the too-long fallback, a fence beside components, and two of the
exhaustive block checks) fail under Bun and pass under Node. To see what a fresh install
does, copy the repository's layout (`package.json`, `js/`, `conformance/`,
`examples/custom-build`, `bench/browser/stage`) and run `npm install --no-package-lock`
there; CI does this in the `latest-dependencies` job. A probe script must live inside the
repository or the copy: one in a scratch directory resolves Bun's global cache, which
holds the newest versions, and tests nothing you meant it to.

## Repository layout

- `crates/rill-cmark`: the parser, a fork of pulldown-cmark 0.13.4. Every change from
  upstream is marked with a `rill:` comment.
- `crates/rill`: everything after parsing. `mdast.rs` is the syntax tree; `hast.rs` the
  HTML tree with sanitizing, link hardening and plugins; `autolink.rs` finds bare URLs;
  `markup.rs` writes Streamdown's DOM as HTML for the drop-in; `wasm` is what the
  JavaScript package calls.
- `crates/rill-remend`: the streaming repair (a port of remend 1.4.0). `rill-url` and
  `rill-unicode` are the URL checks and Unicode tables the others share.
- `crates/rill-stream`: the streaming renderer, a second WebAssembly module (see
  [design-stream.md](design-stream.md)): a session that keeps a message's text and turns
  each update into DOM edits. `scripts/build-stream-wasm.sh` builds a copy for the
  Node tests (`js/stream-wasm`, not tracked); rebuild it after changing the crate, or the
  differential tests run the old code.
- `js/`: the `@2018kguo/rill` npm package: the drop-in component, the WebAssembly loader,
  the decoder for what the WebAssembly returns, the Streamdown plugins and the React hook,
  with tests against Streamdown's own pipeline. The streaming side is `stream.ts` (loading
  and the session), `stream-root.ts` (the React hook), `stream-view.ts`, `stream-dom.ts`
  and `stream-islands.ts` (loaded on first use), `blocks.ts` (the block split, on the
  page's `marked`) and `compat.ts` and `compat-detect.ts` (following the page's dependency
  versions).
- `conformance/`: the checks against Streamdown (trees, DOM, server rendering, buttons and
  menus, remend) and the tools for looking at one document.
- `bench/browser`: the trace-based browser benchmark behind [benchmarks.md](benchmarks.md).
- `bench/ai-chatbot`: Vercel's ai-chatbot template, built with each engine and traced.
- `demo/`: the demo page; `demo/perf` is an older main-thread benchmark.
- `examples/`: one app per bundler, checked in CI, and `custom-build`, a complete
  [custom build](customizing.md).
