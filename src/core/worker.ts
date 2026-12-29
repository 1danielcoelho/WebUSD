// Runs OpenUSD off the main thread. Every method in `api` can be called from
// the page through client.ts.
import coreUrl from '../../native/dist/webusd.js?url';
import wasmUrl from '../../native/dist/webusd.wasm?url';
import pythonUrl from '../../native/dist/webusd.python.wasm?url';
import libraryUrl from '../../native/dist/python.zip?url';
import { reader, type ReadFile } from '../files/sources';
import { Disk, type FileSystem } from './disk';
import { ancestors } from './paths';
import { inParts } from './split';
import type {
  Changes, Copies, Diagnostic, Edit, EditResult, Frame, Geometry, GizmoInfo, Layers, MaterialInfo, OpenResult, PrimInfo, PrimRow,
  Loaded, PropertyInfo, Rows, SaveInfo, Scene, ScriptResult, Source, StageInfo, UnloadedBox,
} from './types';

/** The functions bound in native/src/main.cpp. Strings hold JSON. */
interface Core {
  FS: FileSystem;
  getExceptionMessage(e: unknown): [string, string];
  init(): void;
  version(): string;
  /** Whether calls may wait for files. Only those that are called through opening() can. */
  mayWait(may: boolean): void;
  openStage(path: string): string;
  loadMore(ms: number): string;
  loadPrim(path: string): number;
  unloadPrim(path: string): number;
  stopLoading(): number;
  retryPayloads(paths: string[]): void;
  wantChanged(): number;
  unloadedBoxes(time: number, limit: number): string;
  extendScene(paths: string[]): string;
  closeStage(): void;
  releaseLayers(): void;
  canRead(path: string): boolean;
  takeMisses(): string[];
  takeDiagnostics(): string;
  takeChanges(): string;
  readAsset(path: string): Uint8Array | null;
  setTarget(layer: string): void;
  setValue(layer: string, prim: string, name: string, text: string, time: number, gesture: number): string;
  removeValue(layer: string, prim: string, name: string, time: number): string;
  setMetadata(layer: string, prim: string, prop: string, key: string, type: string, text: string, gesture: number): string;
  removeMetadata(layer: string, prim: string, prop: string, key: string): string;
  addProperty(layer: string, prim: string, name: string, type: string, uniform: boolean, text: string): string;
  typeNames(): string;
  setVariant(layer: string, prim: string, set: string, name: string): string;
  addPrim(layer: string, parent: string, name: string, type: string, asset: string): string;
  renamePrim(layer: string, prim: string, name: string): string;
  reparentPrim(layer: string, prim: string, parent: string, time: number): string;
  deletePrim(prim: string): string;
  setTargets(layer: string, prim: string, name: string, targets: string[]): string;
  bindMaterial(prim: string, material: string): string;
  materials(): string;
  attributeType(layer: string, prim: string, name: string): string;
  jumpTo(step: number): string;
  startPython(): string;
  runPython(code: string, file: string, prims: string[], time: number): string;
  completePython(text: string): string;
  removePrim(layer: string, prim: string): string;
  addReference(layer: string, prim: string, list: string, asset: string, path: string): string;
  removeReference(layer: string, prim: string, list: string, op: string, index: number): string;
  gizmoInfo(prim: string, time: number): string;
  transformPrim(prim: string, tool: string, by: number[], step: number, time: number, gesture: number): string;
  undo(): string;
  redo(): string;
  valueText(layer: string, prim: string, name: string, time: number): string;
  timeSamples(layer: string, prim: string, name: string): string;
  exportLayer(id: string): string;
  markSaved(id: string): void;
  stageInfo(): string;
  layers(): string;
  setLayerMuted(id: string, muted: boolean): string;
  textSize(id: string): number;
  layerText(id: string): string;
  setLayerText(id: string, text: string): string;
  documentation(layer: string, prim: string, name: string): string;
  schemaDocumentation(type: string): string;
  setInterpolation(linear: boolean): void;
  primChildren(path: string): string;
  findRows(layer: string, query: string, limit: number): string;
  primInfo(path: string, time: number): string;
  propertyInfo(prim: string, name: string, time: number): string;
  primsTouchedBy(layer: string): string;
  primFromSpec(layer: string, path: string): string;
  specChildren(layer: string, path: string): string;
  specInfo(layer: string, path: string, prim: string): string;
  buildScene(time: number): string;
  geometry(item: number): Omit<Geometry, 'id'>;
  instances(items: number[]): Copies[];
  evaluate(time: number): Omit<Frame, 'geometries' | 'dynamic'> & {
    deformed: Int32Array;
    dynamic: string;
  };
  materialInfo(path: string, time: number): string;
}

