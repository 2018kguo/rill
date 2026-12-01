// rill-stream: the streaming renderer for messages in Streamdown's default setup. Its
// own small WebAssembly build renders each update's open tail into DOM edits; React
// owns only the root element.
import { blockCuts, warmBlocks } from "./blocks.ts";
import { legacyMerge, legacyPre, legacyTables } from "./compat.ts";
import { type StreamModule, type StreamSession as Session } from "./stream-dom.ts";

export type StreamGlue = {
  default(options: { module_or_path: unknown }): Promise<unknown>;
  initSync(options: { module: BufferSource | WebAssembly.Module }): unknown;
  Stream: new () => StreamSession & {
    setLayout(lineNumbers: boolean, codeMaxHeight: number, dir: number): void;
    setOverrides(overrides: number): void;
  };
  streamMemory(): WebAssembly.Memory;
  streamTags(): string;
};

export type StreamSession = Session & {
  setOptions(controls: boolean, animating: boolean): void;
  setLayout(lineNumbers: boolean, codeMaxHeight: number, dir: number): void;
  setOverrides(overrides: number): void;
  /** See `legacyTables`, `legacyPre` and `legacyMerge`; a build from before the setter has the current behavior. */
  setLegacy?(tables: boolean, pre: boolean, merge: boolean): void;
  /** Streamdown's block split (`blockSplitter`); without it a text takes the exact path. */
  setSplitter?(splitter: typeof blockSplitter): void;
  /** Whether Streamdown's repair changed the text (its static mode does not repair). */
  repaired(): boolean;
  /** Whether the text renders as one block (its root has static mode's separators). */
  whole(): boolean;
};

/** Streamdown's props the streaming DOM depends on. */
export type StreamOptions = {
  controls: boolean;
  animating: boolean;
  lineNumbers: boolean;
  /** `codeBlockMaxHeight` in pixels (0: none). */
  codeMaxHeight: number;
  /** 0: no `dir`, 1: `ltr`, 2: `rtl`. */
  dir: number;
  /** The tags the page's `components` override (`OVERRIDES` bits): islands. */
  overrides: number;
};

/** The `components` the stream renders as islands, and each one's bit. */
export const OVERRIDES: Record<string, number> = { a: 1, table: 2, span: 4, img: 0 };
// (`img`: images take the exact path, so its component never renders here.)

const utf16 = new TextDecoder("utf-16le");
/** Streamdown's block split for rill-stream (the crate's `Splitter`), by the page's own
 * `marked`: rill follows the version the page installed instead of porting its rules. */
export const blockSplitter = {
  split: (units: Uint16Array): Uint32Array =>
    blockCuts(utf16.decode(new Uint8Array(units.buffer, units.byteOffset, units.byteLength))),
};

export type LoadedStream = StreamModule & { newSession(options: StreamOptions): StreamSession };

let loaded: LoadedStream | null = null;
let loading: Promise<void> | undefined;
const listeners = new Set<() => void>();
let version = 0;
const changed = () => {
  version += 1;
  for (const listener of listeners) listener();
};

/** Bumped as the streaming build or the class merge loads. */
export const streamVersion = (): number => version;

type Merge = (...classes: unknown[]) => string;
let merge: Merge | null = null;
let merging: Promise<void> | undefined;

type Islands = typeof import("./stream-islands.ts");
let islands: Islands | null = null;
let loadingIslands: Promise<void> | undefined;

/** The islands' renderer (for `components`) once loaded, else `null`. */
export const loadedIslands = (): Islands | null => islands;

type View = typeof import("./stream-view.ts");
let view: View | null = null;
let loadingView: Promise<void> | undefined;

/** The streaming root's view (its component and DOM renderer) once loaded, else `null`. */
export const loadedView = (): View | null => view;

/** Loads the view on first use, so a page that has not streamed a message does not carry it. */
export function loadView(): Promise<void> {
  loadingView ??= import("./stream-view.ts")
    .then((module) => {
      view = module;
      changed();
    })
    .catch(() => {
      loadingView = undefined;
    });
  return loadingView;
}

export function loadIslands(): Promise<void> {
  loadingIslands ??= import("./stream-islands.ts")
    .then((module) => {
      islands = module;
      changed();
    })
    .catch(() => {
      loadingIslands = undefined;
    });
  return loadingIslands;
}

/** The parts a streamed message renders with (its view and islands), loaded together. */
export const loadStreamParts = (): Promise<unknown> => Promise.all([loadView(), loadIslands()]);

/** Streamdown's class merge (`twMerge(clsx(...))`) once loaded, else `null`. */
export const loadedMerge = (): Merge | null => merge;

/** Registers the class merge, for an entry that bundles it anyway. */
export function setMerge(value: Merge): void {
  merge = value;
  merging = Promise.resolve();
}

export function loadMerge(): Promise<void> {
  merging ??= Promise.all([import("clsx"), import("tailwind-merge")])
    .then(([{ clsx }, { twMerge }]) => {
      merge = (...classes) => twMerge(clsx(...(classes as Parameters<typeof clsx>)));
      changed();
    })
    .catch(() => {
      merging = undefined;
    });
  return merging;
}

/** A build's streaming module: its memory, tags, and sessions from `create`. */
export function streamModule(glue: StreamGlue, create: () => StreamSession): LoadedStream {
  return {
    memory: glue.streamMemory(),
    tags: glue.streamTags(),
    newSession(options) {
      const session = create();
      session.setOptions(options.controls, options.animating);
      session.setLayout(options.lineNumbers, options.codeMaxHeight, options.dir);
      session.setOverrides(options.overrides);
      session.setLegacy?.(legacyTables(), legacyPre(), legacyMerge());
      session.setSplitter?.(blockSplitter);
      return session;
    },
  };
}

const ready = (glue: StreamGlue) => {
  loaded = streamModule(glue, () => new glue.Stream());
  changed();
};

/** Warms the block split: now, or when the page is idle (an answer takes longer than that to
 * come). */
export const warmSplit = (now: boolean): void => {
  if (now) warmBlocks();
  else if (typeof requestIdleCallback === "function") requestIdleCallback(warmBlocks, { timeout: 2000 });
  else setTimeout(warmBlocks, 0);
};

/** The streaming build once loaded, else `null`. */
export const loadedStream = (): LoadedStream | null => loaded;

export function subscribeStream(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Fetches the streaming build once (a failed fetch is tried again next time). */
export function loadStream(): Promise<void> {
  loading ??= import("../wasm/rill_stream.js")
    .then(async (glue: StreamGlue) => {
      await glue.default({
        module_or_path: new URL("../wasm/rill_stream_bg.wasm", import.meta.url),
      });
      ready(glue);
      warmSplit(false);
    })
    .catch(() => {
      loading = undefined;
    });
  return loading;
}

/** Instantiates the streaming build from its bytes (Node, SSR, tests). */
export async function initStream(wasm: BufferSource | WebAssembly.Module): Promise<void> {
  const glue = (await import("../wasm/rill_stream.js")) as StreamGlue;
  glue.initSync({ module: wasm });
  await loadStreamParts();
  // (Initialized means ready: an explicit init warms the block split now.)
  warmSplit(true);
  ready(glue);
}
