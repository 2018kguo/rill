// Streamdown 2.7.1's `parseMarkdownIntoBlocks` (lib/parse-blocks.tsx; Apache-2.0,
// Copyright 2023 Vercel, Inc.), the same code on the same `marked`, except for what it
// does to the whole text on every streaming update: its footnote and link-definition
// tests look only at what changed since the last text (a match found before still
// holds while the text keeps it), and it reuses the blocks the last text settled when
// the new one keeps them (Streamdown reuses them only when the text grew by an append,
// but remend's closing markers make a streamed text end differently each time), so an
// update costs what lexing the tail costs. `conformance/blocks.mjs` checks it against
// Streamdown's on streamed prefixes, raw and healed.
import { Lexer, Tokenizer, type Token, type TokensList } from "marked";

import { commonPrefix, Lru } from "./prefix.ts";

const footnoteReferencePattern = /\[\^[\w-]{1,200}\](?!:)/;
const footnoteDefinitionPattern = /\[\^[\w-]{1,200}\]:/;
const openingTagPattern = /<([A-Za-z][\w:-]*)[\s>/]/;
/** The longest footnote match: `[^` + 200 + `]:`, plus one for the lookahead. */
const FOOTNOTE_WINDOW = 205;

const voidElements = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

const openTagPatternCache = new Map<string, RegExp>();
const closeTagPatternCache = new Map<string, RegExp>();

const getOpenTagPattern = (tagName: string): RegExp => {
  const normalizedTag = tagName.toLowerCase();
  const cached = openTagPatternCache.get(normalizedTag);
  if (cached) return cached;
  const pattern = new RegExp(`<${normalizedTag}(?=[\\s>/])[^>]*>`, "gi");
  openTagPatternCache.set(normalizedTag, pattern);
  return pattern;
};

const getCloseTagPattern = (tagName: string): RegExp => {
  const normalizedTag = tagName.toLowerCase();
  const cached = closeTagPatternCache.get(normalizedTag);
  if (cached) return cached;
  const pattern = new RegExp(`</${normalizedTag}(?=[\\s>])[^>]*>`, "gi");
  closeTagPatternCache.set(normalizedTag, pattern);
  return pattern;
};

const countNonSelfClosingOpenTags = (block: string, tagName: string): number => {
  if (voidElements.has(tagName.toLowerCase())) return 0;
  const matches = block.match(getOpenTagPattern(tagName));
  if (!matches) return 0;
  let count = 0;
  for (const match of matches) {
    if (!match.trimEnd().endsWith("/>")) count += 1;
  }
  return count;
};

const countClosingTags = (block: string, tagName: string): number => {
  const matches = block.match(getCloseTagPattern(tagName));
  return matches ? matches.length : 0;
};

const countDoubleDollars = (str: string): number => {
  let count = 0;
  for (let i = 0; i < str.length - 1; i += 1) {
    if (str[i] === "$" && str[i + 1] === "$") {
      count += 1;
      i += 1;
    }
  }
  return count;
};

const lineEndingPattern = /\r\n|\r/g;

interface ParseCache {
  /** The input cut into blocks as if it had no link definitions. */
  blocks: string[];
  /** Whether each block holds a link definition (they make the input one block). */
  definitions: boolean[];
  /** Whether the last token is a list or a quote (see `Lexed`). */
  listEnd: boolean;
  input: string;
  verifiedCount: number;
  verifiedLength: number;
  /** Whether `input[..verifiedLength]` ends inside what could be a link definition's
   * label (see `openLabel`). */
  label: boolean;
}

/** `listEnd`: the last token is a list or a quote, whose raw text marked rewrites at its end. */
type Lexed = { blocks: string[]; definitions: boolean[]; listEnd: boolean };

/** How deep `blockTokens` calls are nested, and the depth each running list tokenizer
 * was called at (lists nest through blockquotes and items). */
let lexDepth = 0;
const lists: number[] = [];

/** marked's tokenizer, noting where each list is lexed, and lexing a table's rows no
 * further than to know where it ends. */
class ListTokenizer extends Tokenizer {
  override list(src: string) {
    lists.push(lexDepth);
    try {
      return super.list(src);
    } finally {
      lists.pop();
    }
  }