/** Whether the browser can suspend the core while a file is being looked for. */
const canWait = 'Suspending' in WebAssembly;
if (!canWait) Object.assign(WebAssembly, { Suspending: function (f: unknown) { return f; }, promising: (f: unknown) => f });

const url = (u: string) => new URL(u, self.location.href).href;
const parts = inParts(
  async (imports) => (await WebAssembly.instantiateStreaming(fetch(url(wasmUrl)), imports)).instance,
  () => {
    const request = new XMLHttpRequest();
    request.open('GET', url(pythonUrl), false);
    request.responseType = 'arraybuffer';
    request.send();
    return new WebAssembly.Module(request.response);
  },
);

async function start(): Promise<Core> {
  const { default: create } = await import(/* @vite-ignore */ url(coreUrl));
  const core: Core = await create({ instantiateWasm: parts.instantiateWasm, disk });
  core.init();
  return core;
}
let core: Core;

/** Functions of the core that may bring in files. */
type Opening = 'openStage' | 'loadMore' | 'setMetadata' | 'removeMetadata' | 'setVariant' | 'addPrim' | 'renamePrim'
  | 'reparentPrim' | 'deletePrim' | 'removePrim' | 'addReference' | 'removeReference' | 'undo' | 'redo' | 'jumpTo'
  | 'setLayerMuted' | 'setLayerText' | 'runPython';
/** Calls one of them, which gets its files right away if the browser allows it. */
async function opening<K extends Opening>(name: K, ...args: Parameters<Core[K]>): Promise<string> {
  const call = (n: string) => (core as unknown as Record<string, (...a: unknown[]) => string>)[n](...args);
  if (!canWait) return call(name);
  core.mayWait(true);
  try {
    return await call(`${name}Async`);
  } finally {
    core.mayWait(false);
  }
}

// ---------------------------------------------------------------- files

const isUsd = (path: string) => /\.(usd|usda|usdc|usdz)$/i.test(path);
const dirname = (path: string) => path.slice(0, path.lastIndexOf('/'));

let read: ReadFile = async () => null;
let root = '';
/** What became of every USD file asked for so far. */
const tried = new Map<string, boolean>();
const missing = new Set<string>();
/** When the files on disk were last changed, as of when they were read. */
const modified = new Map<string, number>();
const disk: Disk = new Disk(() => core.FS, (path) => !isUsd(path) || tried.has(path), provide);

/** Gives a file to the core. False if there is no such file. */
async function provide(path: string): Promise<boolean> {
  // A path without "./" may also be meant relative to the root layer.
  const full = path.startsWith('/') ? path : `${dirname(root)}/${path}`;
  const blob = await read(full);
  if (blob) {
    disk.add(full, blob);
    if (blob instanceof File) modified.set(full, blob.lastModified);
  }
  tried.set(path, !!blob);
  // Opening may take a while, and is a single call.
  if (blob && !isOpen) self.postMessage({ reading: ++count });
  return !!blob;
}
/** How many files were read to open the scene. */
let count = 0;

/** Takes all files away from the core. */
function forgetFiles() {
  for (const [p, found] of tried) if (found) disk.remove(p.startsWith('/') ? p : `${dirname(root)}/${p}`);
  tried.clear();
  modified.clear();
  missing.clear();
}

