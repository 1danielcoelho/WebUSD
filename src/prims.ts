// Adding, copying, renaming and deleting prims, as asked for by the tree and the keys.
import { signal } from '@preact/signals';
import { hierarchy, layer, say, selected, selectedSpec, selectRow, time } from './app';
import { usd } from './core/client';
import { ancestors } from './core/paths';
import type { EditResult, PrimInfo, ReferenceKind } from './core/types';
import { edit, editedLayer, placeOf, type Place } from './edits';
import { explainUsdaError } from './usdaError';

/** The row whose name is being typed. */
export const renaming = signal<string | null>(null);
/** Set while the user picks what to add. Holds the row to add it below. */
export const adding = signal<{ below: string } | null>(null);
/** Set while the user picks where a relationship should lead. */
export const targeting = signal<{ on: Place; name: string; targets: string[]; isRelationship: boolean } | null>(null);
type Targeting = NonNullable<typeof targeting.value>;
/** Whether a relationship only makes sense with one target. */
export const isSingle = (name: string) => BINDING.test(name) || /^(skel:(skeleton|animationSource)|proxyPrim)$/.test(name);
/** The binding of a prim to a material, also of those that are only for a purpose. */
export const BINDING = /^material:binding(:(preview|full))?$/;
export const addTarget = (to: Targeting, path: string) => setTargets(to, isSingle(to.name) ? [path] : [...to.targets, path]);
/** Without targets, it says that there are none, whatever weaker layers say. */
export function setTargets({ on, name }: Targeting, targets: string[]) {
  // USD also wants to know that the prim is one with a material.
  if (BINDING.test(name) && !on.layer) return edit({ kind: 'bind', layer: null, prim: on.prim, material: targets[0] ?? '', purpose: name.split(':')[2] ?? '' });
  return edit({ kind: 'targets', ...on, name, targets });
}

/** Set while the user makes up a property for a prim. */
export const addingProperty = signal<{ on: Place; name: string } | null>(null);
/** Set while the user makes up metadata for a prim, a property or a layer. */
export const addingMetadata = signal<{ on: Place; prop?: string; name: string;
  /** The dictionary that it goes into, such as "assetInfo" or "customData:shotgun". */
  into?: string } | null>(null);
/** Dictionaries in the metadata that the user has folded. Stays from one prim to the next. */
export const foldedMeta = signal<ReadonlySet<string>>(new Set());
export function foldMeta(key: string, on: boolean) {
  const next = new Set(foldedMeta.value);
  if (on) next.add(key);
  else next.delete(key);
  foldedMeta.value = next;
}

/** Set while the user picks the API schemas of a prim. */
export const applying = signal<{ on: Place; name: string } | null>(null);
/** Set while the user makes up a variant of a prim. */
export const addingVariant = signal<{ on: Place; name: string; sets: string[] } | null>(null);
/** Set while the user adds a layer below another one, or shifts the times of one. */
export const layering = signal<{ parent: string; index: number; times?: { name: string; offset: number; scale: number } } | null>(null);
/** Set while the user sends opinions about a composed prim to another layer: which ones, and from where, if that is known. */
export const sending = signal<{ prim: string; items?: string[]; from?: { layer: string; path: string } } | null>(null);
/** Set while the user picks what a prim should reference. */
export const referring = signal<{ on: Place; name: string } | null>(null);

const nameOf = (path: string) => path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('}')) + 1);
export const isVariant = (path: string) => path.endsWith('}');

/** What renaming or deleting the selected row is about, if that is possible. */
export function selectedPrim(): { row: string; rename: Place; remove: Place } | null {
  const id = layer.value, prim = selected.value;
  const row = id ? selectedSpec.value : prim;
  if (!row || row === '/' || isVariant(row)) return null;
  const place = placeOf(id, row, prim);
  if (!place) return null;
  // A layer shown on its own can lose a prim without the others. But they all
  // have to agree on its name, or they no longer talk about the same prim.
  const everywhere = prim && nameOf(prim) === nameOf(row);
  return { row, remove: place, rename: everywhere ? { layer: null, prim } : place };
}

export function startRename() {
  if (selectedPrim()) renaming.value = selectedPrim()!.row;
}
export async function rename(name: string) {
  const at = selectedPrim();
  const row = renaming.value;
  renaming.value = null;
  if (at && at.row === row && name && name !== nameOf(row)) await edit({ kind: 'rename', ...at.rename, name });
}
/** The path of the row that is being dragged through the tree. */
export const dragged = signal<string | null>(null);
/** Moves the dragged prim below another row, and selects it. */
export async function reparent(to: string) {
  const row = dragged.value, id = layer.value;
  dragged.value = null;
  if (row !== (id ? selectedSpec.value : selected.value)) await selectRow(row);
  const at = selectedPrim();
  if (!at || at.row !== row || to === row) return;
  const everywhere = !at.rename.layer;
  const parent = id && everywhere && to !== '/' ? await usd.primFromSpec(id, to) : to;
  if (!parent) return say('That prim is not part of the composed scene.', undefined, 'warning');
  await edit({ kind: 'reparent', ...at.rename, to: parent, time: time.value });
}
export function remove() {
  const at = selectedPrim();
  if (at) void edit({ kind: 'delete', ...at.remove });
}

const lineOf = (row: string) => hierarchy.value?.lines.find((l) => l.row.path === row)?.row;
/** Of a row, also inside of a variant. "/" for the ones at the top. */
const parentOf = (row: string) => row.replace(/(\/|(?<=\}))[^/{}]*$/, '') || '/';
/** Whether prims belong below one of this type. They go next to geometry and lights instead. */
const holds = (type = '') => /^(Xform|Scope|SkelRoot|Material|NodeGraph|)$/.test(type);

