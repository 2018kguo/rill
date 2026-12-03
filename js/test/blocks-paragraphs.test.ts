// `lexParagraphs` (js/src/blocks.ts) cuts a text that can only hold paragraphs after each run
// of blank lines instead of lexing it with marked. It must give what Streamdown's
// `parseMarkdownIntoBlocks` gives (the same marked): generated texts built from every line start
// that is, or is next to, one that starts another block, and every prefix of them as a stream.
import assert from "node:assert/strict";
import { test } from "node:test";

const { parseMarkdownIntoBlocks: streamdown } = await import("streamdown");
const { lexParagraphs, parseMarkdownIntoBlocks: rill } = await import("../src/blocks.ts");

/** mulberry32: the same texts every run. */
function random(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Line starts: plain ones, and each one that starts a block or only looks as if it might.
const STARTS = [
  "", "", "", "", "word ", "é ", "“quoted” ", "\\", "!", "&amp; ", "a ", "x",
  "# ", "#", "#hash ", "## ", "> ", ">", "< ", "<div>", "<b>x</b> ", "<!-- ", "[", "[a]: /u ", "[^1]", "[x] ", "![i](/u) ",
  "|", "| a | b |", ":--", ":", "=", "==", "=x ", "- ", "-", "--", "---", "-x ", "- - -", "+ ", "+", "+x ", "* ", "*", "**", "***",
  "*x* ", "**b** ", "* * *", "_", "__", "___", "_x_ ", "__b__ ", "1. ", "1) ", "12.", "123456789. ", "1234567890. ", "1", "1x ",
  "2024 was ", "0. ", "`", "``", "```", "```js ", "`a` ", "~", "~~", "~~~", "~~a~~ ", "    ", "   ", "  ", " ", "\t", "\tx ",
  "    x ", "   x ", "$", "$$", "$x$ ", "  - ", "  1. ", "  # ", "   > ",
];
const WORDS = ["the", "supplier", "audit", "passed", "-", "=", "*", "_", "`", "~", "|", ":", "<", ">", "[", "]", "$", "#", "1.", "é", "x"];
const BLANKS = ["", "", "", " ", "  ", "\t", " \t", "    "];

const PLAIN = 12; // How many of STARTS are plain.

function text(next: () => number): string {
  let out = "";
  // Half the texts are plain but for a line now and then, so that the fast path is taken often.
  const odd = next() < 0.5 ? 0.08 : 0.5;
  for (let line = 0, lines = 1 + Math.floor(next() * 8); line < lines; line += 1) {
    out += STARTS[next() < odd ? Math.floor(next() * STARTS.length) : Math.floor(next() * PLAIN)];
    for (let word = 0, words = Math.floor(next() * 5); word < words; word += 1) {
      out += WORDS[Math.floor(next() * WORDS.length)] + (next() < 0.7 ? " " : "");
    }
    out += "\n";
    // Blank lines of several kinds, now and then.
    while (next() < 0.35) out += BLANKS[Math.floor(next() * BLANKS.length)] + "\n";
  }
  return next() < 0.4 ? out.replace(/\n+$/, "") : out;
}

test("lexParagraphs gives Streamdown's blocks wherever it answers, and answers often", () => {
  const next = random(Number(process.env.PARA_SEED ?? 7));
  let answered = 0;
  const docs = Number(process.env.PARA_DOCS ?? 20000);
  for (let doc = 0; doc < docs; doc += 1) {
    const source = text(next);
    const lexed = lexParagraphs(source);
    if (lexed === null) continue;
    answered += 1;
    const want = streamdown(source);
    assert.deepEqual(lexed.blocks, want, JSON.stringify(source));
    assert.ok(lexed.definitions.every((defined) => !defined), JSON.stringify(source));
    assert.equal(lexed.blocks.join(""), source);
  }
  assert.ok(answered > docs * 0.1, `${answered} of ${docs} answered`);
});

test("every prefix of a stream of such texts is Streamdown's blocks", () => {
  const next = random(Number(process.env.PARA_SEED ?? 7) + 1);
  const docs = Number(process.env.PARA_DOCS ?? 20000) / 10;
  for (let doc = 0; doc < docs; doc += 1) {
    const source = text(next);
    rill("unrelated"); // A new message: nothing is kept from the last one.
    for (let end = 1; end <= source.length; end += 1 + Math.floor(next() * 4)) {
      const prefix = source.slice(0, end);
      assert.deepEqual(rill(prefix), streamdown(prefix), JSON.stringify(prefix));
    }
  }
});
