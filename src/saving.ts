// Puts changed layers into files: over the originals on disk where the browser
// can, or as downloads.
import { computed, signal } from '@preact/signals';
import { inTurn, layers, target, toast } from './app';
import { usd } from './core/client';
import type { SaveInfo } from './core/types';
import { allowed } from './files/intake';
import type { Target } from './files/intake';
import { fileHandle } from './files/sources';

export const unsaved = computed(() => layers.value?.unsaved ?? []);

export interface SavePlan {
  layers: (SaveInfo & {
    /** The file on disk is not the one that was opened any more. */
    changedOnDisk: boolean;
  })[];
  error?: string;
}
/** Set while the dialog that asks about saving is open. */
export const plan = signal<SavePlan | null>(null);
/** The scene whose files the user agreed to change. */
let agreed: Target | null = null;

/** Whether the files of the scene can be written to. */
export const canWrite = computed(() => target.value?.source.kind === 'folder' || !!target.value?.file);

const handleOf = (from: Target, id: string) =>
  from.file && id === from.root ? Promise.resolve(from.file) : fileHandle(from.source, id);

async function lookAt(ids: string[]): Promise<SavePlan> {
  const from = target.value!;
  const infos = await usd.saveInfo(ids);
  return {
    layers: await Promise.all(infos.map(async (info) => {
      const file = canWrite.value
        ? await handleOf(from, info.id).then((h) => h?.getFile()).catch(() => undefined) : undefined;
      return { ...info, changedOnDisk: !!file && info.modified !== undefined && file.lastModified !== info.modified };
    })),
  };
}

/** Saves right away if the user already agreed to it, and asks otherwise. */
export async function save() {
  // Take over what is being typed.
  (document.activeElement as HTMLElement | null)?.blur();
  await inTurn(async () => {
    if (!unsaved.value.length) {
      if (target.value) toast.value = { text: 'There is nothing to save.' };
      return;
    }
    const next = await lookAt(unsaved.value);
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
      const handle = await handleOf(target.value!, id);
      if (!handle) throw new Error('It is not in the folder you opened.');
      const data = await usd.exportLayer(id);
      // The browser writes to a second file and only swaps it in on close.
      const out = await handle.createWritable();
      try {
        await out.write(data);
        await out.close();
      } catch (e) {
        await out.abort().catch(() => {});
        throw e;
      }
      await usd.markSaved(id, data, (await handle.getFile()).lastModified);
      done.push(id);
    }
    toast.value = { text: `Saved ${names(done)}.` };
  } catch (e) {
    const failed = from.layers[done.length].id;
    plan.value = {
      layers: from.layers.slice(done.length),
      error: `${names([failed])} could not be saved. ${(e as Error).message}`,
    };
  }
  layers.value = await usd.layers();
}

export async function download() {
  const ids = plan.value!.layers.map((l) => l.id);
  plan.value = null;
  await inTurn(async () => {
    for (const id of ids) {
      const data = await usd.exportLayer(id);
      const url = URL.createObjectURL(new Blob([data]));
      const a = Object.assign(document.createElement('a'), { href: url, download: id.split('/').at(-1)! });
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      await usd.markSaved(id, data);
    }
    layers.value = await usd.layers();
    toast.value = { text: `Downloaded ${names(ids)}.` };
  });
}

const names = (ids: string[]) =>
  ids.length > 3 ? `${ids.length} layers` : ids.map((id) => id.split('/').at(-1)).join(', ');

// The browser then asks if the user really wants to leave.
addEventListener('beforeunload', (e) => { if (unsaved.value.length) e.preventDefault(); });
