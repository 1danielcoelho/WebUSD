// Adding, renaming and deleting prims, as asked for by the tree and the keys.
import { signal } from '@preact/signals';
import { hierarchy, layer, say, selected, selectedSpec, selectRow, time } from './app';
import { usd } from './core/client';
import type { ReferenceKind } from './core/types';
import { edit, editedLayer, placeOf, type Place } from './edits';

/** The row whose name is being typed. */
export const renaming = signal<string | null>(null);
/** Set while the user picks what to add. Holds the row to add it below. */
export const adding = signal<{ below: string } | null>(null);
/** Set while the user picks where a relationship should lead. */
export const targeting = signal<{ on: Place; name: string; targets: string[]; isRelationship: boolean } | null>(null);
type Targeting = NonNullable<typeof targeting.value>;
/** Whether a relationship only makes sense with one target. */
export const isSingle = (name: string) => /^(material:binding|skel:(skeleton|animationSource)$|proxyPrim$)/.test(name);
export const addTarget = (to: Targeting, path: string) => setTargets(to, isSingle(to.name) ? [path] : [...to.targets, path]);
/** Without targets, it says that there are none, whatever weaker layers say. */
export function setTargets({ on, name }: Targeting, targets: string[]) {
  // USD also wants to know that the prim is one with a material.
  if (name === 'material:binding' && !on.layer) return edit({ kind: 'bind', layer: null, prim: on.prim, material: targets[0] ?? '' });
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

/** Set while the user picks what a prim should reference. */
export const referring = signal<{ on: Place; name: string } | null>(null);

const nameOf = (path: string) => path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('}')) + 1);
const isVariant = (path: string) => path.endsWith('}');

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

/** Where a prim gets added if the user does not say so. */
export function startAdding(below?: string) {
  if (below === undefined) {
    const row = (layer.value ? selectedSpec.value : selected.value) ?? '';
    const lines = hierarchy.value?.lines ?? [];
    const type = lines.find((l) => l.row.path === row)?.row.type ?? '';
    // Prims do not belong below geometry or lights, but next to it.
    const holds = /^(Xform|Scope|SkelRoot|Material|NodeGraph|)$/.test(type);
    const parent = row.replace(/(\/|(?<=\}))[^/{}]*$/, '');
    // Things at the very top are lost on scenes that reference this one.
    below = !row ? (lines.filter((l) => !l.depth).length === 1 ? lines[0].row.path : '/') : holds ? row : parent || '/';
  }
  adding.value = { below };
}
export async function add(below: string, type: string, asset?: string) {
  adding.value = null;
  const id = layer.value;
  // While another layer gets the edits, this one only tells which prim is meant.
  const parent = id && below !== '/' && id !== editedLayer.value ? await usd.primFromSpec(id, below) : below;
  const place = placeOf(id, below, parent || null);
  if (!place) return say('Edits go to another layer, which has no place for this.', undefined, 'warning');
  const file = asset?.split('/').at(-1)!.replace(/\.[^.]*$/, '').replace(/[^\p{L}\p{N}_]/gu, '_').replace(/^(?=\d)/, '_');
  const result = await edit({ kind: 'addPrim', ...place, name: file || type || 'Prim', type, asset });
  const row = layer.value ? selectedSpec.value : selected.value;
  // The name it got is only a proposal.
  if (result.ok && row && row === (layer.value ? result.spec : result.prim)) renaming.value = row;
}

export const addReference = (on: Place, list: ReferenceKind, asset: string, path: string) =>
  edit({ kind: 'addReference', ...on, list, asset, path });
