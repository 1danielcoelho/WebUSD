// The dialogs that add a sublayer to a layer, and that shift the times of one.
import { useSignal } from '@preact/signals';
import { layerNames, layers, target } from '../app';
import type { LayerNode } from '../core/types';
import { isEditable } from '../edits';
import { layering } from '../prims';
import { Form, Name, Setting } from './AddData';
import { FilePicker, useFile } from './AddPrim';

const close = () => { layering.value = null; };
const flat = (list: LayerNode[]): LayerNode[] => list.flatMap((l) => [l, ...flat(l.children)]);
const nameOf = (id: string) => layerNames.value.get(id) ?? id.split('/').at(-1)!;

function AddLayer() {
  const { index } = layering.value!;
  const parent = useSignal(layering.value!.parent);
  const isNew = useSignal(true);
  const file = useFile();
  const all = layers.value!;
  const used = new Set(layerNames.value.values());
  let n = 1;
  while (used.has(`layer${n}.usda`)) ++n;
  const name = useSignal(`layer${n}.usda`);
  const parents = [...new Set([layering.value!.parent, ...flat(all.stack).map((l) => l.id).filter(isEditable)])];
  // The session layer has no folder. New files go next to the scene then.
  const beside = parent.value.startsWith('/') ? parent.value : target.value!.root;
  const typed = name.value.trim().replace(/^\.?\//, '');
  const path = beside.slice(0, beside.lastIndexOf('/') + 1) + (/\.usd[ac]?$/i.test(typed) ? typed : `${typed}.usda`);
  return (
    <Form title="Add a layer" accept="Add" close={close}
      ready={isNew.value ? !!typed && !/[\\:*?"<>|]|(^|\/)\.\.?(\/|$)|\/$/.test(typed) : !!file.text.value.trim()}
      make={() => ({ kind: isNew.value ? 'newSublayer' : 'addSublayer', layer: parent.value,
        // The place is one in the list of the layer that the dialog came from.
        index: parent.value === layering.value!.parent ? index : 0, path: isNew.value ? path : file.path() })}>
      <Setting name="Sublayer of"><select aria-label="Sublayer of" value={parent.value} onChange={(e) => { parent.value = e.currentTarget.value; }}>
        {parents.map((id) => <option key={id} value={id}>{nameOf(id)}</option>)}</select></Setting>
      <Setting name="Layer"><div class="switch kinds" role="group" aria-label="Layer">
        <button type="button" aria-pressed={isNew.value} onClick={() => { isNew.value = true; }}>New</button>
        <button type="button" aria-pressed={!isNew.value} onClick={() => { isNew.value = false; }}>From a file</button></div></Setting>
      <div class="layer-source">{isNew.value ? <>
        <Name value={name.value} set={(t) => { name.value = t; }} placeholder="layer.usda" />
        <p class="hint">It gets a file next to {nameOf(beside)} when you save. Until then, it only exists in here. Edits go to it from now on.</p>
      </> : <FilePicker value={file.text.value} pick={(f) => { file.text.value = f; }} />}</div>
    </Form>
  );
}

function LayerTimes() {
  const { parent, index, times } = layering.value!;
  const offset = useSignal(String(times!.offset)), scale = useSignal(String(times!.scale));
  const valid = (text: string) => !!text.trim() && Number.isFinite(Number(text));
  const example = valid(offset.value) && valid(scale.value) ? +(10 * Number(scale.value) + Number(offset.value)).toFixed(4) : '…';
  return (
    <Form title={`Times of ${times!.name}`} accept="Apply" close={close} ready={valid(offset.value) && valid(scale.value) && Number(scale.value) > 0}
      make={() => ({ kind: 'sublayerTimes', layer: parent, index, offset: Number(offset.value), scale: Number(scale.value) })}>
      <Setting name="Offset"><input class="field" aria-label="Offset" autofocus value={offset.value} onInput={(e) => { offset.value = e.currentTarget.value; }} /></Setting>
      <Setting name="Scale"><input class="field" aria-label="Scale" value={scale.value} onInput={(e) => { scale.value = e.currentTarget.value; }} /></Setting>
      <p class="hint">What {times!.name} has at time 10 then happens at {example}. This is written into {nameOf(parent)}.</p>
    </Form>
  );
}

export const LayerDialogs = () => !layering.value ? null : layering.value.times ? <LayerTimes /> : <AddLayer />;
