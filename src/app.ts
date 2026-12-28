// What the app currently shows, and everything the user can make it do.
import { batch, computed, signal } from '@preact/signals';
import { report, usd } from './core/client';
import { ancestors, isUnder } from './core/paths';
import type { LayerNode, Layers, OpenResult, Scene, StageInfo } from './core/types';
import * as intake from './files/intake';
import type { Choice, Target } from './files/intake';
import * as gizmo from './gizmo';
import { Hierarchy } from './hierarchy';
import { log, logOnce, startOver } from './log';
import { Viewport } from './viewport/viewport';

export const phase = signal<'empty' | 'loading' | 'ready'>('empty');
export const progress = signal('');
/** A message the user has to see. Shown until dismissed. */
export const notice = signal<string | null>(null);
export const target = signal<Target | null>(null);
/** A short remark on what was just done. Goes away by itself. */
export const toast = signal<{ text: string; action?: { label: string; run: () => void } } | null>(null);
/** Set while the user decides if unsaved changes may be lost. */
export const leaving = signal<{ reloading: boolean; decide: (yes: boolean) => void } | null>(null);
/** A folder with several scenes, waiting for the user to pick one. */
export const choice = signal<Choice | null>(null);

export const stage = signal<StageInfo | null>(null);
export const layers = signal<Layers | null>(null);
export const missing = signal<string[]>([]);
/** Changes whenever the composed stage does, so that panels read it again. */
export const revision = signal(0);

/** The layer shown on its own, or null for the composed scene. */
export const layer = signal<string | null>(null);
/** The layer the user went for last. Ahead of `layer` while that is prepared. */
export const nextLayer = signal<string | null>(null);
/** Selected prim of the composed stage. Without one, the layer itself is selected. */
export const selected = signal<string | null>(null);
/** Selected prim spec while a single layer is shown. */
export const selectedSpec = signal<string | null>(null);
export const hierarchy = signal<Hierarchy | null>(null);
/** What is typed into the search field of the hierarchy. */
export const search = signal('');
/** How many changes are under way. */
export const working = signal(0);

export const time = signal(NaN);
export const playing = signal(false);

export const cameras = signal<string[]>([]);
export const camera = signal<string | null>(null);
export const purposes = signal<Set<string>>(new Set());
export const sceneLights = signal(true);
export const hasLights = signal(false);
export const grid = signal(true);
export const frustums = signal(true);
/** Whether showing a layer also makes it the one that edits go to. */
export const targetFollows = signal(localStorage.getItem('targetFollows') === 'true');

export let viewport: Viewport;

export function createViewport(host: HTMLElement) {
  viewport = new Viewport(host, {
    onPick: (path) => void pick(path),
    onLeaveCamera: () => { camera.value = null; },
    onDrag: (...drag) => gizmo.drag(...drag),
    onDrop: (cancelled) => void gizmo.drop(cancelled),
    onMaterials: ({ missing, unsupported }) => {
      for (const file of missing) logOnce('warning', `Texture not found: ${shortPath(file)}`, { from: '3D view' });
      for (const prim of unsupported)
        logOnce('warning', 'Drawn in grey, because it has no UsdPreviewSurface', { from: '3D view', prim });
    },
    onProgress: (done, total) => {
      progress.value = done < total ? `Loading geometry, ${done} of ${total}` : '';
    },
  });
  gizmo.start();
}

export const fileName = computed(() => target.value?.root.split('/').at(-1) ?? '');

/** Path without the mount, the way the user knows it. */
export function shortPath(path: string): string {
  const mount = target.value?.source.mount;
  return mount && path.startsWith(mount + '/') ? path.slice(mount.length + 1) : path;
}

// ---------------------------------------------------------------- messages