  /**
   * marked's table, without its rows' cells: only `raw` decides the blocks, and the
   * header and delimiter rows alone decide whether it is a table (their cell counts
   * must match). Splitting and queueing every row's cells made each update of a table
   * that streams cost its whole length again.
   */
  override table(src: string) {
    const rules = (this as unknown as { rules: TokenizerRules }).rules;
    const match = rules.block.table.exec(src);
    if (!match || !rules.other.tableDelimiter.test(match[2]!)) return undefined;
    const head = super.table(`${match[1]}\n${match[2]}\n`);
    if (!head) return undefined;
    let end = match[0].length;
    while (end > 0 && match[0][end - 1] === "\n") end -= 1;
    return { ...head, raw: match[0].slice(0, end), rows: [] };
  }
}

type TokenizerRules = {
  block: { table: RegExp };
  other: { tableDelimiter: RegExp };
};

/**
 * marked's lexer, without the tokens of list items that cannot hold a link definition.
 * A list's `raw` is cut from its lines before its items are lexed, and the items'
 * tokens only decide its looseness and task boxes, so the blocks are the same; only a
 * definition (which needs `]:`) inside an item matters here. Only a list's own calls
 * for its items are skipped: inside an item that is lexed, a blockquote's tokens decide
 * where it ends. Ending as `blockTokens` does, it leaves `state.top` set, which the
 * next paragraph reads.
 */
class BlockLexer extends Lexer {
  override blockTokens(src: string, tokens?: Token[], lastParagraphClipped?: boolean): Token[];
  override blockTokens(src: string, tokens?: TokensList, lastParagraphClipped?: boolean): TokensList;
  override blockTokens(src: string, tokens: Token[] = [], lastParagraphClipped = false) {
    if (lists.length > 0 && lists[lists.length - 1] === lexDepth && !src.includes("]:")) {
      this.state.top = true;
      return tokens;
    }
    lexDepth += 1;
    try {
      return super.blockTokens(src, tokens, lastParagraphClipped);
    } finally {
      lexDepth -= 1;
    }
  }
}

const lexBlocks = (markdown: string): Lexed => {
  lexDepth = 0;
  lists.length = 0;
  const lexer = new BlockLexer({ gfm: true, tokenizer: new ListTokenizer() });
  // Streamdown keeps the text in one block when marked registered a link definition
  // anywhere (its lexer's \`links\`): note which top-level token was being lexed at each
  // registration. (A definition can be registered and then dropped from the tokens: a
  // blockquote's list continuation lexes the list again, and the label is known.)
  const tokens: Token[] = [];
  const defined = new Set<number>();
  const links = lexer.tokens.links;
  lexer.tokens.links = new Proxy(links, {
    set(target, label, value) {
      defined.add(tokens.length);
      return Reflect.set(target, label, value);
    },
  });
  lexer.blockTokens(markdown, tokens);
  const { blocks, definitions } = mergeTokensIntoBlocks(tokens, defined);
  const last = tokens.findLast((token) => token.type !== "space");
  const listEnd = last?.type === "list" || last?.type === "blockquote";
  return { blocks: copyBlocks(blocks), definitions, listEnd };
};

const blankLineEnding = "\n\n";

const countStableBlocks = (blocks: string[]): number => {
  for (let i = blocks.length - 3; i >= 0; i -= 1) {
    if ((blocks[i] as string).endsWith(blankLineEnding)) return i + 1;
  }
  return 0;
};

const copyString = (value: string): string => ` ${value}`.slice(1);
const copyBlocks = (blocks: string[]): string[] => blocks.map(copyString);

const SPACE = 32;
const TAB = 9;

/**
 * Whether the line `[at, end)` of `text` (its indent ends at `at`) cannot start a block other
 * than a paragraph, or a rule or setext underline (the callers' tests of the first unit
 * decide: a unit that starts any block of marked's gfm rules is not plain).
 */
const plainStart = (text: string, at: number, end: number): boolean => {
  const unit = text.charCodeAt(at);
  switch (unit) {
    // # > < [ | : = : a heading, a quote, HTML, a definition or footnote, a table, an underline
    case 35:
    case 62:
    case 60:
    case 91:
    case 124:
    case 58:
    case 61:
      return false;
    // - + * _ : a list item (a marker and a space or nothing), or a line of nothing else: a rule
    // (three or more of one unit and spaces), a setext underline (`-`) or a table's delimiter row
    // (`-`, `:`, `|` and spaces). Any other text on the line makes it a paragraph's.
    case 45:
    case 43:
    case 42:
    case 95: {
      const next = at + 1 < end ? text.charCodeAt(at + 1) : 0;
      if (unit !== 95 && (next === 0 || next === SPACE || next === TAB)) return false;
      let count = 0;
      for (let index = at; index < end; index += 1) {
        const other = text.charCodeAt(index);
        if (other === unit) count += 1;
        else if (other === SPACE || other === TAB || (unit === 45 && (other === 58 || other === 124))) continue;
        else return true;
      }
      return !(count >= 3 || unit === 45);
    }
    // ` ~ : a fence is three or more
    case 96:
    case 126: {
      let index = at;
      while (index < end && text.charCodeAt(index) === unit) index += 1;
      return index - at < 3;
    }
    default: {
      if (unit < 48 || unit > 57) return true;
      // An ordered list item: digits, then `.` or `)`.
      let index = at;
      while (index < end && text.charCodeAt(index) >= 48 && text.charCodeAt(index) <= 57) index += 1;
      const after = index < end ? text.charCodeAt(index) : 0;
      return after !== 46 && after !== 41;
    }
  }
};

