// The streaming root's view: the React component that keeps a message's DOM in rill-stream's
// hands, and the DOM renderer it drives. Loaded on first use (`loadView`), so a page that
// has not streamed a message yet does not download it.
import {
  Fragment,
  createElement,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useEffect,
  type MouseEvent,
} from "react";
import type { PluginConfig } from "streamdown";

import {
  createStreamRenderer,
  separate,
  isIslandNode,
  type Island,
  type StreamRenderer,
} from "./stream-dom.ts";
import { loadedIslands, type LoadedStream, type StreamOptions, type StreamSession } from "./stream.ts";

type Props = Record<string, unknown>;

/** A click on the streaming root's button `button`, the root child `at` of `parent`. */
export type Replay = { parent: Node; at: number; button: number };

const EMPTY = {};
const builds = new WeakMap<object, number>();
let buildCount = 0;
const buildId = (stream: object): number => {
  if (!builds.has(stream)) builds.set(stream, (buildCount += 1));
  return builds.get(stream)!;
};

type StreamRootProps = {
  /** The streaming build (rill's, or the page's engine's). */
  stream: LoadedStream;
  text: string;
  options: StreamOptions;
  /** The page's own components and plugins, and Streamdown's context (islands). */
  components: Record<string, unknown> | undefined;
  plugins: PluginConfig | undefined;
  context: Record<string, unknown>;
  className: string;
  attributes: Props;
  /** Streamdown's static mode (see `useStreamRoot`). */
  settled: boolean;
  /** The text needs the exact path, or a button was clicked. */
  onHandOff(click: Replay | null): void;
};

/** `value` as it was last render when it holds the same by value: a page's inline objects (a new
 * `{ enabled: true }` every render) keep what is built from them. The same object costs nothing. */
function useStableByValue<T>(value: T): T {
  const last = useRef<{ value: T; json: string } | null>(null);
  if (last.current === null || last.current.value !== value) {
    const json = JSON.stringify(value);
    if (last.current === null || last.current.json !== json) last.current = { value, json };
  }
  return last.current.value;
}

/** `value` as it was last render when its entries are all the same (an inline object). */
function useShallowStable<T extends object | undefined>(value: T): T {
  const last = useRef(value);
  const before = last.current as Record<string, unknown> | undefined;
  const now = value as Record<string, unknown> | undefined;
  if (
    before !== now &&
    !(
      before &&
      now &&
      Object.keys(before).length === Object.keys(now).length &&
      Object.keys(now).every((key) => before[key] === now[key])
    )
  ) {
    last.current = value;
  }
  return last.current;
}

/** Streamdown's root element, its children kept by rill-stream: each update renders only
 * the open tail and edits the DOM in place. */
export function StreamRoot({
  stream,
  text,
  options,
  components,
  plugins,
  context,
  className,
  attributes,
  settled,
  onHandOff,
}: StreamRootProps) {
  // (By value: a page's inline objects keep the islands as they were.)
  // biome-ignore lint/correctness/useExhaustiveDependencies: by value
  // (Its JSON: a page's inline objects, as `mermaid` options made each render, keep it.)
  const stableContext = useStableByValue(context);
  // (Also by shallow value: `plugins={{ code }}` inline is a new object every render, and
  // a new env would render every settled island again.)
  const stablePlugins = useShallowStable(plugins);
  const stableComponents = useShallowStable(components);
  const env = useMemo(
    () => ({ components: stableComponents ?? EMPTY, plugins: stablePlugins, context: stableContext }),
    [stableComponents, stablePlugins, stableContext]
  );
  const root = useRef<HTMLDivElement>(null);
  const state = useRef<{
    renderer: StreamRenderer;
    session: StreamSession;
    key: string;
    animating: boolean;
    text: string;
  } | null>(null);
  const [islands, setIslands] = useState<Island[]>([]);
  const caret = useRef<Element | null>(null);
  // (`isAnimating` only changes the open tail and the controls' `disabled`.)
  // (A new build, as a new engine's, starts over too.)
  const key = `${options.controls}|${options.lineNumbers}|${options.codeMaxHeight}|${options.dir}|${options.overrides}|${buildId(stream)}`;
  useLayoutEffect(() => {
    const module = stream;
    let current = state.current;
    const shown = () => {
      if (settled) {
        if (current!.session.repaired()) return onHandOff(null);
        if (!current!.session.whole()) separate(root.current!);
        current!.renderer.remake();
      }
      // Streamdown's caret flag, when Rust gave it to an island: on the root's last
      // element, which the island's component rendered.
      const flag =
        options.overrides > 0 && loadedIslands()!.islandCaret(current!.renderer.islands());
      const last = flag ? root.current!.lastElementChild : null;
      if (caret.current !== last) {
        caret.current?.removeAttribute("data-sd-caret-hidden");
        last?.setAttribute("data-sd-caret-hidden", "");
        caret.current = last;
      }
      const next = current!.renderer.islands();
      if (options.overrides > 0 && loadedIslands()!.ownRenderer(next, plugins)) return onHandOff(null);
      if (next !== islands) setIslands(next);
    };
    if (current?.key === key && current.animating && !options.animating) {
      // The message finished: the same session, its tail rendered again.
      current.session.setOptions(options.controls, false);
      current.animating = false;
      root
        .current!.querySelectorAll("button[disabled]")
        .forEach((button) => button.removeAttribute("disabled"));
      current.text = text;
      if (!current.renderer.update(text)) onHandOff(null);
      else shown();
      return;
    }
    // Other options: the text renders again from the start.
    if (current?.key !== key || current.animating !== options.animating) {
      current?.renderer.dispose();
      root.current!.textContent = "";
      const session = module.newSession(options);
      const renderer = createStreamRenderer(root.current!, session, module, {
        islands: options.overrides > 0,
      });
      current = state.current = {
        renderer,
        session,
        key,
        animating: options.animating,
        text: "\0",
      };
    }
    // (A render for the islands alone leaves the text as it is.)
    if (current.text === text) return shown();
    current.text = text;
    if (!current.renderer.update(text)) onHandOff(null);
    else shown();
  });
  useEffect(
    () => () => {
      state.current?.renderer.dispose();
      state.current = null;
    },
    [],
  );
  const div = createElement("div", {
    ...attributes,
    ref: root,
    className,
    onClick: (event: MouseEvent<HTMLDivElement>) => {
      const element = root.current!;
      const button = (event.target as Element | null)?.closest?.("button");
      if (!button || !element.contains(button)) return;
      // (An island's own button is its component's.)
      for (
        let node: Node | null = button;
        node !== null && node !== element;
        node = node.parentNode
      ) {
        if (isIslandNode(node)) return;
      }
      event.preventDefault();
      event.stopPropagation();
      const parent = element.parentNode!;
      onHandOff({
        parent,
        at: Array.prototype.indexOf.call(parent.childNodes, element),
        button: Array.prototype.indexOf.call(element.querySelectorAll("button"), button),
      });
    },
  });
  if (islands.length === 0) return div;
  return createElement(Fragment, null, div, createElement(loadedIslands()!.IslandPortals, { islands, env }));
}