/** Shows a short remark, and keeps it in the console. */
export function say(text: string, action?: { label: string; run: () => void }, level: 'info' | 'warning' = 'info') {
  toast.value = { text, action };
  log(level, text);
}
/** Shows a message that stays until it is dismissed. */
function complain(text: string) {
  notice.value = text;
  log('error', text);
}
function reportStage(result: OpenResult, scene?: Scene) {
  report(result.diagnostics);
  for (const file of result.missing) logOnce('warning', `File not found: ${shortPath(file)}`, { from: 'USD' });
  for (const { type, path } of scene?.unsupported ?? [])
    logOnce('warning', `Not drawn: prims of type ${type}`, { from: '3D view', prim: path });
}

// ---------------------------------------------------------------- layer colours

/** Every layer in the order of the list on the left, with its colour. */
export const layerColors = computed(() => {
  const colors = new Map<string, string>();
  let n = 0;
  const visit = (l: LayerNode) => {
    if (!colors.has(l.id))
      colors.set(l.id, l.anonymous ? 'oklch(0.62 0 0)' : `oklch(0.76 0.13 ${(38 + 137.5 * n++) % 360})`);
    l.children.forEach(visit);
  };
  layers.value?.stack.forEach(visit);
  layers.value?.others.forEach((l) => visit({ ...l, children: [] }));
  return colors;
});
export const layerNames = computed(() => {
  const names = new Map<string, string>();
  const visit = (l: LayerNode) => { names.set(l.id, l.anonymous ? 'Session layer' : l.name); l.children.forEach(visit); };
  layers.value?.stack.forEach(visit);
  layers.value?.others.forEach((l) => names.set(l.id, l.name));
  return names;
});

// ---------------------------------------------------------------- opening

async function run(action: () => Promise<void>) {
  try {
    await action();
  } catch (e) {
    progress.value = '';
    if (phase.value === 'loading') phase.value = stage.value ? 'ready' : 'empty';
    complain(`Something went wrong: ${(e as Error).message}`);
    console.error(e);
  }
}

let line: Promise<void> = Promise.resolve();
/** Runs whatever replaces the scene, the layer or the hierarchy in sequence. */
export function inTurn(action: () => Promise<void>): Promise<void> {
  working.value++;
  return (line = line.then(() => run(action)).finally(() => { working.value--; }));
}

/** Runs one of the intake functions and opens what comes out of it. */
export const open = (from: () => Promise<Target | Choice | null>) => run(async () => {
  const result = await from();
  if (!result) return;
  if ('scenes' in result) {
    if (result.scenes.length) choice.value = result;
    else complain('There are no USD files in there.');
    return;
  }
  await replaceScene(result);
});

/** Opens a scene in place of the current one, if its changes are not needed. */
async function replaceScene(next: Target) {
  if (await mayDrop(false)) await inTurn(() => load(next));
}

/** Asks before unsaved changes are lost. */
async function mayDrop(reloading: boolean): Promise<boolean> {
  if (!layers.value?.unsaved.length) return true;
  const yes = await new Promise<boolean>((decide) => { leaving.value = { reloading, decide }; });
  leaving.value = null;
  return yes;
}

/** Files from an upload are copies, which the browser cannot read again. */
export const canReload = computed(() => {
  const at = target.value;
  return !!at && (at.source.kind !== 'files' || !!at.file);
});

/** Reads the files of the scene again and keeps everything else as it is. */
export async function reload() {
  const at = target.value;
  if (!at || !canReload.value || phase.value !== 'ready' || !(await mayDrop(true))) return;
  await change(async () => {
    if (at.file && at.source.kind === 'files')
      at.source = { ...at.source, files: [[at.file.name, await at.file.getFile()]] };
    const result = await usd.reload(at.source);
    if (!result.ok) {
      report(result.diagnostics);
      const why = result.diagnostics[0]?.text;
      complain(`${fileName.value} could not be read again, so nothing has changed here.${why ? ' ' + why : ''}`);
      return;
    }
    startOver();
    notice.value = null;
    say(`Reloaded ${fileName.value}.`);
    return result;
  }, true);
}

