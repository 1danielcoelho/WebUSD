// The dialogs that add a property to a prim, and metadata of any name to anything.
import { signal, useSignal } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { useEffect } from 'preact/hooks';
import { layerNames } from '../app';
import { usd } from '../core/client';
import type { Edit } from '../core/types';
import { edit, editedLayer } from '../edits';
import { addingMetadata, addingProperty } from '../prims';
import { Dialog } from './Popups';

/** All types that USD knows, once they were asked for. */
const known = signal<{ values: string[]; prims: string[] } | null>(null);

/** A field for the name of a type, with those that USD knows as proposals. */
export function TypeField({ of, value, set, label, placeholder }: {
  of: 'values' | 'prims'; value: string; set: (type: string) => void; label: string; placeholder?: string;
}) {
  useEffect(() => { if (!known.value) void usd.typeNames().then((t) => { known.value = t; }); }, []);
  return <>
    <input class="field" list={`types-${of}`} aria-label={label} placeholder={placeholder} value={value} spellcheck={false}
      onInput={(e) => set(e.currentTarget.value)} />
    <datalist id={`types-${of}`}>{known.value?.[of].map((t) => <option key={t} value={t} />)}</datalist>
  </>;
}

/** The types that are needed most, one click away. */
const Usual = ({ types, value, set }: { types: string[]; value: string; set: (type: string) => void }) => (
  <div class="types usual">{types.map((t) => (
    <button type="button" key={t} aria-pressed={value === t} onClick={() => set(t)}>{t}</button>))}</div>
);

/** A dialog for something that has a name, a type and a value. Stays open for as long as USD does not accept it. */
function Form({ title, ready, make, close, children }: {
  title: string; ready: boolean; make: () => Edit; close: () => void; children: ComponentChildren;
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
        <p class="error" role="alert">{error.value}</p>
        <div class="buttons">
          <button type="button" onClick={close}>Cancel</button>
          <button class="primary" disabled={!ready}>Add to {layerNames.value.get(editedLayer.value ?? '')}</button>
        </div>
      </form>
    </Dialog>
  );
}
const Setting = ({ name, children }: { name: string; children: ComponentChildren }) => (
  <div class="setting"><span>{name}</span><div>{children}</div></div>
);
const Name = ({ value, set, placeholder }: { value: string; set: (name: string) => void; placeholder: string }) => (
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
        <Usual types={PROPERTY_TYPES} value={type.value} set={(t) => { type.value = t; }} />
        <TypeField of="values" label="Type" value={type.value} set={(t) => { type.value = t; }} />
        <small>With [] at the end for a list, such as float3[]</small></Setting>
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
  const { on, prop, name: owner } = addingMetadata.value!;
  const name = useSignal(''), type = useSignal('string'), text = useSignal(''), alone = useSignal(false);
  const dictionary = on.prim === '/' ? 'customLayerData' : 'customData';
  const key = name.value.trim();
  return (
    <Form title={`Add metadata to ${owner}`} ready={!!key} close={() => { addingMetadata.value = null; }}
      make={() => ({ kind: 'metadata', ...on, prop, key: alone.value ? key : `${dictionary}:${key}`,
        type: alone.value ? undefined : type.value.trim(), text: text.value })}>
      <Name value={name.value} set={(n) => { name.value = n; }} placeholder={alone.value ? 'studioTag' : 'author, or with a group: shotgun:id'} />
      <Setting name="Where"><div class="switch" role="group" aria-label="Where">
        <button type="button" aria-pressed={!alone.value} onClick={() => { alone.value = false; }}>In {dictionary}</button>
        <button type="button" aria-pressed={alone.value} onClick={() => { alone.value = true; }}>Next to USD’s own</button></div>
        <small>{alone.value ? 'USD keeps it in the file, but other programs only let you read it if one of their plug-ins declares the name.'
          : 'The place that USD has for this. Every program can read it.'}</small></Setting>
      <fieldset disabled={alone.value}><Setting name="Type">
        <Usual types={METADATA_TYPES} value={alone.value ? '' : type.value} set={(t) => { type.value = t; }} />
        <TypeField of="values" label="Type" value={alone.value ? '' : type.value} set={(t) => { type.value = t; }} />
      </Setting></fieldset>
      <Value value={text.value} set={(t) => { text.value = t; }}
        placeholder={alone.value ? 'As in a .usda file: "text", 1.5, (1, 2) or { string a = "b" }' : ''} />
    </Form>
  );
}

export const AddDataDialogs = () => <>
  {addingProperty.value && <AddProperty />}
  {addingMetadata.value && <AddMetadata />}
</>;
