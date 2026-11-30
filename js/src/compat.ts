// What the page's Streamdown does that rill reproduces, and that depends on which versions
// of its dependencies the page installed. rill learns it from the page's own copy (as
// `defaultRehypePlugins` gives it) rather than assuming one release: a library that
// copies an upstream's behavior has to follow the upstream as it changes.
import { unified } from "unified";

type Node = { type: string; value?: string; tagName?: string; properties?: object; children?: Node[] };

let legacy = false;
let pre = false;
let merge = false;

/**
 * hast-util-raw before 9.2: the HTML parser takes a table's whitespace (between its rows
 * and cells) out of the table and puts it before the table. From 9.2 that whitespace
 * stays in the table, where the JSX drops it, and only text with something else in it
 * moves. `false` (the current behavior) until `detectLegacy` has looked.
 */
export const legacyTables = (): boolean => legacy;

/**
 * hast-util-raw before 9.2 keeps a code block's leading blank line; from 9.2 the HTML
 * parser's "ignore a line feed after `<pre>`" reaches past the `<code>` and drops one.
 * `false` (the current behavior) until `detectLegacy` has looked.
 */
export const legacyPre = (): boolean => pre;

/**
 * tailwind-merge before 3.7.1: `sr-only` leaves the margins before it, so the footnote
 * heading (Streamdown merges its own classes with the `sr-only` the HAST gives it) keeps
 * `mt-6 mb-2`. `false` (the current behavior) until `detectLegacy` has looked.
 */
export const legacyMerge = (): boolean => merge;

/**
 * Learns `legacyTables`, `legacyPre` and `legacyMerge` from the page's own `rehype-raw`
 * (Streamdown's `defaultRehypePlugins.raw`) and `tailwind-merge`.
 */
export function detectLegacy(raw: unknown, twMerge: (...classes: string[]) => string): void {
  merge = twMerge("mt-6 mb-2 font-semibold text-2xl", "sr-only").includes("mt-6");
  const run = (tree: unknown): Node =>
    (unified().use(raw as never) as unknown as { runSync(tree: unknown): Node }).runSync(tree);
  try {
    const text = (value: string): Node => ({ type: "text", value });
    const code = { type: "element", tagName: "code", properties: {}, children: [text("\nb\n")] };
    const out = run({ type: "root", children: [{ type: "element", tagName: "pre", properties: {}, children: [code] }] });
    pre = out.children?.[0]?.children?.[0]?.children?.[0]?.value?.startsWith("\n") === true;
  } catch {
    // (Keeps the current behavior.)
  }
  try {
    const text = (value: string): Node => ({ type: "text", value });
    const element = (tagName: string, ...children: Node[]): Node => ({
      type: "element",
      tagName,
      properties: {},
      children,
    });
    const tree = {
      type: "root",
      children: [
        element("p", text("a")),
        text("\n"),
        element(
          "table",
          text("\n"),
          element("thead", text("\n"), element("tr", text("\n"), element("th", text("x")), text("\n")), text("\n")),
          text("\n")
        ),
      ],
    };
    const out = run(tree);
    // The root's own line ending is one character; a longer text there has the table's.
    const between = out.children?.[1];
    legacy = between?.type === "text" && (between.value?.length ?? 0) > 1;
  } catch {
    // (Keeps the current behavior.)
  }
}
