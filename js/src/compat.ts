// What the page's Streamdown does that rill reproduces, and that depends on which versions of
// its dependencies the page installed: a library that copies an upstream's behavior has to
// follow the upstream as it changes. Each is `false` (the current behavior) until
// `compat-detect.ts` has looked at the page's own copy; sessions and renders read them as they
// start.
let tables = false;
let pre = false;
let merge = false;
let footnotes = false;

/**
 * hast-util-raw before 9.2: the HTML parser takes a table's whitespace (between its rows and
 * cells) out of the table and puts it before the table. From 9.2 that whitespace stays in the
 * table, where the JSX drops it, and only text with something else in it moves.
 */
export const legacyTables = (): boolean => tables;

/**
 * hast-util-raw before 9.2 keeps a code block's leading blank line; from 9.2 the HTML parser's
 * "ignore a line feed after `<pre>`" reaches past the `<code>` and drops one (and after a
 * `<listing>` start tag).
 */
export const legacyPre = (): boolean => pre;

/**
 * tailwind-merge before 3.7.1: `sr-only` leaves the margins before it, so the footnote heading
 * (Streamdown merges its own classes with the `sr-only` the HAST gives it) keeps `mt-6 mb-2`.
 */
export const legacyMerge = (): boolean => merge;

/**
 * mdast-util-to-hast before 13.2.2 reads each footnote's reference count as soon as its
 * definition is rendered, so a reference made inside a later definition does not reach the
 * back-references of an earlier one.
 */
export const legacyFootnotes = (): boolean => footnotes;

export function setLegacy(flags: { tables: boolean; pre: boolean; merge: boolean; footnotes: boolean }): void {
  ({ tables, pre, merge, footnotes } = flags);
}
