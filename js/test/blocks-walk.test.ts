// The block split rill-stream takes (`blockCuts`, incremental) against Streamdown's
// `parseMarkdownIntoBlocks` on every text of a few small alphabets, up to a few pieces long,
// healed as a stream's are, in the order a depth-first walk reaches them: each text follows
// an unrelated or longer one, as after an edit or a cut back, which the incremental split
// reuses blocks across.
import assert from "node:assert/strict";
import { test } from "node:test";

const { default: remend } = await import("remend");
const { parseMarkdownIntoBlocks } = await import("streamdown");
const { blockCuts } = await import("../src/blocks.ts");

const ALPHABETS: [name: string, pieces: string[], depth: number][] = [
  ["lists", ["- ", "* ", "1. ", "a", " ", "\n", "  ", "*", "\n\n"], 5],
  ["blocks", ["# ", "> ", "- ", "1. ", "```", "|", "-", "\n", "a", " ", "\n\n"], 4],
  ["definitions", ["[a]", "[a]: /u", "\n\n", "x", "\n", "> ", "- "], 5],
];

const cutsOf = (blocks: string[]): number[] => {
  const cuts = [0];
  let at = 0;
  for (let index = 0; index < blocks.length - 1; index += 1) {
    at += (blocks[index] as string).length;
    cuts.push(at);
  }
  return cuts;
};

for (const [name, pieces, depth] of ALPHABETS) {
  test(`blockCuts is Streamdown's block split on every text of up to ${depth} pieces (${name})`, () => {
    let texts = 0;
    const walk = (prefix: string, left: number) => {
      for (const piece of pieces) {
        const healed = remend(prefix + piece);
        const blocks = parseMarkdownIntoBlocks(healed);
        const got = Array.from(blockCuts(healed));
        // (Blocks that do not make the text, and whole texts, take other answers.)
        if (got[0] === 0 && blocks.join("").length === healed.length) {
          assert.deepEqual(got, blocks.length === 1 ? [0] : cutsOf(blocks), JSON.stringify(healed));
        }
        texts += 1;
        if (left > 1) walk(prefix + piece, left - 1);
      }
    };
    walk("", depth);
    assert.ok(texts > 1000);
  });
}
