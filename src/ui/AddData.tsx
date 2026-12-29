// The dialogs that add a property to a prim, and metadata of any name to anything.
import { signal, useSignal } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { layerNames } from '../app';
import { usd } from '../core/client';
import type { Edit } from '../core/types';
import { edit, editedLayer } from '../edits';
import { addingMetadata, addingProperty, addingVariant, foldMeta } from '../prims';
import { Dialog } from './Popups';

/** All types that USD knows, once they were asked for. */
const known = signal<{ values: string[]; prims: string[] } | null>(null);

/** A field for the name of a type, with those that USD knows as proposals. */
export function TypeField({ of, value, set, label, placeholder, focus }: {
  of: 'values' | 'prims'; value: string; set: (type: string) => void; label: string; placeholder?: string; focus?: boolean;
}) {
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => { if (focus) field.current!.focus(); }, []);
  useEffect(() => { if (!known.value) void usd.typeNames().then((t) => { known.value = t; }); }, []);
  return <>
    <input class="field" ref={field} list={`types-${of}`} aria-label={label} placeholder={placeholder} value={value} spellcheck={false}
      onInput={(e) => set(e.currentTarget.value)} />
    <datalist id={`types-${of}`}>{known.value?.[of].map((t) => <option key={t} value={t} />)}</datalist>
  </>;
}

/** The types that are needed most, one click away, and a field for all others. */
function TypePicker({ types, value, set, hint }: { types: string[]; value: string; set: (type: string) => void; hint: string }) {
  const other = useSignal(false);
  return <>
    <div class="types usual">
      {types.map((t) => <button type="button" key={t} aria-pressed={!other.value && value === t}
        onClick={() => { other.value = false; set(t); }}>{t}</button>)}
      <button type="button" class="other" aria-pressed={other.value} onClick={() => { other.value = true; set(''); }}>Other…</button>
    </div>
    {other.value && <>
      <TypeField of="values" label="Type" value={value} set={set} focus placeholder="Name of the type" />
      <small>{hint}</small></>}
  </>;
}

/** A dialog for something that has a name, a type and a value. Stays open for as long as USD does not accept it. */
export function Form({ title, accept, ready, why, make, close, children }: {
  title: string;
  /** The label of the button. */
  accept?: string;
  ready: boolean;
  /** Why it cannot be done at all. */
  why?: string; make: () => Edit; close: () => void; children: ComponentChildren;
}) {
  const error = useSignal('');
  return (
    <Dialog title={title} close={close}>
      <form onInput={() => { error.value = ''; }} onSubmit={async (e) => {
        e.preventDefault();
        if (!ready) return;
        const result = await edit(make());
        if (result.ok) close();
        else error.value = result.error ?? 'USD did not accept this.';
      }}>
        {children}
        <p class="error" role="alert">{error.value || why}</p>
        <div class="buttons">
          <button type="button" onClick={close}>Cancel</button>
          <button class="primary" disabled={!ready}>{accept ?? `Add to ${layerNames.value.get(editedLayer.value ?? '')}`}</button>
        </div>
      </form>
    </Dialog>
  );
}
export const Setting = ({ name, children }: { name: string; children: ComponentChildren }) => (
  <div class="setting"><span>{name}</span><div>{children}</div></div>
);
export const Name = ({ value, set, placeholder }: { value: string; set: (name: string) => void; placeholder: string }) => (
  <Setting name="Name"><input class="field" aria-label="Name" autofocus value={value} placeholder={placeholder} spellcheck={false}
    onInput={(e) => set(e.currentTarget.value)} /></Setting>
);
const Value = ({ value, set, placeholder }: { value: string; set: (text: string) => void; placeholder: string }) => (
  <Setting name="Value"><input class="field" aria-label="Value" value={value} placeholder={placeholder} spellcheck={false}
    onInput={(e) => set(e.currentTarget.value)} /></Setting>
);

const PROPERTY_TYPES = ['float', 'int', 'bool', 'string', 'token', 'color3f', 'float3', 'asset', 'relationship'];

