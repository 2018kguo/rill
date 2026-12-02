# Benchmarks

Numbers are against Streamdown 2.7.1, with byte-identical final HTML on both sides. Each
section says which rill it was measured on. The raw results, with the machine and versions
they came from, are in [`bench/results/`](../bench/results), one folder per version. Each
section ends with the command that reproduces it.

## In the browser

Measured on rill 0.5.3. A chat page (production React, Tailwind, Streamdown's `code`
plugin) built once with Streamdown and once with rill's drop-in, loaded in Chromium with a
phone-sized screen (412×915 at 2.625×) and the CPU throttled 10× (about a budget Android
phone). Each number is the median of 15 runs per engine after 2 warm-ups, alternating
engines run by run. The brackets are 95% confidence intervals on the ratio (bootstrapped:
resampled from the runs to see how much the ratio could move). Where a cell has two
values, the first is Streamdown's.

| Scenario | Finished sooner | Less JS execution time | Long-frame blocking | JS heap after |
|---|---:|---:|---:|---:|
| Open a chat of 18 long answers (231 KB: code, tables, lists) | 4.7× [4.2–5.0] | 6.8× [6.2–7.3] | 5.6 s to 1.2 s | 41.9 to 14.5 MB |
| Open a code-heavy chat (18 answers, four languages of code) | 7.3× [6.5–8.7] | 10.4× [8.8–12.5] | 4.7 s to 0.6 s | 41.8 to 9.7 MB |
| Stream the 118-element periodic table as one table | 4.0× [3.9–4.1] | 17.0× [15.0–24.1] | 13.4 s to 29 ms | 12.4 to 9.0 MB |
| Stream the Rust Book's ownership chapter (56 KB) | 4.9× [4.9–5.1] | 21.3× [17.9–22.1] | 111 s to 65 ms | 20.5 to 12.2 MB |

Two more scenarios from the 0.4.0 table were not run again: the same chapter below the 18
answers (4.2× sooner, 9.0× less JS execution time) and the chapter at a realistic 2,400
characters a second (stream-bound, 1.8× less JS execution time). Their numbers are in
[`bench/results/0.4.0/`](../bench/results/0.4.0).

How to read it:

- **Finished sooner** is wall time from the start of the scenario to the last change on
  screen. Streaming scenarios feed the text as fast as each engine can take it, 24
  characters a frame.
- **JS execution time** is time spent running JavaScript on the main thread, the thread
  that also handles input and drawing, with garbage collection included. Layout and
  paint are the same on both sides (the DOM is the same), so this is the part rill
  changes.
- **Long-frame blocking** is the time the main thread was busy past 50 ms in a frame,
  from the browser's Long Animation Frames entries: how much a user would feel as
  stutter or delayed input.
- **JS heap after** is the main thread's heap after a full garbage collection, once the
  scenario has settled.

Streaming the chapter, Streamdown dropped 80% of frames and rill 2%.

```sh
npm run bench                         # all four, as above (15 runs each)
cd bench/browser && npm run domcheck -- hist-distinct   # the final HTML, byte for byte
```

## What a page loads

The same chat page's JavaScript fetched on load, gzipped (rill 0.5.3):

| Page | JavaScript |
|---|---:|
| Streamdown with `@streamdown/code` | 428.5 KiB |
| rill with `@streamdown/code` | 495.1 KiB |
| rill with `@2018kguo/rill/code` | 434.5 KiB |

rill's WebAssembly (339.6 KiB gzipped, rill and its highlighter) loads alongside without
blocking: until it arrives, Streamdown renders the page as before. The streaming module
is 68 KiB of that, and the light entry (`@2018kguo/rill/stream`) loads it with about 25 KB
more JavaScript and nothing of Streamdown's until a message needs it.

```sh
npm run bench:bytes                   # totals, and where each page's JavaScript comes from
```

## The Markdown pipeline alone

What a page pays per render (rill 0.5.3), without React or the DOM: Streamdown's JavaScript pipeline
(remark, rehype, sanitize, harden, Streamdown's plugins) against rill's package
(WebAssembly, decoding, and whatever JavaScript a document still needs), in Node 24 on
the same machine.

| Document | Streamdown | rill | Faster |
|---|---:|---:|---:|
| A 2 KB answer, Markdown only | 2.83 ms | 0.12 ms | 23× |
| A 96 KB answer, Markdown only | 170 ms | 6.46 ms | 26× |
| A 97 KB answer with math (KaTeX still runs in JavaScript) | 193 ms | 10.4 ms | 19× |
| A 97 KB answer with raw HTML (the HTML5 parser still runs in JavaScript) | 160 ms | 42.2 ms | 3.8× |
| A 7 KB answer streamed, all 293 renders | 1,122 ms | 65.9 ms | 17× |

Natively, rill turns the 97 KB benchmark document into its HTML tree in about 2.5 to 3.5 ms,
and into Streamdown's DOM markup in about 3.6 to 4.2 ms (the range is a quiet machine and a
busy one, and 0.5.3 matches 0.4.3 run back to back); `npm run bench:native` prints your
machine's.

