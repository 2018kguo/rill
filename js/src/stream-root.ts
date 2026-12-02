// The streaming root: Streamdown's root element with rill-stream keeping its children,
// for `<Streamdown>` props that leave Streamdown's default DOM as it is. Shared by the
// drop-in (`./streamdown`) and the light entry (`./stream`), which imports nothing of
// Streamdown's until a message needs it.
import {
  createElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
} from "react";
import type { PluginConfig } from "streamdown";
import type { Replay } from "./stream-view.ts";

import type { Args } from "./core.ts";
import type { Engine } from "./engine.ts";

import {
  OVERRIDES,
  loadIslands,
  loadView,
  loadedIslands,
  loadedView,
  loadMerge,
  loadStream,
  loadedMerge,
  loadedStream,
  streamVersion,
  subscribeStream,
  type StreamOptions,
} from "./stream.ts";

/** Streamdown's root element's classes. */
const ROOT_CLASS = "space-y-4 whitespace-normal [&>*:first-child]:mt-0 [&>*:last-child]:mb-0";

/** The props the streaming root renders exactly as Streamdown does (beside `data-*` and
 * `aria-*`): the rest change the DOM or need Streamdown's components. `linkSafety` and
 * `shikiTheme` only matter once a control is used (the message then hands off). */
const STREAM_PROPS = new Set([
  "children",
  "isAnimating",
  "mode",
  "className",
  "controls",
  "linkSafety",
  "shikiTheme",
  "parseIncompleteMarkdown",
  "normalizeHtmlIndentation",
  "lineNumbers",
  "codeBlockMaxHeight",
  "dir",
  "components",
  "plugins",
  "mermaid",
]);

/** What a page's engine with a streaming build may pass besides (see `streamEligible`). */
const ENGINE_PROPS = new Set(["engine", "engineArgs", "BlockComponent", "parseMarkdownIntoBlocksFn"]);

/** The `plugins` the stream renders: `code` (code blocks become islands), and Mermaid
 * and `renderers`, whose blocks hand the message to Streamdown's components. */
const STREAM_PLUGINS = new Set(["code", "mermaid", "renderers"]);

/** The tags `components` overrides that stream as islands (bits of `OVERRIDES`), or
 * -1 when it overrides one that does not. */
function overridesOf(components: unknown): number {
  if (components === undefined) return 0;
  if (typeof components !== "object" || components === null) return -1;
  let mask = 0;
  for (const [tag, component] of Object.entries(components)) {
    if (component === undefined) continue;
    const bit = OVERRIDES[tag];
    if (bit === undefined) return -1;
    mask |= bit;
  }
  return mask;
}

type Props = Record<string, unknown>;

function streamEligible(props: Props): boolean {
  if (
    typeof props.children !== "string" ||
    props.mode === "static" ||
    props.parseIncompleteMarkdown === false
  ) {
    return false;
  }
  if (props.controls !== undefined && typeof props.controls !== "boolean") return false;
  if (overridesOf(props.components) < 0) return false;
  // A page's engine with a streaming build: its blocks only add context (see
  // `EngineDefinition.stream`).
  const engine = props.engine as Engine<Args> | undefined;
  const own = engine !== undefined;
  if (own && !engine.stream) return false;
  const plugins = props.plugins as Record<string, unknown> | undefined;
  if (plugins !== undefined && Object.entries(plugins).some(([name, value]) => value !== undefined && !STREAM_PLUGINS.has(name))) {
    return false;
  }
  if (props.dir !== undefined && props.dir !== "ltr" && props.dir !== "rtl") return false;
  const maxHeight = props.codeBlockMaxHeight;
  if (
    maxHeight !== undefined &&
    !(typeof maxHeight === "number" && Number.isInteger(maxHeight) && maxHeight >= 0)
  ) {
    return false;
  }
  for (const [name, value] of Object.entries(props)) {
    // (`animated={false}` is the default.)
    if (name === "animated" && value === false) continue;
    if (
      value !== undefined &&
      !STREAM_PROPS.has(name) &&
      !(own && ENGINE_PROPS.has(name)) &&
      !name.startsWith("data-") &&
      !name.startsWith("aria-")
    ) {
      return false;
    }
  }
  return true;
}

const noSubscribe = () => () => {};
/** The `overrides` bit for code blocks as islands (rill-stream's `overrides::CODE`). */
const CODE_ISLANDS = 8;


/** Whether `a` and `b` hold the same props, `children` apart (the text changes on every update). */
function sameExceptChildren(a: Props, b: Props): boolean {
  let count = 0;
  for (const key in a) {
    if (key === "children") continue;
    if (a[key] !== b[key]) return false;
    count += 1;
  }
  for (const key in b) if (key !== "children") count -= 1;
  return count === 0;
}

/** What the props other than `children` decide, kept while they are the same props (an update of a
 * streaming message changes the text and nothing else): see `useStreamRoot`. */
type Derived = {
  props: Props;
  settled: boolean;
  /** Whether the props let the stream show the message, the text apart. */
  eligible: boolean;
  overrides: number;
  /** The root's props that come from these (made when first needed). */
  root?: { attributes: Props; options: StreamOptions; context: Record<string, unknown> };
};

function derive(props: Props, settled: boolean): Derived {
  const given: Props = { ...props, children: "" };
  if (settled) given.mode = undefined;
  const eligible = streamEligible(given);
  const plugins = props.plugins as PluginConfig | undefined;
  const overrides = eligible ? overridesOf(props.components) | (plugins?.code ? CODE_ISLANDS : 0) : 0;
  return { props, settled, eligible, overrides };
}