export const choose = (path: string) => {
  const from = choice.value!;
  choice.value = null;
  void run(() => replaceScene(intake.openChoice(from, path)));
};

/** Asks for the folder around the open file, to find what it refers to. */
export const giveFolder = () => run(async () => {
  const file = target.value?.file;
  if (!file) return;
  const result = await intake.pickFolderFor(file);
  if (result === 'outside')
    complain(`That folder does not contain ${file.name}. Pick the one it is in, or one further up.`);
  else if (result) await replaceScene(result);
});

/** Geometry of a scene that was just opened, still coming in. */
let arriving: Promise<void> = Promise.resolve();
/** Unfolded rows of each layer's hierarchy; the composed one is under null. */
const unfolded = new Map<string | null, Set<string>>();

async function load(next: Target) {
  batch(() => {
    phase.value = 'loading';
    progress.value = 'Loading layers';
    notice.value = toast.value = null;
    playing.value = false;
    stage.value = null;
    layers.value = null;
    missing.value = [];
    layer.value = nextLayer.value = selected.value = selectedSpec.value = camera.value = null;
    hierarchy.value = null;
    search.value = '';
    target.value = next;
  });
  startOver();
  unfolded.clear();
  renamed.length = 0;
  viewport.clear();
  viewport.setGhosts(null);
  viewport.select(null);
  const result = await usd.open(next.source, next.root);
  if (!result.ok) {
    phase.value = 'empty';
    target.value = null;
    progress.value = '';
    reportStage(result);
    const why = result.diagnostics.find((d) => d.level !== 'warning')?.text;
    complain(`${next.root.split('/').at(-1)} could not be opened.${why ? ' ' + why : ''}`);
    return;
  }
  const info = await usd.stageInfo();
  const at = info.hasTime ? info.start : NaN;
  const [all, rows] = await Promise.all([usd.layers(), readRows(null, null)]);
  batch(() => {
    time.value = at;
    stage.value = info;
    layers.value = all;
    hierarchy.value = rows;
    missing.value = result.missing;
    phase.value = 'ready';
    progress.value = 'Loading geometry';
    revision.value++;
  });
  log('info', `Opened ${shortPath(next.root)}`);
  const scene = await usd.scene(at);
  await usd.changes(); // only those from here on matter
  reportStage(result, scene);
  // The panels already work while this goes on.
  arriving = run(async () => {
    await viewport.load(scene, info, at);
    if (target.value !== next) return;
    progress.value = '';
    readViewport();
  });
}

function readViewport() {
  batch(() => {
    cameras.value = viewport.cameras;
    purposes.value = viewport.getPurposes();
    hasLights.value = viewport.hasLights;
  });
}

/** Whether a layer is still part of the scene and not muted. */
function isUsed(all: Layers, id: string): boolean {
  const has = (l: Omit<LayerNode, 'children'> & { children?: LayerNode[] }): boolean =>
    (l.id === id && !l.muted && !l.missing) || !!l.children?.some(has);
  return all.stack.some(has) || all.others.some(has);
}

/** What a change to the stage led to, and what to select then instead of what was. */
export interface Outcome extends OpenResult { goTo?: { prim?: string; spec?: string } }

/** Prims that were renamed. The selection also follows when that is undone. */
const renamed: [from: string, to: string][] = [];
/** Remembers a renamed prim, and keeps the rows below it unfolded. */
export function noteRenamed(from: string, to: string) {
  renamed.push([from, to]);
  for (const rows of unfolded.values())
    for (const p of [...rows]) if (isUnder(p, from)) rows.add(to + p.slice(from.length));
}
/** The first of the paths that a prim may have now for which `there` holds. */
async function follow(path: string | null, there: (path: string) => Promise<unknown>): Promise<string | null> {
  if (!path || (await there(path))) return path;
  for (const pair of renamed.toReversed())
    for (const [from, to] of [pair, pair.toReversed()])
      if (isUnder(path, from) && (await there(to + path.slice(from.length)))) return to + path.slice(from.length);
  return null;
}

