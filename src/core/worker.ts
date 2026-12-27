// Runs OpenUSD off the main thread. Every method in `api` can be called from
// the page through client.ts.
import coreUrl from '../../native/dist/webusd.js?url';
import wasmUrl from '../../native/dist/webusd.wasm?url';
import { reader, type ReadFile } from '../files/sources';
import type {
  Diagnostic, Frame, Geometry, Layers, MaterialInfo, OpenResult, PrimInfo, PrimRow,
  PropertyInfo, Scene, Source, StageInfo,
} from './types';

/** The functions bound in native/src/main.cpp. Strings hold JSON. */
interface Core {
  FS: {
    mkdirTree(path: string): void;
    writeFile(path: string, data: Uint8Array): void;
    unlink(path: string): void;
  };
  getExceptionMessage(e: unknown): [string, string];
  init(): void;
  version(): string;
  openStage(path: string): string;
  closeStage(): void;
  takeMisses(): string[];
  takeDiagnostics(): string;
  readAsset(path: string): Uint8Array | null;
  setVariant(prim: string, set: string, name: string): boolean;
  stageInfo(): string;
  layers(): string;
  setLayerMuted(id: string, muted: boolean): string;
  layerText(id: string, full: boolean): string;
  primChildren(path: string): string;
  findPrims(query: string, limit: number): string;
  primInfo(path: string, time: number): string;
  propertyInfo(prim: string, name: string, time: number): string;
  primsTouchedBy(layer: string): string;
  primFromSpec(layer: string, path: string): string;
  specChildren(layer: string, path: string): string;
  specInfo(layer: string, path: string): string;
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

/** Copies a file into the core's file system. False if there is no such file. */
async function provide(path: string): Promise<boolean> {
  // A path without "./" may also be meant relative to the root layer.
  const full = path.startsWith('/') ? path : `${dirname(root)}/${path}`;
  const blob = await read(full);
  if (blob) {
    core.FS.mkdirTree(dirname(full));
    core.FS.writeFile(full, new Uint8Array(await blob.arrayBuffer()));
  }
  tried.set(path, !!blob);
  return !!blob;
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
      return { ok, missing: [...gone].sort(), diagnostics: JSON.parse(core.takeDiagnostics()) };
    }
  }
}

/** Loads whatever a change to the stage newly asks for. */
async function complete(): Promise<OpenResult> {
  const wanted = core.takeMisses().filter((m) => isUsd(m) && !tried.has(m));
  const found = await Promise.all(wanted.map(provide));
  if (found.some(Boolean)) return openUntilComplete();
  return { ok: true, missing: [], diagnostics: JSON.parse(core.takeDiagnostics()) };
}

// ---------------------------------------------------------------- calls

const api = {
  version: () => core.version(),

  async open(source: Source, path: string): Promise<OpenResult> {
    core.closeStage();
    isOpen = false;
    for (const [p, found] of tried) {
      const full = p.startsWith('/') ? p : `${dirname(root)}/${p}`;
      if (found) try { core.FS.unlink(full); } catch { /* already gone */ }
    }
    tried.clear();
    read = reader(source);
    root = path;
    if (!(await provide(path))) return { ok: false, missing: [path], diagnostics: [] };
    const result = await openUntilComplete();
    isOpen = result.ok;
    return result;
  },
  setVariant(prim: string, set: string, name: string) {
    core.takeMisses();
    core.setVariant(prim, set, name);
    return complete();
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
  primChildren: (path: string): PrimRow[] => JSON.parse(core.primChildren(path)),
  findPrims: (query: string): PrimRow[] => JSON.parse(core.findPrims(query, 500)),
  primInfo: (path: string, time: number): PrimInfo | null => JSON.parse(core.primInfo(path, time)),
  propertyInfo: (prim: string, name: string, time: number): PropertyInfo | null =>
    JSON.parse(core.propertyInfo(prim, name, time)),
  primsTouchedBy: (layer: string): string[] => JSON.parse(core.primsTouchedBy(layer)),
  primFromSpec: (layer: string, path: string) => core.primFromSpec(layer, path),
  specChildren: (layer: string, path: string): PrimRow[] =>
    JSON.parse(core.specChildren(layer, path)),
  specInfo: (layer: string, path: string): PrimInfo | null =>
    JSON.parse(core.specInfo(layer, path)),

  scene: (time: number): Scene => JSON.parse(core.buildScene(time)),
  geometry: (ids: number[]): Geometry[] => ids.map((id) => ({ id, ...core.geometry(id) })),
  evaluate(time: number): Frame {
    const { deformed, dynamic, ...rest } = core.evaluate(time);
    return { ...rest, dynamic: JSON.parse(dynamic), geometries: api.geometry([...deformed]) };
  },
  material: (path: string, time: number): MaterialInfo =>
    JSON.parse(core.materialInfo(path, time)),
  diagnostics: (): Diagnostic[] => JSON.parse(core.takeDiagnostics()),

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
const ANYTIME = new Set<keyof Api>(['version', 'open', 'asset', 'diagnostics']);
let isOpen = false;

self.onmessage = ({ data }: MessageEvent<{ id: number; name: keyof Api; args: never[] }>) => {
  queue = queue.then(async () => {
    try {
      core = await loading;
      if (!isOpen && !ANYTIME.has(data.name)) throw new Error('No scene is open');
      const result = await (api[data.name] as (...a: never[]) => unknown)(...data.args);
      const binary = data.name === 'geometry' || data.name === 'evaluate';
      self.postMessage({ id: data.id, result },
        { transfer: binary ? [...buffersIn(result)] : [] });
    } catch (e) {
      let error = e instanceof Error ? e.message : String(e);
      if (e instanceof WebAssembly.Exception) error = core.getExceptionMessage(e).join(': ');
      self.postMessage({ id: data.id, error });
    }
  });
};