/**
 * The blocks of `text` when no line of it can start anything but a paragraph: Streamdown's
 * blocks are then the text cut after each run of blank lines (marked's paragraph ends at a blank
 * line, and its space token joins the previous block), which is all lexing would tell. Any other
 * line start, an indent of four or a tab, or `$$` (math joins blocks) makes it `null`, for
 * `lexBlocks`. (A paragraph is the one block no marked version has changed; what
 * does change, lists, quotes and tables, is never taken here.) `blocks-paragraphs.test.ts` holds
 * it to the page's own marked.
 */
export const lexParagraphs = (text: string): Lexed | null => {
  if (text.includes("$$")) return null;
  const blocks: string[] = [];
  let start = 0;
  let first = true;
  let afterBlank = false;
  for (let at = 0; at < text.length; ) {
    let end = text.indexOf("\n", at);
    if (end < 0) end = text.length;
    let from = at;
    while (from < end && text.charCodeAt(from) === SPACE) from += 1;
    let blank = from === end;
    if (!blank && text.charCodeAt(from) === TAB) {
      // A tab in the indent: the line must hold nothing else.
      let index = from;
      while (index < end && (text.charCodeAt(index) === SPACE || text.charCodeAt(index) === TAB)) index += 1;
      if (index !== end) return null;
      blank = true;
    }
    if (blank) {
      afterBlank = true;
    } else {
      if (from - at > 3 || !plainStart(text, from, end)) return null;
      if (afterBlank) {
        blocks.push(text.slice(start, at));
        start = at;
        afterBlank = false;
      }
      first = false;
    }
    at = end + 1;
  }
  if (first) return null;
  blocks.push(text.slice(start));
  return { blocks: copyBlocks(blocks), definitions: blocks.map(() => false), listEnd: false };
};

/** `lexBlocks`, taking the paragraphs' short way where it is exact. */
const lexTail = (text: string): Lexed => lexParagraphs(text) ?? lexBlocks(text);


const mergeTokensIntoBlocks = (
  tokens: Token[],
  defined: Set<number>
): Pick<Lexed, "blocks" | "definitions"> => {
  const mergedBlocks: string[] = [];
  const definitions: boolean[] = [];
  const htmlStack: string[] = [];
  let previousTokenWasCode = false;
  for (const [index, token] of tokens.entries()) {
    const currentBlock = token.raw;
    const mergedBlocksLen = mergedBlocks.length;
    const definition = defined.has(index);
    if (htmlStack.length > 0) {
      mergedBlocks[mergedBlocksLen - 1] += currentBlock;
      definitions[mergedBlocksLen - 1] ||= definition;
      const trackedTag = htmlStack.at(-1) as string;
      const newOpenTags = countNonSelfClosingOpenTags(currentBlock, trackedTag);
      const newCloseTags = countClosingTags(currentBlock, trackedTag);
      for (let i = 0; i < newOpenTags; i += 1) htmlStack.push(trackedTag);
      for (let i = 0; i < newCloseTags; i += 1) {
        if (htmlStack.length > 0 && htmlStack.at(-1) === trackedTag) htmlStack.pop();
      }
      continue;
    }
    if (token.type === "html" && token.block) {
      const openingTagMatch = currentBlock.match(openingTagPattern);
      if (openingTagMatch) {
        const tagName = openingTagMatch[1] as string;
        const openTags = countNonSelfClosingOpenTags(currentBlock, tagName);
        const closeTags = countClosingTags(currentBlock, tagName);
        if (openTags > closeTags) htmlStack.push(tagName);
      }
    }
    if (token.type === "space" && mergedBlocksLen > 0) {
      mergedBlocks[mergedBlocksLen - 1] += currentBlock;
      continue;
    }
    if (mergedBlocksLen > 0 && !previousTokenWasCode) {
      const previousBlock = mergedBlocks[mergedBlocksLen - 1] as string;
      const prevDollarCount = countDoubleDollars(previousBlock);
      if (prevDollarCount % 2 === 1) {
        mergedBlocks[mergedBlocksLen - 1] = previousBlock + currentBlock;
        definitions[mergedBlocksLen - 1] ||= definition;
        continue;
      }
    }
    mergedBlocks.push(currentBlock);
    definitions.push(definition);
    if (token.type !== "space") previousTokenWasCode = token.type === "code";
  }
  return { blocks: mergedBlocks, definitions };
};