/** Notes what was not found, and gets what the core could not wait for. True if that was something. */
async function provideMisses(): Promise<boolean> {
  const misses = core.takeMisses().filter(isUsd);
  const found = await Promise.all(misses.filter((m) => !tried.has(m)).map(provide));
  for (const m of misses) if (!tried.get(m)) missing.add(m);
  // "a/b.usd" is first tried next to the layer that names it, then from the
  // root. It is only missing if neither worked; report it once.
  for (const [m, there] of tried) {
    if (m.startsWith('/')) continue;
    missing.delete(m);
    if (there) for (const g of missing) if (g.endsWith('/' + m)) missing.delete(g);
  }
  return found.some(Boolean);
}
const outcome = (ok: boolean, left = 0): OpenResult => {
  const diagnostics: Diagnostic[] = JSON.parse(core.takeDiagnostics());
  for (const path of disk.broken)
    diagnostics.push({ level: 'error', text: `${path} was changed by something else. Use File > Reload from disk.` });
  disk.broken.clear();
  return { ok, missing: [...missing].sort(), diagnostics, left };
};

/** How long to load payloads before the scene is shown for the first time, in ms. */
const FIRST = 1000;

/**
 * Opens the root layer, again and again until there are no more files to add.
 * @param all whether to load payloads.
 */
async function openAll(all = true): Promise<OpenResult> {
  for (;;) {
    const { ok, misses }: { ok: boolean; misses: string[] } = JSON.parse(await opening('openStage', root));
    const wanted = misses.filter((m) => isUsd(m) && !tried.has(m));
    const found = await Promise.all(wanted.map(provide));
    if (found.some(Boolean)) continue;
    for (const m of misses) if (isUsd(m)) missing.add(m);
    await provideMisses();
    if (ok && !all) return { ...outcome(ok), leftOut: core.stopLoading() };
    return outcome(ok, ok ? (await loadSome(FIRST)).left : 0);
  }
}

/** Loads payloads for a while. */
async function loadSome(ms: number): Promise<Loaded> {
  const end = performance.now() + ms;
  const loaded = new Set<string>();
  for (;;) {
    const part: Loaded = JSON.parse(await opening('loadMore', Math.max(end - performance.now(), 10)));
    if (await provideMisses()) {
      core.retryPayloads(part.loaded);
      continue;
    }
    for (const p of part.loaded) loaded.add(p);
    if (!part.left || performance.now() >= end) return { ...part, loaded: [...loaded] };
  }
}

/** Loads whatever a change to the stage newly asks for. */
async function complete(): Promise<OpenResult> {
  if (await provideMisses()) return openAll();
  // The rest of a large scene, if it is still loading, can wait.
  return outcome(true, core.wantChanged() ? (await loadSome(FIRST)).left : 0);
}

const loading = start();

// ---------------------------------------------------------------- Python

let library: Uint8Array | null = null;
/** Gets Python, which is large and not part of the core until then. */
async function getPython() {
  const get = async (u: string) => {
    const response = await fetch(url(u));
    if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
    return response;
  };
  const [module, zip] = await Promise.all([
    WebAssembly.compileStreaming(get(pythonUrl)), get(libraryUrl).then((r) => r.arrayBuffer()), loading]);
  parts.add(module);
  library = new Uint8Array(zip);
}
let python: Promise<void> | null = null;
/** Again after a failure, such as when the network is down. */
const loadPython = () => python ??= getPython().catch((e) => {
  python = null;
  throw new Error(`Python could not be loaded. ${(e as Error).message}`);
});

let running = false;
function startPython() {
  if (running) return;
  core.FS.writeFile('/python.zip', library!);
  const error = core.startPython();
  if (error) throw new Error(error);
  running = true;
}

// ---------------------------------------------------------------- hierarchy

const childrenOf = (layer: string | null, path: string): PrimRow[] =>
  JSON.parse(layer ? core.specChildren(layer, path) : core.primChildren(path));

/** Everything below a prim, level by level. Stops at a sensible size. */
function subtree(layer: string | null, path: string): Rows {
  const out: Rows = [];
  const todo = [path];
  let count = 0;
  for (let i = 0; i < todo.length && count < 50_000; ++i) {
    const rows = childrenOf(layer, todo[i]);
    out.push([todo[i], rows]);
    count += rows.length;
    for (const r of rows) if (r.kids) todo.push(r.path);
  }
  return out;
}

/** Rows that contain all words of the query, and the rows it takes to show them. */
function search(layer: string | null, query: string) {
  const { paths, more }: { paths: string[]; more: boolean } =
    JSON.parse(core.findRows(layer ?? '', query, 5000));
  const above = new Set(paths.flatMap(ancestors));
  return { paths, more, above: [...above].map((p): Rows[number] => [p, childrenOf(layer, p)]) };
}