/** The row to add something below, for what is selected. */
function defaultParent(): string {
  const row = layer.value ? selectedSpec.value : selected.value;
  if (row) return holds(lineOf(row)?.type) ? row : parentOf(row);
  // Things at the very top are lost on scenes that reference this one.
  const top = hierarchy.value?.lines.filter((l) => !l.depth) ?? [];
  return top.length === 1 && holds(top[0].row.type) ? top[0].row.path : '/';
}
export function startAdding(below = defaultParent()) {
  adding.value = { below };
}
/** What an edit has to be about that adds something below a row. */
export async function placeBelow(row: string): Promise<Place | null> {
  const id = layer.value;
  // While another layer gets the edits, this one only tells which prim is meant.
  const prim = id && row !== '/' && id !== editedLayer.value ? await usd.primFromSpec(id, row) : row;
  return placeOf(id, row, prim || null);
}
export const NO_PLACE = 'Edits go to another layer, which has no place for this.';

// ---------------------------------------------------------------- copy and paste

/** What was copied last: its name, and the rows that stand for it. */
export const copied = signal<{ name: string; rows: Set<string> } | null>(null);
/** What this page put into the clipboard of the system. */
let written = '';
/** Longer ones stay in here. */
const LONGEST = 5e6;

/** Set while something is being copied. */
let copying: Promise<boolean> | null = null;
/** Copies the selected prim, also as text, to paste it into another tab or a text editor. */
export const copy = () => copying = takeCopy().finally(() => { copying = null; });
async function takeCopy(): Promise<boolean> {
  const row = layer.value ? selectedSpec.value : selected.value;
  if (!row || row === '/' || isVariant(row)) return false;
  const { ok, value, error } = await usd.copyPrim(layer.value, row);
  if (!ok) {
    say(error ?? 'This cannot be copied.', undefined, 'warning');
    return false;
  }
  copied.value = { name: value!, rows: new Set([row]) };
  written = await usd.copyText(LONGEST);
  if (written) await navigator.clipboard.writeText(written).catch(() => {}); // the copy in here is enough
  return true;
}
export async function cut() {
  const at = selectedPrim();
  if (!at || !(await copy())) return;
  await edit({ kind: 'delete', ...at.remove });
}
/** Where a paste would go: next to the original and to earlier copies, and otherwise into the selection. */
export function pasteParent(): string {
  const row = layer.value ? selectedSpec.value : selected.value;
  return row && copied.value?.rows.has(row) ? parentOf(row) : defaultParent();
}
/** @param text of the clipboard, if that is known. Prims in there count more than an older copy. */
export async function paste(text = '', below?: string) {
  // The clipboard does not have it yet.
  if (copying) text = (await copying) ? '' : text;
  text = text.replaceAll('\r\n', '\n'); // which Windows makes of all line breaks
  if (text.trimStart().startsWith('#usda') && text !== written) {
    const { ok, value, error } = await usd.copyFromText(text);
    if (!ok) return say(`The text in the clipboard is not a valid layer. ${explainUsdaError(error ?? '', () => text).text}`, undefined, 'warning');
    written = text;
    copied.value = { name: value!, rows: new Set() };
  }
  if (!copied.value) return;
  const place = await placeBelow(below ?? pasteParent());
  if (!place) return say(NO_PLACE, undefined, 'warning');
  noteCopy(await edit({ kind: 'paste', ...place }));
}
/** Like the above. Only if nothing was copied in here, the browser is asked for the clipboard. */
export async function pasteFromMenu(below?: string) {
  const text = copied.value ? '' : await navigator.clipboard.readText().catch(() => '');
  if (!copied.value && !text.trimStart().startsWith('#usda')) return say('Nothing was copied yet.');
  await paste(text, below);
}
/** Another paste goes next to this one. */
function noteCopy({ ok, prim, spec }: EditResult) {
  const row = layer.value ? spec : prim;
  if (ok && row) copied.value?.rows.add(row);
}
export function duplicate() {
  const at = selectedPrim();
  if (at) void edit({ kind: 'duplicate', ...at.remove });
}

// ---------------------------------------------------------------- small changes

/** Hides the selected prim with everything below it, or shows it again. */
export async function toggleVisible() {
  const path = selected.value;
  const info = path && await usd.primInfo(path, time.value);
  if (!info || info.path === '/') return;
  const says = (p: PrimInfo) => p.attrs.find((a) => a.name === 'visibility')?.value;
  if (says(info) === undefined) return say(`${info.name} has nothing to hide.`);
  const set = (prim: string, text: string) => edit({ kind: 'value', layer: null, prim, name: 'visibility', text, time: time.value });
  if (says(info) !== 'invisible' && info.visible !== false) return set(path, 'invisible');
  if (says(info) === 'invisible') await set(path, 'inherited');
  for (const above of ancestors(path).reverse()) {
    const other = await usd.primInfo(above, time.value);
    if (other && says(other) === 'invisible') return say(`${info.name} is still hidden, because ${other.name} is.`,
      { label: `Show ${other.name}`, run: () => void set(above, 'inherited') });
  }
}
/** Makes a prim at the top the one that others get who reference this scene. */
export async function makeDefault(name: string) {
  const { ok, error } = await edit({ kind: 'metadata', ...placeOf(layer.value, '/', '/')!, key: 'defaultPrim', text: name });
  if (!ok) say(error ?? 'USD did not accept this.', undefined, 'warning');
}

export const addReference = (on: Place, list: ReferenceKind, asset: string, path: string) =>
  edit({ kind: 'addReference', ...on, list, asset, path });