/** A text with every kind of block marked's lexer has a rule for. */
const WARM =
  "# Heading\n\nSetext\n===\n\n> quote\n\n- item\n  - nested\n\n1. one\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n" +
  "```ts\ncode\n```\n\n<div>\nhtml\n</div>\n\n---\n\n[a]: /u\n\ntext *em* `code`\n";

/**
 * Lexes `WARM` once, so the engine has compiled marked's block rules (large regular
 * expressions, each compiled when it first runs: about 5 ms of a stream's first update)
 * before an answer needs them. It leaves no state behind.
 */
export const warmBlocks = (): void => {
  lexBlocks(WARM);
};

/** `reuseParsedBlocks` for an input that keeps the last one's first `kept` units. */
const reuseParsedBlocks = (
  previous: ParseCache,
  input: string,
  kept: number
): ParseCache | null => {
  const stableCount = countStableBlocks(previous.blocks);
  if (stableCount === 0) return null;
  let verifiedCount = previous.verifiedCount;
  let verifiedLength = previous.verifiedLength;
  let label = previous.label;
  if (verifiedCount > stableCount || verifiedLength > kept) {
    verifiedCount = 0;
    verifiedLength = 0;
    label = false;
  }
  while (
    verifiedCount < stableCount &&
    input.startsWith(previous.blocks[verifiedCount] as string, verifiedLength)
  ) {
    label = openLabel(label, previous.blocks[verifiedCount] as string);
    verifiedLength += (previous.blocks[verifiedCount] as string).length;
    verifiedCount += 1;
  }
  if (verifiedCount !== stableCount) return null;
  // A definition's label may run over blank lines and so start in the kept blocks and
  // end in the tail (the whole text then holds a definition): lex it all when the
  // tail's first bracket closes such a label with `]:`.
  if (label && closesLabel(input, verifiedLength)) return null;
  // A block's end (its trailing blank lines) depends on the text up to the next one: the
  // text must keep some of that, and all of the block after the kept ones. A text that is cut
  // back (or edited) may keep only the start of what followed, which can mean something
  // else without the rest (a lone `*` continues a list, `*a*` does not). Streaming only
  // appends, so the first block after the kept ones is whole in both texts.
  const after = verifiedLength + (previous.blocks[stableCount] ?? "").length;
  if (after > kept || !/\S/.test(input.slice(verifiedLength, kept))) return null;
  const tail = lexTail(input.slice(verifiedLength));
  return {
    input,
    blocks: previous.blocks.slice(0, stableCount).concat(tail.blocks),
    definitions: previous.definitions.slice(0, stableCount).concat(tail.definitions),
    listEnd: tail.listEnd,
    verifiedCount,
    verifiedLength,
    label,
  };
};

const BRACKET_OR_ESCAPE = /[[\]\\]/g;

/**
 * Whether a text that ended inside a possible label (`open`) still does after `text`:
 * marked's definition label (`(?!\s*\])(?:\\[\s\S]|[^\[\]\\])+`) holds no bracket
 * that is not escaped and has no length limit, so an unescaped `[` with no bracket after
 * it may still become one. Conservative: any `[` counts, wherever it is.
 */
/** Whether the first bracket in `text` from `from` (escapes skipped) is a `]` with `:`
 * right after it. */
function closesLabel(text: string, from: number): boolean {
  BRACKET_OR_ESCAPE.lastIndex = from;
  for (let found = BRACKET_OR_ESCAPE.exec(text); found; found = BRACKET_OR_ESCAPE.exec(text)) {
    if (found[0] === "\\") {
      BRACKET_OR_ESCAPE.lastIndex += 1;
      continue;
    }
    return found[0] === "]" && text[found.index + 1] === ":";
  }
  return false;
}