// ---------------------------------------------------------------- editing

async function apply(e: Edit, gesture: number): Promise<EditResult> {
  const layer = ('layer' in e && e.layer) || '';
  switch (e.kind) {
    case 'value': return JSON.parse(core.setValue(layer, e.prim, e.name, e.text, e.time, gesture));
    case 'removeValue': return JSON.parse(core.removeValue(layer, e.prim, e.name, e.time ?? NaN));
    case 'metadata': return JSON.parse(await opening('setMetadata', layer, e.prim, e.prop ?? '', e.key, e.type ?? '', e.text, gesture));
    case 'removeMetadata': return JSON.parse(await opening('removeMetadata', layer, e.prim, e.prop ?? '', e.key));
    case 'addProperty': return JSON.parse(core.addProperty(layer, e.prim, e.name, e.type, e.uniform, e.text));
    case 'variant': return JSON.parse(await opening('setVariant', layer, e.prim, e.set, e.name));
    case 'addPrim': return JSON.parse(await opening('addPrim', layer, e.prim, e.name, e.type, e.asset ?? ''));
    case 'rename': return JSON.parse(await opening('renamePrim', layer, e.prim, e.name));
    case 'reparent': return JSON.parse(await opening('reparentPrim', layer, e.prim, e.to, e.time));
    case 'targets': return JSON.parse(core.setTargets(layer, e.prim, e.name, e.targets));
    case 'bind': return JSON.parse(core.bindMaterial(e.prim, e.material));
    case 'jump': return JSON.parse(await opening('jumpTo', e.step));
    case 'delete': return JSON.parse(layer ? await opening('removePrim', layer, e.prim) : await opening('deletePrim', e.prim));
    case 'addReference': return JSON.parse(await opening('addReference', layer, e.prim, e.list, e.asset, e.path));
    case 'removeReference': return JSON.parse(await opening('removeReference', layer, e.prim, e.list, e.op, e.index));
    case 'transform': return JSON.parse(core.transformPrim(e.prim, e.tool, e.by, e.step, e.time, gesture));
    case 'text': return JSON.parse(await opening('setLayerText', layer, e.text));
    case 'undo': return JSON.parse(await opening('undo'));
    case 'redo': return JSON.parse(await opening('redo'));
  }
}

// ---------------------------------------------------------------- calls

/** Characters that a text can have before the page or the core run out of memory. */
const LONGEST = 200e6;

