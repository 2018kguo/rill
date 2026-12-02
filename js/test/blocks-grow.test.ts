// An update that only grows the last line of a long line does not lex the open block again
// (`growLastLine`), and the split it gives is Streamdown's: random documents of long lines
// stream in small pieces, each healed as a stream's are, against `parseMarkdownIntoBlocks`.
import assert from "node:assert/strict";
import { test } from "node:test";

const { default: remend } = await import("remend");
const { parseMarkdownIntoBlocks } = await import("streamdown");
const { Tokenizer } = await import("marked");
const { blockCuts, parseMarkdownIntoBlocks: rillBlocks } = await import("../src/blocks.ts");

const cutsOf = (blocks: string[]): number[] => {
  const cuts = [0];
  let at = 0;
  for (let index = 0; index < blocks.length - 1; index += 1) {
    at += (blocks[index] as string).length;
    cuts.push(at);
  }
  return cuts;
};

/** mulberry32: the same documents every run. */
function random(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const STARTS = ["", "", "", "# ", "> ", "- ", "* ", "1. ", "   ", "    ", "```", "```ts ", "~~~", "<div>", "<b>", "|", "---", "***", "[a]: /u ", "$$",
  "1234567. ", "   12. ", "  #  ", "   ```", "  ~~~~ ", "- [ ] ", "+ ", "1) ", "123456789. ", "  >  ", "\t- ", "[a very long definition label here ", "-".repeat(30), "= ".repeat(14), "| --- | --- | --- | --- | ", "*".repeat(26), "_ ".repeat(13), "- ".repeat(13), "`".repeat(30), "~".repeat(30), "``` ".repeat(8), "<div class=\"abcdefghijklmnopqrstuvwxyz\" "];
const WORDS = ["the", "supplier", "audit", "passed", "|", "-", "=", "`", "*", "_", "~", "<", ">", "[", "]", "$", "#", "1.", "x", "é", "  ", "\t", " \t", "\t ", ":", "]:", "x]", "/u", "> ", "<!--", "-->", "$$"];

function document(next: () => number): string {
  let text = "";
  for (let line = 0; line < 1 + Math.floor(next() * 6); line += 1) {
    text += STARTS[Math.floor(next() * STARTS.length)];
    for (let word = 0; word < 4 + Math.floor(next() * 14); word += 1) {
      text += WORDS[Math.floor(next() * WORDS.length)] + (next() < 0.7 ? " " : "");
    }
    text += next() < 0.3 ? "\n\n" : "\n";
  }
  return text.replace(/\n$/, next() < 0.5 ? "" : "\n");
}

test("a growing long line gives Streamdown's block split at every update", () => {
  const next = random(Number(process.env.GROW_SEED ?? 7));
  let updates = 0;
  for (let doc = 0; doc < Number(process.env.GROW_DOCS ?? 2000); doc += 1) {
    const text = document(next);
    // The text as it arrives, and healed as a stream's are (healing settles trailing spaces).
    for (const heal of [(s: string) => s, remend]) {
      blockCuts("unrelated"); // A new message: nothing is kept from the last one.
      let before = "";
      // A stream mostly grows; now and then it is cut back, as an edit or a regenerated answer.
      for (let end = 1; end <= text.length; end += 1 + Math.floor(next() * 5)) {
        if (next() < 0.05) end = Math.max(1, end - 1 - Math.floor(next() * 30));
        const healed = heal(text.slice(0, end));
        const blocks = parseMarkdownIntoBlocks(healed);
        const where = JSON.stringify({ before, healed });
        // The blocks themselves are Streamdown's, string for string (marked rewrites some ends,
        // such as a list's trailing space, and Streamdown's blocks keep that).
        assert.deepEqual(rillBlocks(healed), blocks, where);
        const got = Array.from(blockCuts(healed));
        // A text rill keeps whole (footnotes, link definitions) is one block in Streamdown too.
        if (got[0] === 1 || got[0] === 3) assert.equal(blocks.length, 1, where);
        // Cuts are offsets into the text, given when the blocks make up its length.
        if (got[0] === 0) {
          assert.equal(blocks.join("").length, healed.length, where);
          assert.deepEqual(got, blocks.length === 1 ? [0] : cutsOf(blocks), where);
        }
        before = healed;
        updates += 1;
      }
    }
  }
  assert.ok(updates > 10000);
});

test("an update that only grows a long line lexes no setext heading again", () => {
  const original = Tokenizer.prototype.lheading;
  let calls = 0;
  Tokenizer.prototype.lheading = function (this: unknown, src: string) {
    calls += 1;
    return original.call(this, src);
  };
  try {
    const paragraph = "A long paragraph of plain words that keeps growing ".repeat(40);
    blockCuts("unrelated");
    for (let end = 30; end <= paragraph.length; end += 7) blockCuts(paragraph.slice(0, end));
    const updates = Math.floor((paragraph.length - 30) / 7);
    // The first updates lex (the line is not yet settled); none of the rest does.
    assert.ok(calls < updates / 10, `${calls} lexings in ${updates} updates`);
  } finally {
    Tokenizer.prototype.lheading = original;
  }
});

test("warming the block split leaves what the splitter remembers as it was", async () => {
  const { warmBlocks, splitDefinitionBlock } = await import("../src/blocks.ts");
  // A text with a link definition is one block whose pieces the splitter keeps for the next call.
  const text = "A paragraph.\n\n[a]: /u\n\nAnother one, [a].\n";
  assert.deepEqual(Array.from(blockCuts(text)), [3]);
  const pieces = splitDefinitionBlock(text);
  assert.ok(pieces && pieces.length > 1);
  warmBlocks(); // (Its own text holds a definition too.)
  assert.deepEqual(splitDefinitionBlock(text), pieces);
});
