// Runs OpenUSD off the main thread. Every method in `api` can be called from
// the page through client.ts.
import coreUrl from '../../native/dist/webusd.js?url';
import wasmUrl from '../../native/dist/webusd.wasm?url';
import { reader, type ReadFile } from '../files/sources';
import { ancestors } from './paths';
import { runScript, type ScriptResult } from './script';
import type {
  Changes, Diagnostic, Edit, EditResult, Frame, Geometry, GizmoInfo, Layers, MaterialInfo, OpenResult, PrimInfo, PrimRow,
  PropertyInfo, Rows, SaveInfo, Scene, Source, StageInfo,
} from './types';

/** The functions bound in native/src/main.cpp. Strings hold JSON. */
interface Core {
  FS: {
    mkdirTree(path: string): void;
    writeFile(path: string, data: Uint8Array): void;
    unlink(path: string): void;
    readFile(path: string): Uint8Array<ArrayBuffer>;
  };
  getExceptionMessage(e: unknown): [string, string];
  init(): void;
  version(): string;
  openStage(path: string): string;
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
  setMetadata(layer: string, prim: string, key: string, text: string, gesture: number): string;
  removeMetadata(layer: string, prim: string, key: string): string;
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
  beginGroup(label: string): void;
  endGroup(keep: boolean): void;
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
  layerText(id: string, full: boolean): string;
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
  evaluate(time: number): Omit<Frame, 'geometries' | 'dynamic'> & {
    deformed: Int32Array;
    dynamic: string;
  };
  materialInfo(path: string, time: number): string;
}

const loading: Promise<Core> = (async () => {
  const url = (u: string) => new URL(u, self.location.href).href;
  const { default: create } = await import(/* @vite-ignore */ url(coreUrl));
  const core: Core = await create({ locateFile: () => url(wasmUrl) });
  core.init();
  return core;
})();
let core: Core;

// ---------------------------------------------------------------- files

const isUsd = (path: string) => /\.(usd|usda|usdc|usdz)$/i.test(path);
const dirname = (path: string) => path.slice(0, path.lastIndexOf('/'));

let read: ReadFile = async () => null;
let root = '';
/** What became of every USD file asked for so far. */
const tried = new Map<string, boolean>();
let missing: string[] = [];
/** When the files on disk were last changed, as of when they were read. */
const modified = new Map<string, number>();

/** Copies a file into the core's file system. False if there is no such file. */
async function provide(path: string): Promise<boolean> {
  // A path without "./" may also be meant relative to the root layer.
  const full = path.startsWith('/') ? path : `${dirname(root)}/${path}`;
  const blob = await read(full);
  if (blob) {
    core.FS.mkdirTree(dirname(full));
    core.FS.writeFile(full, new Uint8Array(await blob.arrayBuffer()));
    if (blob instanceof File) modified.set(full, blob.lastModified);
  }
  tried.set(path, !!blob);
  return !!blob;
}

/** Empties the core's file system. */
function forgetFiles() {
  for (const [p, found] of tried) {
    const full = p.startsWith('/') ? p : `${dirname(root)}/${p}`;
    if (found) try { core.FS.unlink(full); } catch { /* already gone */ }
  }
  tried.clear();
  modified.clear();
}

/**
 * Opens the root layer again and again, each time with the files that the last
 * attempt was missing, until there is nothing left to add.
 */
async function openUntilComplete(): Promise<OpenResult> {
  for (;;) {
    const { ok, misses }: { ok: boolean; misses: string[] } = JSON.parse(core.openStage(root));
    const wanted = misses.filter((m) => isUsd(m) && !tried.has(m));
    const found = await Promise.all(wanted.map(provide));
    if (!found.some(Boolean)) {
      const gone = new Set(misses.filter(isUsd));
      // "a/b.usd" is first tried next to the layer that names it, then from the
      // root. It is only missing if neither worked; report it once.
      for (const m of misses) {
        if (m.startsWith('/')) continue;
        gone.delete(m);
        if (tried.get(m)) for (const g of gone) if (g.endsWith('/' + m)) gone.delete(g);
      }
      missing = [...gone].sort();
      return { ok, missing, diagnostics: JSON.parse(core.takeDiagnostics()) };
    }
  }
}