/** True while the core is ahead of the viewport, whose items it renumbered. */
let changing = false;

/**
 * Changes the stage. The old picture and panels stay until everything is
 * ready for the new ones, and what did not change is never replaced.
 * @param action makes the change. Without a result, there was none.
 * @param reread whether textures may have changed, too.
 */
export const change = (action: () => Promise<Outcome | undefined>, reread = false) => inTurn(async () => {
  playing.value = false;
  await arriving;
  changing = true;
  const slow = setTimeout(() => { progress.value = 'Updating'; }, 300);
  const at = time.value;
  try {
    const result = await action();
    if (!result) return;
    if (!result.ok) throw new Error('USD could not open the scene again. Open it from the File menu.');
    const go = result.goTo;
    const [info, all, scene, changes, still] = await Promise.all([usd.stageInfo(), usd.layers(),
      usd.scene(at), usd.changes(), go ? null : follow(selected.value, (p) => usd.primInfo(p, at))]);
    const id = layer.value && isUsed(all, layer.value) ? layer.value : null;
    const spec = !id ? null : !go ? await follow(selectedSpec.value, (p) => usd.specInfo(id, p, null))
      : go.prim ? await specOf(go.prim, id) : go.spec ?? null;
    const prim = !go ? still : go.prim ?? ((id && spec && (await usd.primFromSpec(id, spec))) || null);
    const [rows, touched, showScene] = await Promise.all([readRows(id, id ? spec : prim),
      readTouched(id), viewport.prepare(scene, info, at, changes, reread)]);
    batch(() => {
      stage.value = info;
      layers.value = all;
      hierarchy.value = rows;
      missing.value = result.missing;
      // The user may already have gone for another layer, whose turn is next.
      if (nextLayer.value === layer.value) nextLayer.value = id;
      layer.value = id;
      selected.value = prim;
      selectedSpec.value = spec;
      revision.value++;
      showScene();
      viewport.setGhosts(touched);
      viewport.select(prim);
      readViewport();
    });
    reportStage(result, scene);
  } finally {
    clearTimeout(slow);
    progress.value = '';
    changing = false;
  }
  if (!Object.is(time.value, at)) void setTime(time.value);
});
export const setMuted = (id: string, muted: boolean) =>
  change(() => usd.setLayerMuted(id, muted));

// ---------------------------------------------------------------- selection

/** The rows of a layer, or of the composed scene, unfolded like the last time. */
async function readRows(id: string | null, reveal: string | null) {
  const rows = await Hierarchy.load(id, unfolded.get(id), search.value, reveal);
  unfolded.set(id, rows.unfolded);
  return rows;
}
const readTouched = async (id: string | null) => id ? new Set(await usd.primsTouchedBy(id)) : null;

/** Selects a composed prim. With null, the layer or the scene itself is selected. */
function select(path: string | null, spec: string | null = null) {
  batch(() => {
    selected.value = path;
    selectedSpec.value = spec;
  });
  viewport.select(path);
}

/** Selects a row of the hierarchy, or nothing. */
export async function selectRow(path: string | null) {
  const id = layer.value;
  if (!id || !path) return select(path);
  selectedSpec.value = path;
  const prim = await usd.primFromSpec(id, path);
  if (layer.value === id && selectedSpec.value === path) select(prim || null, path);
}

/** Selects what was clicked on, or the closest prim above that the layer has. */
async function pick(path: string | null) {
  const id = layer.value;
  if (!id || !path) return select(path);
  for (const p of [path, ...ancestors(path).reverse()]) {
    const spec = await specOf(p, id);
    if (layer.value !== id) return;
    if (spec) return select(p, spec);
  }
  select(null);
}