const api = {
  version: () => core.version(),

  /** @param all whether to load payloads. */
  async open(source: Source, path: string, all = true): Promise<OpenResult> {
    core.closeStage();
    isOpen = false;
    forgetFiles();
    read = reader(source);
    root = path;
    count = 0;
    if (!(await provide(path))) return { ok: false, missing: [path], diagnostics: [] };
    const result = await openAll(all);
    isOpen = result.ok;
    return result;
  },
  /** Whether values change gradually between keys. Stays that way for all scenes. */
  setInterpolation: (linear: boolean) => core.setInterpolation(linear),
  /**
   * Reads all files of the open scene again. The session layer, the muted
   * layers and the edit target stay. Changes that were not saved are lost.
   * If the root layer cannot be read any more, the scene stays as it is.
   */
  async reload(source: Source): Promise<OpenResult> {
    const next = reader(source, true);
    const blob = await next(root);
    const failed = { ok: false, missing: [], diagnostics: [] as Diagnostic[] };
    if (!blob) return failed;
    const trial = `/tmp/webusd-trial${root.slice(root.lastIndexOf('.'))}`;
    core.FS.writeFile(trial, new Uint8Array(await blob.arrayBuffer()));
    core.takeDiagnostics();
    const readable = core.canRead(trial);
    core.FS.unlink(trial);
    if (!readable) return { ...failed, diagnostics: JSON.parse(core.takeDiagnostics()) };
    core.releaseLayers();
    forgetFiles();
    read = next;
    await provide(root);
    const result = await openAll();
    isOpen = result.ok;
    return result;
  },
  /** Makes a change. Those with the same `gesture`, if any, are undone together. */
  async edit(e: Edit, gesture = 0): Promise<EditResult & { stage?: OpenResult }> {
    core.takeMisses();
    const result = await apply(e, gesture);
    return result.ok ? { ...result, stage: await complete() } : result;
  },
  /** Runs Python code on the stage. Call loadPython() before. */
  async runPython(code: string, file: string, now: { selected: string | null; time: number }): Promise<ScriptResult & { stage?: OpenResult }> {
    startPython();
    core.takeMisses();
    const { edited, result }: { edited: boolean; result: ScriptResult } =
      JSON.parse(await opening('runPython', code, file, now.selected ? [now.selected] : [], now.time));
    return edited ? { ...result, stage: await complete() } : result;
  },
  /** What the end of the text could become, and how much of the text that replaces. */
  completePython(text: string): [found: [text: string, kind: string][], replaced: number] {
    startPython();
    return JSON.parse(core.completePython(text));
  },
  setTarget: (layer: string) => core.setTarget(layer),
  valueText: (layer: string | null, prim: string, name: string, time: number): string | null =>
    JSON.parse(core.valueText(layer ?? '', prim, name, time)),
  timeSamples: (layer: string, prim: string, name: string): { time: number; value: string; size?: number }[] =>
    JSON.parse(core.timeSamples(layer, prim, name)),
  saveInfo: (ids: string[]): SaveInfo[] => ids.map((id) => ({ id, modified: modified.get(id) })),
  /** A layer the way it goes into its file. */
  async exportLayer(id: string): Promise<Uint8Array<ArrayBuffer>> {
    await disk.hold(id);
    const file = core.exportLayer(id);
    if (!file) throw new Error(`USD could not write ${id}`);
    const data = core.FS.readFile(file);
    core.FS.unlink(file);
    return data;
  },
  /** Tells that the exported layer is now in its file. */
  markSaved(id: string, data: Uint8Array, time?: number) {
    core.markSaved(id);
    disk.add(id, new Blob([data as Uint8Array<ArrayBuffer>]));
    if (time !== undefined) modified.set(id, time);
  },
  async setLayerMuted(id: string, muted: boolean) {
    core.takeMisses();
    await opening('setLayerMuted', id, muted);
    return complete();
  },
  /** Loads some more of a scene that is too large to load at once. */
  async loadMore(ms: number): Promise<Loaded & OpenResult & { scene: Scene }> {
    const loaded = await loadSome(ms);
    const scene: Scene = JSON.parse(core.extendScene(loaded.loaded));
    core.takeChanges(); // these are all in there
    return { ...loaded, ...outcome(true, loaded.left), scene };
  },
  /** Leaves out what is not loaded yet, and tells how many payloads that are. */
  stopLoading: () => core.stopLoading(),
  /** Loads or unloads a prim, with everything below it. Null if there is nothing to. */
  async setLoaded(prim: string, on: boolean): Promise<OpenResult | null> {
    core.takeMisses();
    if (!(on ? core.loadPrim(prim) : core.unloadPrim(prim))) return null;
    return outcome(true, on ? (await loadSome(FIRST)).left : 0);
  },
  unloadedBoxes: (time: number, limit: number): UnloadedBox[] => JSON.parse(core.unloadedBoxes(time, limit)),

  stageInfo: (): StageInfo => JSON.parse(core.stageInfo()),
  layers: (): Layers => JSON.parse(core.layers()),
  /** The whole layer as .usda text, or null if that would be too long. */
  layerText(id: string): { text: string | null; size: number } {
    const size = core.textSize(id);
    return { text: size > LONGEST ? null : core.layerText(id), size };
  },
  /** What there is to read about a prim or, with a name, about a property of it. */
  documentation: (layer: string | null, prim: string, name = '') => core.documentation(layer ?? '', prim, name),
  schemaDocumentation: (type: string) => core.schemaDocumentation(type),
  changes: (): Changes => JSON.parse(core.takeChanges()),
  // These look at the composed stage, or at one layer if they are given one.
  children: (layer: string | null, paths: string[]): Rows =>
    paths.map((p) => [p, childrenOf(layer, p)]),
  subtree,
  search,
  primInfo: (path: string, time: number): PrimInfo | null => JSON.parse(core.primInfo(path, time)),
  propertyInfo: (prim: string, name: string, time: number): PropertyInfo | null =>
    JSON.parse(core.propertyInfo(prim, name, time)),
  materials: (): string[] => JSON.parse(core.materials()),
  /** The types that attributes and prims can have. */
  typeNames: (): { values: string[]; prims: string[] } => JSON.parse(core.typeNames()),
  primsTouchedBy: (layer: string): string[] => JSON.parse(core.primsTouchedBy(layer)),
  primFromSpec: (layer: string, path: string) => core.primFromSpec(layer, path),
  /** @param prim the composed prim that the spec was selected through, if any. */
  specInfo: (layer: string, path: string, prim: string | null): PrimInfo | null =>
    JSON.parse(core.specInfo(layer, path, prim ?? '')),

  /** Null for the root, which has no transform. */
  gizmoInfo: (prim: string, time: number): GizmoInfo | null => JSON.parse(core.gizmoInfo(prim, time)),
  scene: (time: number): Scene => JSON.parse(core.buildScene(time)),
  instances: (ids: number[]) => core.instances(ids),
  /** @param most how many bytes to return at once. Leaves out the last ones if there are more. */
  geometry(ids: number[], most = Infinity): Geometry[] {
    const out: Geometry[] = [];
    let size = 0;
    for (const id of ids) {
      if (size > most) break;
      let g: Geometry = { id };
      try {
        g = { id, ...core.geometry(id) };
      } catch { // no memory left
        g.failed = true;
      }
      for (const b of buffersIn(g)) size += b.byteLength;
      out.push(g);
    }
    return out;
  },
  evaluate(time: number): Frame {
    const { deformed, dynamic, ...rest } = core.evaluate(time);
    return { ...rest, dynamic: JSON.parse(dynamic), geometries: api.geometry([...deformed]) };
  },
  material: (path: string, time: number): MaterialInfo =>
    JSON.parse(core.materialInfo(path, time)),
  /** A texture or other plain file, also from inside a .usdz package. */
  async asset(path: string): Promise<Blob | null> {
    if (!path.includes('[')) return read(path);
    const bytes = core.readAsset(path);
    return bytes && new Blob([bytes as Uint8Array<ArrayBuffer>]);
  },
};
/** These do not wait for other calls, and others do not wait for them. */
const apart = { loadPython };
export type Api = typeof api & typeof apart;

