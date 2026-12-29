// Changes to the scene. They live in memory; saving.ts puts them into files.
import { computed } from '@preact/signals';
import { change, drafts, focusLayer, inTurn, layer, layerNames, layers, noteRenamed, progress, revision, say, selected, selectRow, setDraft, shortPath, targetFollows, textError, time, toast } from './app';
import { usd } from './core/client';
import type { Edit, EditResult, LayerNode } from './core/types';
import { drawer, log, toggleDrawer } from './log';
import { explainUsdaError } from './usdaError';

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

/** Makes edits to a prim go into its selected variant, or no longer. */
export const setVariantTarget = (prim: string, set: string, name: string) => inTurn(async () => {
  const { error } = await usd.setVariantTarget(prim, set, name);
  if (error) say(error, undefined, 'warning');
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

/** Edits that lead to another prim, which gets selected. */
const MOVES = new Set<Edit['kind']>(['addPrim', 'rename', 'reparent', 'paste', 'duplicate']);

async function run(e: Edit, gesture = 0): Promise<EditResult> {
  let result: EditResult = { ok: false };
  await change(async () => {
    const { stage, ...rest } = await usd.edit(e, gesture);
    result = rest;
    // Before the text is read again. What was typed in the meantime is still to be applied.
    if (e.kind === 'text' && rest.ok && drafts.value.get(e.layer)?.text() === e.text) setDraft(e.layer, null);
    if (!stage || !MOVES.has(e.kind)) return stage;
    const { prim, spec } = rest;
    if (e.kind === 'rename' || e.kind === 'reparent') noteRenamed(e.prim, (prim ?? spec)!);
    return { ...stage, goTo: { prim, spec } };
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
  else if (result.ok && e.kind === 'jump')
    log('info', layers.value!.undo ? `Went to: ${layers.value!.undo}` : 'Went back to the start');
  else finish(e, result);
  if (result.error && !SHOWS_ERRORS.has(e.kind)) refuse(e, result.error);
  return result;
}
/** Tells why an edit was not made. */
function refuse(e: Edit, why: string) {
  say(why, e.kind === 'delete' && !e.layer
    ? { label: 'Deactivate it instead', run: () => void edit({ kind: 'metadata', layer: null, prim: e.prim, key: 'active', text: 'false' }) }
    : undefined, 'warning');
}
/** Edits from places that show by themselves what is wrong. */
const SHOWS_ERRORS = new Set<Edit['kind']>(['bind', 'value', 'metadata', 'addProperty', 'addReference', 'targets', 'text',
  'addPrim', 'send', 'fix', 'schema', 'addVariant', 'newSublayer', 'addSublayer', 'sublayerTimes']);

/** "a", "a and b" or "a, b and c". */
const listOf = (all: string[]) => all.length < 2 ? all.join() : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`;

/** Puts an edit into the console, and tells what one may not expect. */
function finish(e: Edit, result: EditResult) {
  if (!result.ok) return;
  if (e.kind === 'text') {
    if (result.layers?.length) log('info', layers.value!.undo, { from: 'Edit' });
    else say('The text means the same as before, so nothing has changed.');
    return;
  }
  const to = e.kind === 'addProperty' ? ` as ${e.type}${e.text ? `, set to ${e.text.slice(0, 80)}` : ''}`
    : 'text' in e ? ` to ${e.text.length > 80 ? e.text.slice(0, 80) + '…' : e.text || '""'}`
    : e.kind === 'targets' ? ` to ${e.targets.join(', ') || 'nothing'}`
    : e.kind === 'variant' ? ` to ${e.name || 'none'}` : result.value ? `: ${result.value}` : '';
  const where = ('layer' in e && e.layer) || layers.value!.target;
  const places = listOf((result.layers ?? [where]).map(nameOf));
  log('info', `${layers.value!.undo}${to}${/^Remove/.test(layers.value!.undo) ? '' : `, in ${places}`}`,
    { from: 'Edit', prim: result.prim ?? ('prim' in e && !('layer' in e && e.layer) && e.prim !== '/' && e.kind !== 'delete' ? e.prim : undefined) });
  if (e.kind === 'send') toast.value = { text: `${layers.value!.undo.replace(/^Move/, 'Moved').replace(/^Copy/, 'Copied')}.`, action: { label: 'Undo', run: undo } };
  // More than what the user would expect.
  else if ('prim' in e && result.layers?.some((l) => l !== layers.value!.target))
    toast.value = { text: `${e.kind === 'rename' ? 'Renamed' : e.kind === 'delete' ? 'Deleted' : 'Moved'} in ${places}.`, action: { label: 'Undo', run: undo } };
  if (e.kind === 'newSublayer') toast.value = { text: `Edits go to ${nameOf(e.path)} from now on. It gets a file when you save.` };
  explain(e, result);
}

/** Says so when an edit did not do what one may expect, and offers a way. */
function explain(e: Edit, { winner, hiddenSamples, hiddenIn, layers: changed }: EditResult) {
  const target = layers.value!.target;
  // The same edit once more, but in the layer where it has an effect.
  const redirect = (to: string) => async () => {
    await run({ kind: 'undo' });
    await setTarget(to);
    await edit(e);
  };
  const shown = layer.value;
  if (winner && e.kind === 'send') say(
    `${nameOf(winner)} is stronger than ${nameOf(e.to.layer)} and says something about this as well, which shows now.`, { label: 'Undo', run: undo }, 'warning');
  else if (winner) say(
    `${nameOf(target)} has the new value now, but ${nameOf(winner)} is stronger and sets it too. The scene looks the same.`,
    isEditable(winner) ? { label: `Change it in ${nameOf(winner)} instead`, run: redirect(winner) } : undefined, 'warning');
  else if (hiddenSamples && hiddenIn) say(
    `This value in ${nameOf(target)} replaces the animation from ${nameOf(hiddenIn)} (${hiddenSamples} keys).`,
    isEditable(hiddenIn) ? { label: 'Set a key there instead', run: redirect(hiddenIn) } : undefined, 'warning');
  else if (shown && shown !== target && !changed && e.kind !== 'fix' && !('layer' in e && e.layer)) toast.value = {
    text: `Changed in ${nameOf(target)}. You are looking at ${nameOf(shown)}, which stays the same.`,
    action: { label: `Show ${nameOf(target)}`, run: () => void focusLayer(target) },
  };
}

/** Puts the text that was typed into its layer. False if there is something wrong with it. */
export async function applyText(id: string): Promise<boolean> {
  const draft = drafts.value.get(id);
  if (!draft) return true;
  textError.value = null;
  const { ok, error = '' } = await edit({ kind: 'text', layer: id, text: draft.text() });
  if (ok) return true;
  textError.value = { id, ...explainUsdaError(error, draft.text) };
  if (layer.value !== id) say(`${shortPath(id)}: ${textError.value.text}`, undefined, 'warning');
  return false;
}

let gestures = 0;

/** How long an edit may take for `preview` gestures to make more than one, in ms. */
const QUICK = 80;

/**
 * Takes a stream of edits, such as from dragging, that undo as one step. Drops
 * those that come while an earlier one is still being drawn.
 * @param preview whether the picture is ahead of the edits anyway. If those are
 * slow, only the last one is made then, so that the drag itself stays smooth.
 */
export class Gesture {
  private id = ++gestures;
  private next: Edit | null = null;
  private last: { edit: Edit; result: EditResult } | null = null;
  private running: Promise<void> | null = null;
  private slow = false;
  constructor(private preview = false) {}

  update(e: Edit) {
    toast.value = null;
    this.next = e;
    if (!this.slow) this.running ??= this.work().finally(() => { this.running = null; });
  }
  /** Makes the last edit, if that is still to come, and tells how it went. */
  async end(): Promise<EditResult | undefined> {
    await this.running;
    await this.work();
    if (this.last) finish(this.last.edit, this.last.result);
    return this.last?.result;
  }
  /** Takes back everything that was done so far. */
  async cancel() {
    this.next = null;
    await this.running;
    if (this.last?.result.ok) await run({ kind: 'undo' });
  }
  private async work() {
    while (this.next) {
      const e = this.next, start = performance.now();
      this.next = null;
      const result = await run(e, this.id);
      // Only the first edit replaces keys. The next ones find none left.
      const { hiddenSamples, hiddenIn } = this.last?.result ?? {};
      if (result.ok || !this.last) this.last = { edit: e, result: { hiddenSamples, hiddenIn, ...result } };
      this.slow = this.preview && performance.now() - start > QUICK;
      if (this.slow) return;
    }
  }
}

export const undo = () => { if (layers.value?.undo) void edit({ kind: 'undo' }); };
export const redo = () => { if (layers.value?.redo) void edit({ kind: 'redo' }); };
export const jump = (step: number) => void edit({ kind: 'jump', step });

/**
 * Runs Python on the scene, and prints what comes of it.
 * @param file where the code is from, if it was not typed.
 */
export async function runScript(code: string, file = '') {
  toast.value = null;
  log('info', file ? `Run ${file}` : code, { from: 'You' });
  try {
    await loadPython();
  } catch (e) {
    log('error', (e as Error).message, { from: 'Python' });
    return;
  }
  await change(async () => {
    const { stage, failed, output, selected: prims } = await usd.runPython(code, file, { selected: selected.value, time: time.value });
    for (const [level, text] of output) log(level, text, { from: 'Python' });
    if (failed && stage) log('info', 'What it did up to there is kept. Ctrl+Z takes it back.');
    if (!stage && prims) void selectRow(prims[0] ?? null);
    return stage && { ...stage, goTo: prims?.length ? { prim: prims[0] } : undefined };
  });
}

let python: Promise<void> | null = null;
/** Gets Python, unless it is there already. Not before it is needed, as it is large. */
export const loadPython = () => python ??= (async () => {
  progress.value = 'Loading Python';
  try {
    await usd.loadPython();
  } catch (e) {
    python = null;
    throw e;
  } finally {
    progress.value = '';
  }
})();

/** Runs a file from the user's disk. */
export async function runFile(file: File) {
  if (drawer.value !== 'console') toggleDrawer('console');
  await runScript(await file.text(), file.name);
}
