// Puts changed layers into files: over the originals on disk where the browser
// can, or as downloads.
import { computed, signal } from '@preact/signals';
import { drafts, focusLayer, inTurn, layer, layerNames, layers, say, setAsText, shortPath, target } from './app';
import { usd } from './core/client';
import type { SaveInfo } from './core/types';
import { applyText, edit } from './edits';
import { allowed, canSaveAs, saveAs, writeTo } from './files/intake';
import type { Target } from './files/intake';
import { fileHandle } from './files/sources';
import { zip } from './files/zip';

/** Layers with changes that are in no file yet, also those that only exist as text. */
export const unsaved = computed(() => [...new Set([...layers.value?.unsaved ?? [], ...drafts.value.keys()])]);

export interface SavePlan {
  layers: (SaveInfo & {
    /** The file on disk is not the one that was opened any more. */
    changedOnDisk: boolean;
    /** There is no file yet. */
    isNew: boolean;
  })[];
  error?: string;
}
/** Set while the dialog that asks about saving is open. */
export const plan = signal<SavePlan | null>(null);
/** The scene whose files the user agreed to change. */
let agreed: Target | null = null;

/** Whether the files of the scene can be written to. */
export const canWrite = computed(() => target.value?.source.kind === 'folder' || !!target.value?.file);

/** @param create makes the file if there is none. */
const handleOf = (from: Target, id: string, create = false) =>
  from.file && id === from.root ? Promise.resolve(from.file) : fileHandle(from.source, id, create);

async function lookAt(ids: string[]): Promise<SavePlan> {
  const from = target.value!;
  const infos = await usd.saveInfo(ids);
  return {
    layers: await Promise.all(infos.map(async (info) => {
      const file = canWrite.value
        ? await handleOf(from, info.id).then((h) => h?.getFile()).catch(() => undefined) : undefined;
      return { ...info, isNew: canWrite.value && !file, changedOnDisk: !!file && file.lastModified !== info.modified };
    })),
  };
}

/**
 * Saves right away if the user already agreed to it, and asks otherwise.
 * @param only a single layer, instead of all that have changed.
 */
export async function save(only?: string) {
  // Take over what is being typed.
  (document.activeElement as HTMLElement | null)?.blur();
  for (const id of drafts.value.keys()) {
    if ((only && id !== only) || (await applyText(id))) continue;
    // The user has to see what is wrong with it.
    if (layer.value !== id) await focusLayer(id);
    return setAsText(true);
  }
  await inTurn(async () => {
    const ids = unsaved.value.filter((id) => !only || id === only);
    if (!ids.length) {
      if (target.value) say('There is nothing to save.');
      return;
    }
    const next = await lookAt(ids);
    if (canWrite.value && agreed === target.value && !next.layers.some((l) => l.changedOnDisk)) await write(next);
    else plan.value = next;
  });
}

/** Overwrites the files on disk. Has to come from a click, to ask for access. */
export async function saveToDisk() {
  const { source, file } = target.value!;
  const now = plan.value!;
  if (!(await allowed(source.kind === 'folder' ? source.handle : file!, 'readwrite'))) {
    plan.value = { ...now, error: 'The browser did not get permission to change these files.' };
    return;
  }
  agreed = target.value;
  plan.value = null;
  await inTurn(() => write(now));
}

async function write(from: SavePlan) {
  const done: string[] = [];
  try {
    for (const { id } of from.layers) {
      const handle = await handleOf(target.value!, id, true);
      if (!handle) throw new Error(target.value!.file ? 'You opened a single file, so the browser cannot write others next to it. Open the folder instead, or download the layers.'
        : 'It is not in the folder you opened.');
      const data = await usd.exportLayer(id);
      await writeTo(handle, data);
      await usd.markSaved(id, data, (await handle.getFile()).lastModified);
      done.push(id);
    }
    say(`Saved ${names(done)}.`);
  } catch (e) {
    const failed = from.layers[done.length].id;
    plan.value = {
      layers: from.layers.slice(done.length),
      error: `${names([failed])} could not be saved. ${(e as Error).message}`,
    };
  }
  layers.value = await usd.layers();
}

/** Hands out the changed layers: one as it is, several as a .zip with their folders. */
export async function download() {
  const ids = plan.value!.layers.map((l) => l.id);
  plan.value = null;
  await inTurn(async () => {
    const files = await Promise.all(ids.map(async (id) =>
      ({ path: shortPath(id).replace(/^\//, ''), data: await usd.exportLayer(id) })));
    const scene = target.value!.root.split('/').at(-1)!.replace(/\.\w+$/, '');
    const [blob, name] = files.length === 1 ? [new Blob([files[0].data]), ids[0].split('/').at(-1)!]
      : [await zip(files), `${scene}-changed-layers.zip`];
    hand(blob, name);
    for (let i = 0; i < ids.length; ++i) await usd.markSaved(ids[i], files[i].data);
    layers.value = await usd.layers();
    say(`Downloaded ${ids.length === 1 ? name : `${ids.length} layers as ${name}`}.`);
  });
}

/**
 * Writes a copy of a layer into another file, and offers to use that from now on.
 * @param slot where the layer is listed as a sublayer, if it is.
 */
export async function saveLayerAs(id: string, slot?: { parent: string; index: number }) {
  if (!(await applyText(id))) return;
  const old = layerNames.value.get(id) ?? id.split('/').at(-1)!;
  const suggested = layers.value!.stack[0].id === id ? 'session.usda' : id.split('/').at(-1)!.replace(/\]$/, '');
  const handle = canSaveAs ? await saveAs(suggested) : null;
  if (canSaveAs && !handle) return; // changed their mind
  await inTurn(async () => {
    const { source } = target.value!, name = handle?.name ?? suggested;
    const inside = handle && source.kind === 'folder' ? await source.handle.resolve(handle) : null;
    const path = inside && `${source.mount}/${inside.join('/')}`;
    if (path && path !== id && layerNames.value.has(path)) return say(`${name} is part of this scene. Choose another file, or it would be lost.`, undefined, 'warning');
    const data = await usd.exportLayer(id, path ?? name);
    if (handle) await writeTo(handle, data);
    else hand(new Blob([data]), name);
    if (path === id) {
      await usd.markSaved(id, data, (await handle!.getFile()).lastModified);
      layers.value = await usd.layers();
      return say(`Saved ${old}.`);
    }
    say(`Saved a copy of ${old} as ${name}.`, path && slot
      ? { label: `Use it instead of ${old}`, run: () => void edit({ kind: 'swapSublayer', layer: slot.parent, index: slot.index, path }) } : undefined);
  });
}

/** Writes the whole scene into one new file, without references. */
export async function exportScene() {
  const scene = target.value!.root.split('/').at(-1)!.replace(/\.\w+$/, '');
  const handle = canSaveAs ? await saveAs(`${scene}-flat.usdc`) : null;
  if (canSaveAs && !handle) return; // changed their mind
  await inTurn(async () => {
    const name = handle?.name ?? `${scene}-flat.usdc`;
    const data = await usd.exportStage(name.endsWith('.usdc') ? 'usdc' : 'usda');
    if (handle) await writeTo(handle, data);
    else hand(new Blob([data]), name);
    say(`Exported the scene as ${name}.`);
  });
}
/** Lets the browser download something. */
function hand(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

const names = (ids: string[]) =>
  ids.length > 3 ? `${ids.length} layers` : ids.map((id) => id.split('/').at(-1)).join(', ');

// The browser then asks if the user really wants to leave.
addEventListener('beforeunload', (e) => { if (unsaved.value.length) e.preventDefault(); });