/** Streamdown's defaults for the context's `linkSafety` and `shikiTheme`: one object each, so that
 * the context is the same object from update to update. */
const DEFAULT_LINK_SAFETY = { enabled: true };
const DEFAULT_SHIKI_THEME = ["github-light", "github-dark"];

function rootProps(d: Derived, props: Props, overrides: number) {
  const plugins = props.plugins as PluginConfig | undefined;
  const maxHeight = props.codeBlockMaxHeight as number | undefined;
  const attributes: Props = {};
  for (const [name, value] of Object.entries(props)) {
    if (name.startsWith("data-") || name.startsWith("aria-")) attributes[name] = value;
  }
  return (d.root = {
    attributes,
    options: {
      controls: props.controls !== false,
      animating: Boolean(props.isAnimating),
      lineNumbers: props.lineNumbers !== false,
      codeMaxHeight: maxHeight === undefined ? 400 : maxHeight,
      dir: props.dir === "ltr" ? 1 : props.dir === "rtl" ? 2 : 0,
      overrides,
    },
    context: {
      // Streamdown's own context, as its root makes it.
      codeBlockMaxHeight: maxHeight ?? 400,
      shikiTheme: props.shikiTheme ?? plugins?.code?.getThemes() ?? DEFAULT_SHIKI_THEME,
      controls: props.controls ?? true,
      isAnimating: Boolean(props.isAnimating),
      lineNumbers: props.lineNumbers ?? true,
      mode: d.settled ? "static" : "streaming",
      mermaid: props.mermaid,
      linkSafety: props.linkSafety ?? DEFAULT_LINK_SAFETY,
      portal: undefined,
      tableMaxHeight: 300,
    },
  });
}

/**
 * The streaming root for `props` while it can show them, else `null` (the caller renders
 * Streamdown's components). Once a message needs the exact path, or a button of it is
 * clicked, it stays with the caller; the click goes to the same button there.
 */
export function useStreamRoot(props: Props, waitForStream = false): ReactElement | null {
  // A message that streamed here and then turns static (it finished) keeps its DOM:
  // static mode renders the text whole and unrepaired, which is what the settled stream
  // shows whenever the repair changed nothing (else it hands off).
  const streamed = useRef(false);
  const settled = props.mode === "static" && streamed.current;
  // (What the props other than the text decide is worked out again only when they change.)
  const last = useRef<Derived | null>(null);
  let derived = last.current;
  // (`settled` changes only with `mode`: a message turns static after it streamed, not before.)
  if (derived === null || !sameExceptChildren(derived.props, props)) {
    derived = last.current = derive(props, settled);
  }
  const eligible = typeof props.children === "string" && derived.eligible;
  // (A version, so the merge loading re-renders too; 0 on the server and while
  // hydrating, so the first client render matches the server's.)
  const version = useSyncExternalStore(subscribeStream, streamVersion, () => 0);
  const engine = props.engine as Engine<Args> | undefined;
  const args = (props.engineArgs ?? []) as Args;
  // The page's engine's build (its readiness is the engine's to announce).
  const engineVersion = useSyncExternalStore(
    engine?.subscribe ?? noSubscribe,
    () => (engine?.stream?.(...args) ? 1 : 0),
    () => 0
  );
  // (0 for both on the server and while hydrating: nothing streams before the client's
  // first render matches the server's.)
  const client = version !== 0 || engineVersion !== 0;
  const stream = !client ? null : engine ? (engine.stream?.(...args) ?? null) : loadedStream();
  const custom = props.className !== undefined;
  const plugins = props.plugins as PluginConfig | undefined;
  const overrides = eligible ? derived.overrides : 0;
  useEffect(() => {
    if (!eligible) return;
    if (engine) void engine.load();
    else void loadStream();
    if (custom) void loadMerge();
    if (overrides > 0) void loadIslands();
    void loadView();
  }, [eligible, custom, overrides, engine]);
  const [handedOff, setHandedOff] = useState(false);
  const replay = useRef<Replay | null>(null);
  const onHandOff = useCallback((click: Replay | null) => {
    replay.current = click;
    setHandedOff(true);
  }, []);
  useLayoutEffect(() => {
    const pending = replay.current;
    replay.current = null;
    const root = pending?.parent.childNodes[pending.at] as Element | undefined;
    (root?.querySelectorAll("button")[pending!.button] as HTMLElement | undefined)?.click();
  });
  if (!eligible || handedOff) return null;
  // (Streamdown merges `className` into its root's with tailwind-merge, loaded only for a
  // message that passes one.)
  const merge = client ? loadedMerge() : null;
  const className = !custom
    ? ROOT_CLASS
    : merge === null
      ? null
      : merge(ROOT_CLASS, props.className);
  const islands = client ? loadedIslands() : null;
  const view = client ? loadedView() : null;
  if (stream === null || view === null || className === null || (overrides > 0 && islands === null)) {
    // (The light entry shows the root empty until the module is in, rather than load
    // all of Streamdown for the first frames.)
    return waitForStream ? createElement("div", { className: className ?? ROOT_CLASS }) : null;
  }
  streamed.current = true;
  const { attributes, options, context } = derived.root ?? rootProps(derived, props, overrides);
  return createElement(view.StreamRoot, {
    stream,
    text: props.children as string,
    options,
    components: props.components as Record<string, unknown> | undefined,
    plugins,
    context,
    className,
    attributes,
    settled,
    onHandOff,
  });
}

