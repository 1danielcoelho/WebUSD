// Changes to the scene. They live in memory; saving.ts puts them into files.
import { computed } from '@preact/signals';
import { change, focusLayer, inTurn, layer, layerNames, layers, revision, say, targetFollows, toast } from './app';
import { usd } from './core/client';
import type { Edit, EditResult, LayerNode } from './core/types';
import { log } from './log';

/** The layer that edits go to, whichever layer is being looked at. */
export const editedLayer = computed(() => layers.value?.target ?? null);

const nameOf = (id: string) => layerNames.value.get(id) ?? id.split('/').at(-1)!;

/** Whether a layer can be edited at all. */
export function isEditable(id: string): boolean {
  const off = (l: Omit<LayerNode, 'children'> & { children?: LayerNode[] }): boolean =>
    (l.id === id && !!(l.locked || l.missing || l.muted)) || !!l.children?.some(off);
  return !layers.value?.stack.some(off) && !layers.value?.others.some(off);
}

/** The `layer` and `prim` of an Edit. */
export interface Place { layer: string | null; prim: string }

/**
 * What an edit has to be about. That is the place itself if edits go to the layer
 * that is shown, and otherwise the composed prim that was selected through it, if any.
 * @param id the layer that is shown, or null for the composed scene.
 */
export function placeOf(id: string | null, path: string, prim: string | null): Place | null {
  if (!id) return { layer: null, prim: path };
  if (id === editedLayer.value) return { layer: id, prim: path };
  return prim ? { layer: null, prim } : null;
}

/** Sends all further edits to another layer. */
export const setTarget = (id: string) => inTurn(async () => {
  await usd.setTarget(id);
  layers.value = await usd.layers();
  revision.value++;
});

/** Turns on or off that edits go to whichever layer is shown. */
export function setTargetFollows(on: boolean) {
  targetFollows.value = on;
  localStorage.setItem('targetFollows', String(on));
  if (on && layer.value && isEditable(layer.value)) void setTarget(layer.value);
}

/** Makes edits go to a layer, because the user said so. */
export const chooseTarget = (id: string) => targetFollows.value ? focusLayer(id) : setTarget(id);

async function run(e: Edit, gesture = 0): Promise<EditResult> {
  let result: EditResult = { ok: false };
  await change(async () => {
    const { stage, ...rest } = await usd.edit(e, gesture);
    result = rest;
    return stage;
  });
  return result;
}

/** Makes a change. The result has an error if USD did not accept it. */
export async function edit(e: Edit): Promise<EditResult> {
  toast.value = null;
  // The label of what is about to be undone goes away along with it.
  const undoing = layers.value?.undo, redoing = layers.value?.redo;
  const result = await run(e);
  if (result.ok && e.kind === 'undo') log('info', `Undid: ${undoing}`);
  else if (result.ok && e.kind === 'redo') log('info', `Redid: ${redoing}`);
  else finish(e, result);
  return result;
}

/** Puts an edit into the console, and tells what one may not expect. */
function finish(e: Edit, result: EditResult) {
  if (!result.ok) return;
  const to = 'text' in e ? ` to ${e.text.length > 80 ? e.text.slice(0, 80) + '…' : e.text || '""'}`
    : e.kind === 'variant' ? ` to ${e.name || 'none'}` : '';
  const where = ('layer' in e && e.layer) || layers.value!.target;
  log('info', `${layers.value!.undo}${to}${/^Remove/.test(layers.value!.undo) ? '' : `, in ${nameOf(where)}`}`,
    { from: 'Edit', prim: 'layer' in e && !e.layer && e.prim !== '/' ? e.prim : undefined });
  explain(e, result);
}

/** Says so when an edit did not do what one may expect, and offers a way. */
function explain(e: Edit, { winner, hiddenSamples, hiddenIn }: EditResult) {
  const target = layers.value!.target;
  // The same edit once more, but in the layer where it has an effect.
  const redirect = (to: string) => async () => {
    await run({ kind: 'undo' });
    await setTarget(to);
    await edit(e);
  };
  const shown = layer.value;
  if (winner) say(
    `${nameOf(target)} has the new value now, but ${nameOf(winner)} is stronger and sets it too. The scene looks the same.`,
    isEditable(winner) ? { label: `Change it in ${nameOf(winner)} instead`, run: redirect(winner) } : undefined, 'warning');
  else if (hiddenSamples && hiddenIn) say(
    `This value in ${nameOf(target)} replaces the animation from ${nameOf(hiddenIn)} (${hiddenSamples} keys).`,
    isEditable(hiddenIn) ? { label: 'Set a key there instead', run: redirect(hiddenIn) } : undefined, 'warning');
  else if (shown && shown !== target && !('layer' in e && e.layer)) toast.value = {
    text: `Changed in ${nameOf(target)}. You are looking at ${nameOf(shown)}, which stays the same.`,
    action: { label: `Show ${nameOf(target)}`, run: () => void focusLayer(target) },
  };
}

let gestures = 0;

/**
 * Takes a stream of edits, such as from dragging, that undo as one step. Drops
 * those that come while an earlier one is still being drawn.
 */
export class Gesture {
  private id = ++gestures;
  private next: Edit | null = null;
  private last: { edit: Edit; result: EditResult } | null = null;
  private running: Promise<void> | null = null;

  update(e: Edit) {
    toast.value = null;
    this.next = e;
    this.running ??= this.work().finally(() => { this.running = null; });
  }
  async end() {
    await this.running;
    if (this.last) finish(this.last.edit, this.last.result);
  }
  private async work() {
    while (this.next) {
      const e = this.next;
      this.next = null;
      const result = await run(e, this.id);
      if (result.ok || !this.last) this.last = { edit: e, result };
    }
  }
}

export const undo = () => { if (layers.value?.undo) void edit({ kind: 'undo' }); };
export const redo = () => { if (layers.value?.redo) void edit({ kind: 'redo' }); };
