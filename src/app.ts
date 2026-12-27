// What the app currently shows, and everything the user can make it do.
import { batch, computed, signal } from '@preact/signals';
import { usd } from './core/client';
import type { Diagnostic, LayerNode, Layers, OpenResult, StageInfo } from './core/types';
import * as intake from './files/intake';
import type { Choice, Target } from './files/intake';
import { Viewport } from './viewport/viewport';

export const phase = signal<'empty' | 'loading' | 'ready'>('empty');
export const progress = signal('');
/** A message the user has to see. Shown until dismissed. */
export const notice = signal<string | null>(null);
export const target = signal<Target | null>(null);
/** A folder with several scenes, waiting for the user to pick one. */
export const choice = signal<Choice | null>(null);

export const stage = signal<StageInfo | null>(null);
export const layers = signal<Layers | null>(null);
export const missing = signal<string[]>([]);
export const diagnostics = signal<Diagnostic[]>([]);
export const unsupported = signal<{ path: string; type: string }[]>([]);
export const missingTextures = signal<string[]>([]);
export const plainMaterials = signal<string[]>([]);
/** Changes whenever the composed stage does, so that panels read it again. */
export const revision = signal(0);

/** The layer shown on its own, or null for the composed scene. */
export const layer = signal<string | null>(null);
/** Selected prim of the composed stage. */
export const selected = signal<string | null>(null);
/** Selected prim spec while a single layer is shown. */
export const selectedSpec = signal<string | null>(null);

export const time = signal(NaN);
export const playing = signal(false);

export const cameras = signal<string[]>([]);
export const camera = signal<string | null>(null);
export const purposes = signal<Set<string>>(new Set());
export const sceneLights = signal(true);
export const hasLights = signal(false);
export const grid = signal(true);

export let viewport: Viewport;

export function createViewport(host: HTMLElement) {
  viewport = new Viewport(host, {
    onPick: (path) => void pick(path),
    onLeaveCamera: () => { camera.value = null; },
    onMaterials: ({ missing, unsupported: plain }) => {
      if (missing.size !== missingTextures.value.length) missingTextures.value = [...missing];
      if (plain.size !== plainMaterials.value.length) plainMaterials.value = [...plain];
    },
    onProgress: (done, total) => {
      progress.value = done < total ? `Loading geometry, ${done} of ${total}` : '';
    },
  });
}

export const fileName = computed(() => target.value?.root.split('/').at(-1) ?? '');

/** Path without the mount, the way the user knows it. */
export function shortPath(path: string): string {
  const mount = target.value?.source.mount;
  return mount && path.startsWith(mount + '/') ? path.slice(mount.length + 1) : path;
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
    notice.value = `Something went wrong: ${(e as Error).message}`;
    console.error(e);
  }
}

/** Runs one of the intake functions and opens what comes out of it. */
export const open = (from: () => Promise<Target | Choice | null>) => run(async () => {
  const result = await from();
  if (!result) return;
  if ('scenes' in result) {
    if (result.scenes.length) choice.value = result;
    else notice.value = 'There are no USD files in there.';
    return;
  }
  await load(result);
});

export const choose = (path: string) => {
  const from = choice.value!;
  choice.value = null;
  void run(() => load(intake.openChoice(from, path)));
};

/** Asks for the folder around the open file, to find what it refers to. */
export const giveFolder = () => run(async () => {
  const file = target.value?.file;
  if (!file) return;
  const result = await intake.pickFolderFor(file);
  if (result === 'outside')
    notice.value = `That folder does not contain ${file.name}. Pick the one it is in, or one further up.`;
  else if (result) await load(result);
});

async function load(next: Target) {
  batch(() => {
    phase.value = 'loading';
    progress.value = 'Loading layers';
    notice.value = null;
    playing.value = false;
    stage.value = null;
    layers.value = null;
    layer.value = selected.value = selectedSpec.value = camera.value = null;
    target.value = next;
  });
  viewport.clear();
  viewport.setGhosts(null);
  const result = await usd.open(next.source, next.root);
  if (target.value !== next) return; // another file was opened meanwhile
  if (!result.ok) {
    phase.value = 'empty';
    target.value = null;
    progress.value = '';
    const why = result.diagnostics.find((d) => d.level !== 'warning')?.text;
    notice.value = `${next.root.split('/').at(-1)} could not be opened.${why ? ' ' + why : ''}`;
    return;
  }
  const info = await usd.stageInfo();
  time.value = info.hasTime ? info.start : NaN;
  await show(result, info, false);
}

/** Brings every panel and the viewport up to date with the stage. */
async function show(result: OpenResult, info: StageInfo, keepView: boolean) {
  const all = await usd.layers();
  batch(() => {
    stage.value = info;
    layers.value = all;
    missing.value = result.missing;
    diagnostics.value = result.diagnostics;
    phase.value = 'ready';
    revision.value++;
  });
  progress.value = 'Loading geometry';
  const scene = await usd.scene(time.value);
  unsupported.value = scene.unsupported;
  missingTextures.value = [];
  plainMaterials.value = [];
  await viewport.load(scene, info, time.value, keepView);
  batch(() => {
    progress.value = '';
    cameras.value = viewport.cameras;
    purposes.value = viewport.getPurposes();
    hasLights.value = viewport.hasLights;
  });
  if (camera.value) viewport.setCamera(camera.value);
  await updateGhosts();
}

const change = (action: () => Promise<OpenResult>) => run(async () => {
  playing.value = false;
  const result = await action();
  await show(result, await usd.stageInfo(), true);
});
export const setVariant = (prim: string, set: string, name: string) =>
  change(() => usd.setVariant(prim, set, name));
export const setMuted = (id: string, muted: boolean) =>
  change(() => usd.setLayerMuted(id, muted));

// ---------------------------------------------------------------- selection

export function select(path: string | null) {
  selected.value = path;
  viewport.select(path);
}

/** Selects a prim spec, and the composed prim that it ends up in. */
export async function selectSpec(path: string | null) {
  selectedSpec.value = path;
  const id = layer.value;
  if (!id || !path) return select(null);
  const prim = await usd.primFromSpec(id, path);
  if (layer.value === id && selectedSpec.value === path) select(prim || null);
}

async function pick(path: string | null) {
  select(path);
  if (layer.value) selectedSpec.value = path && (await specOf(path, layer.value));
}

/** The place in a layer where a composed prim gets its opinions from. */
async function specOf(path: string, id: string): Promise<string | null> {
  const info = await usd.primInfo(path, time.value);
  return info?.stack?.find((o) => o.layer === id)?.path ?? null;
}

/** Shows one layer on its own, or the composed scene again. */
export async function focusLayer(id: string | null, spec?: string) {
  const at = spec ?? (id && selected.value ? await specOf(selected.value, id) : null);
  batch(() => {
    layer.value = id;
    selectedSpec.value = at;
  });
  if (spec) await selectSpec(spec);
  await updateGhosts();
}

async function updateGhosts() {
  const id = layer.value;
  const keep = id && new Set(await usd.primsTouchedBy(id));
  if (layer.value === id) viewport.setGhosts(keep || null);
}

// ---------------------------------------------------------------- time

let busy = false;
/** Moves to a time. Skips the ones that come while the last is being drawn. */
export async function setTime(t: number) {
  time.value = t;
  if (busy) return;
  busy = true;
  try {
    let shown = NaN;
    while (time.value !== shown && !Number.isNaN(time.value)) {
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
export const openSample = () => open(async () => intake.openUrl('sample/scene.usda'));