```sh
node conformance/bench-js.mjs         # the table (npm run wasm first)
npm run bench:native                  # rill natively
```

## In a real app: Vercel's ai-chatbot

Measured on rill 0.4.0; not run again for 0.5.3.

[vercel/ai-chatbot](https://github.com/vercel/ai-chatbot) (Next.js 16, React 19,
Streamdown with its `cjk`, `code`, `math` and `mermaid` plugins), built for production
twice: as it is, and with rill's import changed in the two files that render Markdown.
Both use the template's mock model, so the answers are the same every run. Measured on
October 26 2026; medians of 4 interleaved runs per engine, with 95% bootstrap intervals on
the ratios. The final HTML of the answers is identical on both sides.

**Opening a chat of 18 long answers (239 KB)**

| CPU | Done, Streamdown / rill | JS execution time, Streamdown / rill | Stutter, Streamdown / rill | Memory, Streamdown / rill |
|---|---:|---:|---:|---:|
| 4× | 3.18 s / 1.67 s (1.9× [1.5–2.8]) | 2.90 s / 1.30 s (2.2× [1.7–3.5]) | 2.31 s / 1.06 s | 49.1 / 23.0 MB |
| 10× | 12.16 s / 3.93 s (3.1× [2.5–3.9]) | 11.26 s / 3.06 s (3.7× [2.9–4.6]) | 10.62 s / 2.94 s | 49.0 / 22.1 MB |

**Streaming an 8 KB answer at 2,400 characters a second** (five code blocks, three tables,
a 30-item list)

| CPU | Done, Streamdown / rill | JS execution time, Streamdown / rill | Stutter, Streamdown / rill | Memory, Streamdown / rill |
|---|---:|---:|---:|---:|
| 4× | 4.07 s / 4.13 s (paced by the stream) | 3.54 s / 2.50 s (1.4× [1.3–1.5]) | 746 ms / 20 ms | 27.5 / 19.0 MB |
| 10× | 10.52 s / 7.04 s (1.5× [1.5–1.5]) | 10.06 s / 6.55 s (1.5× [1.5–1.6]) | 9.26 s / 5.68 s | 26.7 / 18.7 MB |

The time ratios are smaller than on the Markdown-only page above (3.1× against 4.4× to
open the chat, 3.7× against 6.6× less JS execution time) because the app does work of its
own that rill doesn't touch. React also renders the app around the answers (the message
list, the sidebar, the chat state) when the chat opens and again on every streamed
update, and that costs the same with either engine. While streaming at 10×, it is most of
what remains on the rill side.

Memory carries over: opening the chat, rill's heap is 27 MB smaller, about what it saves
on the Markdown-only page (28 MB).

At 4× while streaming, both engines finish when the text does. rill's main thread is
just as busy, but it spends the time drawing: it shows 65% of frames against
Streamdown's 43%, and its frames ran past 50 ms for 20 ms in total instead of 746.

The raw results are in
[`bench/results/0.4.0/ai-chatbot.json`](../bench/results/0.4.0/ai-chatbot.json). Both
builds log React's hydration error #418 when the page loads; it comes from the template
and happens with either engine.

```sh
# see bench/ai-chatbot/README.md: two production builds, a local Postgres, then
node bench/ai-chatbot/bench.mjs --app streamdown=http://localhost:4801 --app rill=http://localhost:4802
```

## How it's measured

- **From the browser, not timers in the page.** Durations come from Chrome traces
  (`@paulirish/trace_engine`) and the browser's Long Animation Frames entries, after
  [js-framework-benchmark](https://github.com/krausest/js-framework-benchmark).
- **Interleaved runs.** Engines alternate run by run in one browser, so a slow moment on
  the machine hits both, after [Tachometer](https://github.com/google/tachometer); each
  ratio comes with a 95% bootstrap interval.
- **The same page on both sides.** Each scenario's final HTML is compared byte for byte
  (`domcheck`), and the conformance suites check every streamed step (see
  [conformance.md](conformance.md)), so the engines are timed doing the same thing.
- **Recorded with their environment.** `bench.mjs` writes the commit, versions, browser,
  OS and CPU next to the numbers.

Limits worth knowing:

- CPU throttling on a desktop (an Apple M5 Pro here) approximates a slow phone; it isn't
  one. The ratios matter more than the absolute times.
- Chromium only, and one machine.
- The scenarios are chat-shaped by design: long answers with code, tables and lists.
  Answers that are mostly raw HTML gain the least (the HTML5 parser still runs in
  JavaScript), as the pipeline table shows.