function AddProperty() {
  const { on, name: prim } = addingProperty.value!;
  const name = useSignal(''), type = useSignal('float'), text = useSignal(''), uniform = useSignal(false);
  const isRelationship = type.value === 'relationship';
  return (
    <Form title={`Add a property to ${prim}`} ready={!!name.value.trim() && !!type.value.trim()} close={() => { addingProperty.value = null; }}
      make={() => ({ kind: 'addProperty', ...on, name: name.value.trim(), type: type.value.trim(),
        uniform: uniform.value && !isRelationship, text: isRelationship ? '' : text.value.trim() })}>
      <Name value={name.value} set={(n) => { name.value = n; }} placeholder="weight, or with a group: primvars:weight" />
      <Setting name="Type">
        <TypePicker types={PROPERTY_TYPES} value={type.value} set={(t) => { type.value = t; }}
          hint="With [] at the end for a list, such as float3[]" /></Setting>
      <fieldset disabled={isRelationship}>
        <Value value={text.value} set={(t) => { text.value = t; }} placeholder={isRelationship ? 'Choose the targets afterwards' : 'Can stay empty'} />
        <Setting name=""><label class="check"><input type="checkbox" checked={uniform.value}
          onChange={(e) => { uniform.value = e.currentTarget.checked; }} />Uniform: always the same, never animated</label></Setting>
      </fieldset>
    </Form>
  );
}

const METADATA_TYPES = ['string', 'int', 'double', 'bool', 'token', 'string[]', 'asset'];

function AddMetadata() {
  const { on, prop, name: owner, into = on.prim === '/' ? 'customLayerData' : 'customData' } = addingMetadata.value!;
  const name = useSignal(''), type = useSignal('string'), text = useSignal('');
  const key = `${into}:${name.value.trim()}`;
  return (
    <Form title={`Add metadata to ${owner}`} ready={!!name.value.trim() && !!type.value.trim()} close={() => {
      // Whatever was added should be there to see.
      for (let at = key; at.includes(':');) foldMeta(at = at.slice(0, at.lastIndexOf(':')), false);
      addingMetadata.value = null;
    }} make={() => ({ kind: 'metadata', ...on, prop, key, type: type.value.trim(), text: text.value })}>
      <Setting name="In"><span class="value">{into.replaceAll(':', ' › ')}</span></Setting>
      <Name value={name.value} set={(n) => { name.value = n; }} placeholder="fieldName, or something like mygroup:fieldName" />
      <Setting name="Type">
        <TypePicker types={METADATA_TYPES} value={type.value} set={(t) => { type.value = t; }}
          hint="Any type that attributes can have, such as double3 or int[]" /></Setting>
      <Value value={text.value} set={(t) => { text.value = t; }} placeholder="" />
    </Form>
  );
}

function AddVariant() {
  const { on, name: prim, sets } = addingVariant.value!;
  const set = useSignal(sets[0] ?? ''), name = useSignal('');
  return (
    <Form title={`Add a variant to ${prim}`} ready={!!name.value.trim() && !!set.value.trim()} close={() => { addingVariant.value = null; }}
      make={() => ({ kind: 'addVariant', ...on, set: set.value.trim(), name: name.value.trim() })}>
      <Setting name="Variant set"><input class="field" list="variant-sets" aria-label="Variant set" autofocus={!sets.length} value={set.value} spellcheck={false}
        placeholder="What there is to choose, such as color" onInput={(e) => { set.value = e.currentTarget.value; }} />
        <datalist id="variant-sets">{sets.map((s) => <option key={s} value={s} />)}</datalist></Setting>
      <Setting name="Name"><input class="field" aria-label="Name" autofocus={!!sets.length} value={name.value} spellcheck={false}
        placeholder="One of the choices, such as red" onInput={(e) => { name.value = e.currentTarget.value; }} /></Setting>
      <p class="hint">It starts out empty, and gets selected. To fill it, use the pencil next to it: all edits to {prim} go into the variant then.</p>
    </Form>
  );
}

export const AddDataDialogs = () => <>
  {addingProperty.value && <AddProperty />}
  {addingMetadata.value && <AddMetadata />}
  {addingVariant.value && <AddVariant />}
</>;