/** The place in a layer where a composed prim gets its opinions from. */
async function specOf(path: string, id: string): Promise<string | null> {
  const info = await usd.primInfo(path, time.value);
  return info?.stack?.find((o) => o.layer === id)?.path ?? null;
}

/**
 * Where the selection goes in another layer. It stays on its prim if the layer
 * says something about it, directly or through a reference, or happens to have
 * a prim at the same path. Otherwise the layer itself gets selected.
 */
async function selectionIn(id: string | null, spec?: string): Promise<[prim: string | null, spec: string | null]> {
  const prim = selected.value;
  if (!id) return [prim, null];
  if (spec) {
    const info = prim && (await usd.primInfo(prim, time.value));
    const same = info && info.stack?.some((o) => o.layer === id && o.path === spec);
    return [same ? prim : (await usd.primFromSpec(id, spec)) || null, spec];
  }
  const own = prim && (await specOf(prim, id));
  if (own) return [prim, own];
  for (const path of [selectedSpec.value, prim])
    if (path && (await usd.specInfo(id, path, null))) return [(await usd.primFromSpec(id, path)) || null, path];
  return [null, null];
}

/**
 * Shows one layer on its own, or the composed scene again.
 * @param spec a prim spec of the layer to select.
 */
export function focusLayer(id: string | null, spec?: string) {
  nextLayer.value = id;
  return inTurn(async () => {
    if (nextLayer.value !== id || !stage.value) return; // the user already moved on
    if (id && !isUsed(layers.value!, id)) {
      nextLayer.value = layer.value;
      return;
    }
    const [prim, at] = await selectionIn(id, spec);
    if (id && targetFollows.value) await usd.setTarget(id); // stays where it is if this is locked
    const [rows, touched, all] = await Promise.all([readRows(id, id ? at : prim), readTouched(id), usd.layers()]);
    batch(() => {
      layers.value = all;
      layer.value = id;
      hierarchy.value = rows;
      select(prim, at);
      viewport.setGhosts(touched);
    });
  });
}

/** Steps back: from a prim to its layer, and from there to the whole scene. */
export function stepOut() {
  if (selected.value || selectedSpec.value) select(null);
  else if (layer.value) void focusLayer(null);
}

// ---------------------------------------------------------------- time

let busy = false;
/** Moves to a time. Skips the ones that come while the last is being drawn. */
export async function setTime(t: number) {
  time.value = t;
  if (busy || changing) return;
  busy = true;
  try {
    let shown = NaN;
    while (time.value !== shown && !Number.isNaN(time.value) && !changing) {
      shown = time.value;
      const at = target.value;
      const frame = await usd.evaluate(shown);
      if (at !== target.value || phase.value !== 'ready') return;
      viewport.apply(frame);
    }
  } catch (e) {
    playing.value = false;
    console.error(e);
  } finally {
    busy = false;
  }
}

export function togglePlay() {
  const info = stage.value;
  if (!info?.hasTime) return;
  playing.value = !playing.value;
  let last = performance.now();
  const step = (now: number) => {
    if (!playing.value) return;
    const { start, end, tcps } = info;
    // Rates differ from screen to screen, so follow the clock.
    let t = time.value + (now - last) / 1000 * (tcps || 24);
    last = now;
    if (t > end) t = start;
    void setTime(t);
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// ---------------------------------------------------------------- view options

export function setCamera(path: string | null) {
  camera.value = path;
  viewport.setCamera(path);
}
export function setSceneLights(on: boolean) {
  sceneLights.value = on;
  if (stage.value) viewport.setSceneLights(on, stage.value);
}
export function setPurpose(name: string, on: boolean) {
  viewport.setPurpose(name, on);
  purposes.value = viewport.getPurposes();
}
export function setGrid(on: boolean) {
  grid.value = on;
  viewport.setGridVisible(on);
}
export function setFrustums(on: boolean) {
  frustums.value = on;
  viewport.setFrustumsVisible(on);
}
export const openSample = () => open(async () => intake.openUrl('sample/scene.usda'));
