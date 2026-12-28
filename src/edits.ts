// Changes to the scene. They live in memory; saving.ts puts them into files.
import { computed } from '@preact/signals';
import { change, inTurn, layer, layerNames, layers, revision, toast } from './app';
import { usd } from './core/client';
import type { Edit, EditResult, LayerNode } from './core/types';

/** The layer that edits go to right now: the one shown on its own, or the target. */
export const editedLayer = computed(() => layer.value ?? layers.value?.target ?? null);

const nameOf = (id: string) => layerNames.value.get(id) ?? id.split('/').at(-1)!;

/** Whether a layer belongs to the root layer stack, whose layers can be targets. */
export function isLocal(id: string): boolean {
  const has = (l: LayerNode): boolean => l.id === id || l.children.some(has);
  return !!layers.value?.stack.some(has);
}

/** Sends the edits of composed prims to another layer. */
export const setTarget = (id: string) => inTurn(async () => {
  await usd.setTarget(id);
  layers.value = await usd.layers();
  revision.value++;
});

async function run(e: Edit, merge = false): Promise<EditResult> {
  let result: EditResult = { ok: false };
  await change(async () => {
    const { stage, ...rest } = await usd.edit(e, merge);
    result = rest;
    return stage;
  });
  return result;
}

/** Makes a change. The result has an error if USD did not accept it. */
export async function edit(e: Edit): Promise<EditResult> {
  toast.value = null;
  const result = await run(e);
  explain(e, result);
  return result;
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
  const editable = (id: string) => isLocal(id);
  if (winner) toast.value = {
    text: `${nameOf(target)} has the new value now, but ${nameOf(winner)} is stronger and sets it too. The scene looks the same.`,
    action: editable(winner) ? { label: `Change it in ${nameOf(winner)} instead`, run: redirect(winner) } : undefined,
  };
  else if (hiddenSamples && hiddenIn) toast.value = {
    text: `This value in ${nameOf(target)} replaces the animation from ${nameOf(hiddenIn)} (${hiddenSamples} keys).`,
    action: editable(hiddenIn) ? { label: 'Set a key there instead', run: redirect(hiddenIn) } : undefined,
  };
}

/**
 * Takes a stream of edits, such as from dragging, that undo as one step. Drops
 * those that come while an earlier one is still being drawn.
 */
export class Gesture {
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
    if (this.last) explain(this.last.edit, this.last.result);
  }
  private async work() {
    while (this.next) {
      const e = this.next;
      this.next = null;
      const result = await run(e, !!this.last?.result.ok);
      if (result.ok || !this.last) this.last = { edit: e, result };
    }
  }
}

export const undo = () => { if (layers.value?.undo) void edit({ kind: 'undo' }); };
export const redo = () => { if (layers.value?.redo) void edit({ kind: 'redo' }); };
