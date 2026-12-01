// Learns `compat.ts`'s flags from the page's own copies of the libraries (see there): a small
// document through each, and what comes out says which version it is.
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";

import { setLegacy } from "./compat.ts";

type Node = {
  type: string;
  value?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: Node[];
};
type Pluggable = unknown;

const text = (value: string): Node => ({ type: "text", value });
const element = (tagName: string, ...children: Node[]): Node => ({
  type: "element",
  tagName,
  properties: {},
  children,
});

/** The tree `tree` becomes in a processor with `plugins` (a sync one), or `undefined`. */
function through(plugins: Pluggable[], tree: Node): Node | undefined {
  try {
    const processor = unified() as unknown as { use(...args: unknown[]): unknown; runSync(tree: unknown): Node };
    for (const plugin of plugins) processor.use(...(Array.isArray(plugin) ? plugin : [plugin]));
    return processor.runSync(tree);
  } catch {
    return undefined;
  }
}

const find = (node: Node, test: (node: Node) => boolean): Node | undefined => {
  if (test(node)) return node;
  for (const child of node.children ?? []) {
    const found = find(child, test);
    if (found) return found;
  }
  return undefined;
};

const backReferences = (node: Node): number =>
  (node.properties?.dataFootnoteBackref !== undefined ? 1 : 0) +
  (node.children ?? []).reduce((sum, child) => sum + backReferences(child), 0);

/**
 * From the page's `rehype-raw` (Streamdown's `defaultRehypePlugins.raw`), `tailwind-merge` and
 * remark plugins (`defaultRemarkPlugins`): sets the flags of `compat.ts`.
 */
export function detectLegacy(
  raw: unknown,
  twMerge: (...classes: string[]) => string,
  remarkPlugins: Pluggable[]
): void {
  // The root's own line ending is one character; a longer text after the paragraph has the
  // table's whitespace.
  const table = through(
    [raw],
    {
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
    }
  );
  const between = table?.children?.[1];
  const code = through([raw], { type: "root", children: [element("pre", element("code", text("\nb\n")))] });
  const first = code?.children?.[0]?.children?.[0]?.children?.[0]?.value;
  // A footnote cited from the second one's definition: the first's back-references.
  let backs = 0;
  try {
    const processor = unified() as unknown as {
      use(...args: unknown[]): unknown;
      parse(text: string): Node;
      runSync(tree: unknown): Node;
    };
    processor.use(remarkParse);
    for (const plugin of remarkPlugins) processor.use(...(Array.isArray(plugin) ? plugin : [plugin]));
    processor.use(remarkRehype);
    const tree = processor.runSync(processor.parse("A[^1][^2].\n\n[^1]: one\n[^2]: two[^1]\n"));
    const item = find(tree, (node) => node.tagName === "li" && node.properties?.id === "user-content-fn-1");
    backs = item ? backReferences(item) : 0;
  } catch {
    // (Keeps the current behavior.)
  }
  setLegacy({
    tables: between?.type === "text" && (between.value?.length ?? 0) > 1,
    pre: first?.startsWith("\n") === true,
    merge: twMerge("mt-6 mb-2 font-semibold text-2xl", "sr-only").includes("mt-6"),
    footnotes: backs === 1,
  });
}