/** Buffers to hand over instead of copying. */
function buffersIn(value: unknown, out: Set<ArrayBuffer> = new Set()): Set<ArrayBuffer> {
  if (ArrayBuffer.isView(value)) out.add(value.buffer as ArrayBuffer);
  else if (Array.isArray(value) || (value && Object.getPrototypeOf(value) === Object.prototype))
    for (const v of Object.values(value as object)) if (typeof v === 'object') buffersIn(v, out);
  return out;
}

// One call at a time: the core has a single stage and a single thread.
let queue: Promise<unknown> = Promise.resolve();
/** Calls that work without an open stage. All others would crash the core. */
const ANYTIME = new Set<keyof Api>(['version', 'open', 'asset', 'setInterpolation']);
let isOpen = false;

self.onmessage = ({ data }: MessageEvent<{ id: number; name: keyof Api; args: never[] }>) => {
  if (data.name in apart) {
    apart[data.name as keyof typeof apart]().then(
      () => self.postMessage({ id: data.id }),
      (e: Error) => self.postMessage({ id: data.id, error: e.message }));
    return;
  }
  queue = queue.then(async () => {
    try {
      core = await loading;
      if (!isOpen && !ANYTIME.has(data.name)) throw new Error('No scene is open');
      const result = await (api[data.name as keyof typeof api] as (...a: never[]) => unknown)(...data.args);
      const binary = data.name === 'geometry' || data.name === 'evaluate' || data.name === 'instances';
      // What USD said about it, unless that is part of the result.
      const log: Diagnostic[] = JSON.parse(core.takeDiagnostics());
      self.postMessage({ id: data.id, result, log },
        { transfer: binary ? [...buffersIn(result)] : [] });
    } catch (e) {
      let error = e instanceof Error ? e.message : String(e);
      if (e instanceof WebAssembly.Exception) error = core.getExceptionMessage(e).join(': ');
      self.postMessage({ id: data.id, error });
    }
  });
};