/** Loads whatever a change to the stage newly asks for. */
async function complete(): Promise<OpenResult> {
  const wanted = core.takeMisses().filter((m) => isUsd(m) && !tried.has(m));
  const found = await Promise.all(wanted.map(provide));
  if (found.some(Boolean)) return openUntilComplete();
  missing = [...new Set([...missing, ...wanted.filter((m) => m.startsWith('/'))])].sort();
  return { ok: true, missing, diagnostics: JSON.parse(core.takeDiagnostics()) };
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

function apply(e: Edit, gesture: number): EditResult {
  const layer = ('layer' in e && e.layer) || '';
  switch (e.kind) {
    case 'value': return JSON.parse(core.setValue(layer, e.prim, e.name, e.text, e.time, gesture));
    case 'removeValue': return JSON.parse(core.removeValue(layer, e.prim, e.name, e.time ?? NaN));
    case 'metadata': return JSON.parse(core.setMetadata(layer, e.prim, e.key, e.text, gesture));
    case 'removeMetadata': return JSON.parse(core.removeMetadata(layer, e.prim, e.key));
    case 'variant': return JSON.parse(core.setVariant(layer, e.prim, e.set, e.name));
    case 'addPrim': return JSON.parse(core.addPrim(layer, e.prim, e.name, e.type, e.asset ?? ''));
    case 'rename': return JSON.parse(core.renamePrim(layer, e.prim, e.name));
    case 'reparent': return JSON.parse(core.reparentPrim(layer, e.prim, e.to, e.time));
    case 'targets': return JSON.parse(core.setTargets(layer, e.prim, e.name, e.targets));
    case 'bind': return JSON.parse(core.bindMaterial(e.prim, e.material));
    case 'jump': return JSON.parse(core.jumpTo(e.step));
    case 'delete': return JSON.parse(layer ? core.removePrim(layer, e.prim) : core.deletePrim(e.prim));
    case 'addReference': return JSON.parse(core.addReference(layer, e.prim, e.list, e.asset, e.path));
    case 'removeReference': return JSON.parse(core.removeReference(layer, e.prim, e.list, e.op, e.index));
    case 'transform': return JSON.parse(core.transformPrim(e.prim, e.tool, e.by, e.step, e.time, gesture));
    case 'undo': return JSON.parse(core.undo());
    case 'redo': return JSON.parse(core.redo());
  }
}

// ---------------------------------------------------------------- calls

const api = {
  version: () => core.version(),

  async open(source: Source, path: string): Promise<OpenResult> {
    core.closeStage();
    isOpen = false;
    forgetFiles();
    read = reader(source);
    root = path;
    if (!(await provide(path))) return { ok: false, missing: [path], diagnostics: [] };
    const result = await openUntilComplete();
    isOpen = result.ok;
    return result;
  },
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
    const result = await openUntilComplete();
    isOpen = result.ok;
    return result;
  },
  /** Makes a change. Those with the same `gesture`, if any, are undone together. */
  async edit(e: Edit, gesture = 0): Promise<EditResult & { stage?: OpenResult }> {
    core.takeMisses();
    const result = apply(e, gesture);
    return result.ok ? { ...result, stage: await complete() } : result;
  },
  /** Runs what was typed into the console. */
  async script(code: string, now: { selected: string | null; time: number }): Promise<ScriptResult & { stage?: OpenResult }> {
    core.takeMisses();
    const result = runScript(core, code, { ...now, folder: dirname(root) });
    // A failed one is taken back, but USD still has to be drawn again.
    return result.edited ? { ...result, stage: await complete() } : result;
  },
  setTarget: (layer: string) => core.setTarget(layer),
  valueText: (layer: string | null, prim: string, name: string, time: number): string | null =>
    JSON.parse(core.valueText(layer ?? '', prim, name, time)),
  timeSamples: (layer: string, prim: string, name: string): { time: number; value: string; size?: number }[] =>
    JSON.parse(core.timeSamples(layer, prim, name)),
  saveInfo: (ids: string[]): SaveInfo[] => ids.map((id) => ({ id, modified: modified.get(id) })),
  /** A layer the way it goes into its file. */
  exportLayer(id: string): Uint8Array<ArrayBuffer> {
    const file = core.exportLayer(id);
    if (!file) throw new Error(`USD could not write ${id}`);
    const data = core.FS.readFile(file);
    core.FS.unlink(file);
    return data;
  },
  /** Tells that the exported layer is now in its file. */
  markSaved(id: string, data: Uint8Array, time?: number) {
    core.markSaved(id);
    core.FS.writeFile(id, data);
    if (time !== undefined) modified.set(id, time);
  },
  setLayerMuted(id: string, muted: boolean) {
    core.takeMisses();
    core.setLayerMuted(id, muted);
    return complete();
  },

  stageInfo: (): StageInfo => JSON.parse(core.stageInfo()),
  layers: (): Layers => JSON.parse(core.layers()),
  layerText: (id: string, full: boolean): { text: string; elided: number } =>
    JSON.parse(core.layerText(id, full)),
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
  primsTouchedBy: (layer: string): string[] => JSON.parse(core.primsTouchedBy(layer)),
  primFromSpec: (layer: string, path: string) => core.primFromSpec(layer, path),
  /** @param prim the composed prim that the spec was selected through, if any. */
  specInfo: (layer: string, path: string, prim: string | null): PrimInfo | null =>
    JSON.parse(core.specInfo(layer, path, prim ?? '')),

  /** Null for the root, which has no transform. */
  gizmoInfo: (prim: string, time: number): GizmoInfo | null => JSON.parse(core.gizmoInfo(prim, time)),
  scene: (time: number): Scene => JSON.parse(core.buildScene(time)),
  geometry: (ids: number[]): Geometry[] => ids.map((id) => ({ id, ...core.geometry(id) })),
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
export type Api = typeof api;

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
const ANYTIME = new Set<keyof Api>(['version', 'open', 'asset']);
let isOpen = false;

self.onmessage = ({ data }: MessageEvent<{ id: number; name: keyof Api; args: never[] }>) => {
  queue = queue.then(async () => {
    try {
      core = await loading;
      if (!isOpen && !ANYTIME.has(data.name)) throw new Error('No scene is open');
      const result = await (api[data.name] as (...a: never[]) => unknown)(...data.args);
      const binary = data.name === 'geometry' || data.name === 'evaluate';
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