function openLabel(open: boolean, text: string): boolean {
  BRACKET_OR_ESCAPE.lastIndex = 0;
  for (let found = BRACKET_OR_ESCAPE.exec(text); found; found = BRACKET_OR_ESCAPE.exec(text)) {
    if (found[0] === "\\") BRACKET_OR_ESCAPE.lastIndex += 1;
    else open = found[0] === "[";
  }
  return open;
}

/** Units of a last line that must stay as they were for what it starts to stay (a marker, a
 * fence, a tag are all decided within a dozen). */
const SETTLED_LINE = 24;
/** A link definition's `]:` is completed by its destination, whatever the line holds before. */
const DEFINITION = /\]:/;
/** A line of only these is a table's delimiter row, a setext underline or a thematic break:
 * those depend on the whole line. */
const STRUCTURE_ONLY = /^[-=_*+|:~ \t]*$/;
/** A backtick fence's info string cannot hold a backtick: a growing one may stop being a fence. */
const FENCE_LINE = /^ {0,3}```/;

/**
 * `previous` with its last block grown, when `input` only changes the end of the last line
 * of `previous.input` (past `kept` units) and that line is long enough to have settled what
 * it begins: no block starts or ends differently, so the open block need not be lexed again
 * (each update of a long paragraph cost its whole length). Block starts are decided at line
 * starts, so what a growing line can still change is a definition, a fence, or a line of
 * only structure units (a rule, a setext underline, a table's delimiter row).
 */
const growLastLine = (previous: ParseCache, input: string, kept: number): ParseCache | null => {
  const before = previous.input;
  const lineStart = before.lastIndexOf("\n") + 1;
  if (kept - lineStart < SETTLED_LINE || input.indexOf("\n", kept) !== -1) return null;
  const last = previous.blocks[previous.blocks.length - 1];
  if (last === undefined || last.length < before.length - lineStart) return null;
  // Marked rewrites the end of a list or quote that gains a trailing space or tab (the space
  // becomes a newline), so the last block is no longer the text's own end.
  if (previous.listEnd && /[ \t]$/.test(input)) return null;
  // A link definition's destination (and title) may follow its label on the next lines, so the
  // block is checked whole; and a line of only structure units is decided by all of it.
  const line = input.slice(lineStart);
  const block = input.slice(before.length - last.length);
  if (DEFINITION.test(block) || DEFINITION.test(last) || FENCE_LINE.test(line)) return null;
  if (STRUCTURE_ONLY.test(line.slice(0, SETTLED_LINE))) return null;
  const blocks = previous.blocks.slice(0, -1);
  blocks.push(block);
  return { ...previous, input, blocks };
};

/** `input` cut into blocks, from the last cut of a text when it can. */
const cut = (previous: ParseCache | null, input: string, kept: number): ParseCache => {
  if (previous?.input === input) return previous;
  const reused = previous
    ? (growLastLine(previous, input, kept) ?? reuseParsedBlocks(previous, input, kept))
    : null;
  return reused ?? { input, ...lexTail(input), verifiedCount: 0, verifiedLength: 0, label: false };
};

let lastParse: ParseCache | null = null;
/** Texts cut before, for messages that do not stream (mounted again, or repeated). */
const cuts = new Lru<string, ParseCache>(64, 4 << 20, (text) => 8 * text.length);

/** Where the first footnote match in `text` from `from` ends (with its lookahead), or
 * -1. */
const firstFootnoteEnd = (text: string, from: number): number => {
  const rest = from === 0 ? text : text.slice(from);
  const ends: number[] = [];
  const reference = footnoteReferencePattern.exec(rest);
  if (reference) ends.push(from + reference.index + reference[0].length + 1);
  const definition = footnoteDefinitionPattern.exec(rest);
  if (definition) ends.push(from + definition.index + definition[0].length);
  return ends.length > 0 ? Math.min(...ends) : -1;
};

/** Whether a text holds a footnote reference or definition, extending the answer for
 * the last text it was asked about. */
const footnoteTest = (): ((text: string) => boolean) => {
  let last: { text: string; end: number } | null = null;
  return (text) => {
    let end: number;
    if (last) {
      // A match within what the text keeps of the last one still holds; a new match must
      // reach past it, and is at most `FOOTNOTE_WINDOW` long.
      const kept = commonPrefix(last.text, text);
      end =
        last.end >= 0 && last.end <= kept
          ? last.end
          : firstFootnoteEnd(text, Math.max(0, kept - FOOTNOTE_WINDOW));
    } else {
      end = firstFootnoteEnd(text, 0);
    }
    last = { text, end };
    return end >= 0;
  };
};

const hasFootnotes = footnoteTest();

let lastText: { text: string; carriageReturn: boolean } | null = null;

/** Whether `text` holds a `\r`, looking past what it keeps of the last text only. */
const hasCarriageReturn = (text: string): boolean => {
  const kept = lastText && !lastText.carriageReturn ? commonPrefix(lastText.text, text) : 0;
  const carriageReturn = (kept === 0 ? text : text.slice(kept)).includes("\r");
  lastText = { text, carriageReturn };
  return carriageReturn;
};

/** The input `parseMarkdownIntoBlocks` last kept in one block for its link definitions
 * or footnotes. */
let definitionInput: string | null = null;

/** How Streamdown holds a text: cut into blocks, or whole (see `cutBlocks`). */
type Whole = 0 | 1 | 3;

/** Streamdown's blocks of a text, and why it is only one block (1: its footnotes, 3: its
 * link definitions), or 0 when it is cut. */
const cutBlocks = (markdown: string): { blocks: string[]; whole: Whole } => {
  if (hasFootnotes(markdown)) {
    // Footnotes number across the whole text, which stays one block; rill renders it as
    // pieces too (see `splitDefinitionBlock`), when its line endings are already `\n`.
    definitionInput = hasCarriageReturn(markdown) ? null : markdown;
    return { blocks: [markdown], whole: 1 };
  }
  const input = hasCarriageReturn(markdown)
    ? markdown.replace(lineEndingPattern, "\n")
    : markdown;
  // A text unlike the last one (another message) may have been cut before.
  const kept = lastParse ? commonPrefix(lastParse.input, input) : 0;
  const unlike = !lastParse || kept < input.length >> 1;
  const known = unlike ? cuts.get(input) : undefined;
  lastParse = known ?? cut(lastParse, input, kept);
  if (unlike && !known) cuts.set(input, lastParse);
  // Each block is its own Markdown document, so a text with link definitions stays one.
  if (lastParse.definitions.some(Boolean)) {
    definitionInput = input;
    return { blocks: [input], whole: 3 };
  }
  return { blocks: lastParse.blocks, whole: 0 };
};

/** Streamdown's `parseMarkdownIntoBlocks`. */
export const parseMarkdownIntoBlocks = (markdown: string): string[] => cutBlocks(markdown).blocks;

/**
 * rill-stream's block split of `text` (the crate's `Splitter`): `[0, cut, cut…]` where
 * the blocks after the first start (UTF-16 offsets), `[1]` for a text Streamdown keeps in
 * one block for its footnotes, `[3]` for its link definitions, and `[2]` for one the
 * exact path takes (line endings other than `\n`, or blocks that do not make the text).
 */
export const blockCuts = (text: string): Uint32Array => {
  if (text.includes("\r")) return Uint32Array.of(2);
  const { blocks, whole } = cutBlocks(text);
  if (whole !== 0) return Uint32Array.of(whole);
  const cutsAt = [0];
  let at = 0;
  for (let index = 0; index < blocks.length - 1; index += 1) {
    at += (blocks[index] as string).length;
    cutsAt.push(at);
  }
  at += (blocks[blocks.length - 1] ?? "").length;
  return at === text.length ? Uint32Array.from(cutsAt) : Uint32Array.of(2);
};

let lastChunks: ParseCache | null = null;

/**
 * The pieces of a text `parseMarkdownIntoBlocks` kept in one block for its link
 * definitions or footnotes: the blocks it would have made without them, or `null` for a text it did
 * not keep so (or one marked did not cut into pieces of itself: it drops a repeated
 * definition and rewrites some blockquotes). rill renders the pieces one by one, with
 * the text's definitions, and reuses all but the last as the text grows.
 */
export const splitDefinitionBlock = (input: string): string[] | null => {
  if (input !== definitionInput) return null;
  const parse = lastParse?.input === input ? lastParse : (lastChunks = cut(lastChunks, input, lastChunks ? commonPrefix(lastChunks.input, input) : 0));
  const { blocks, verifiedCount } = parse;
  // The reused blocks were compared with the text already.
  let offset = parse.verifiedLength;
  for (let index = verifiedCount; index < blocks.length; index += 1) {
    const block = blocks[index] as string;
    if (!input.startsWith(block, offset)) return null;
    offset += block.length;
  }
  return offset === input.length ? blocks : null;
};
