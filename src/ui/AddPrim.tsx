// The dialogs that add a prim, a reference to a prim, or the target of a relationship.
import { useSignal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import { layer, layerNames, target } from '../app';
import { usd } from '../core/client';
import { ancestors } from '../core/paths';
import type { EditResult, ReferenceKind } from '../core/types';
import { editedLayer } from '../edits';
import { usdFiles } from '../files/intake';
import { add, adding, addReference, addTarget, isSingle, referring, setTargets, targeting } from '../prims';
import { Icon, primIcon } from './icons';
import { Dialog } from './Popups';
import { TypeField } from './AddData';

const TYPES: [string, string[]][] = [
  ['Groups', ['Xform', 'Scope']],
  ['Shapes', ['Cube', 'Sphere', 'Cylinder', 'Cone', 'Capsule', 'Plane']],
  ['Lights', ['DistantLight', 'DomeLight', 'RectLight', 'SphereLight', 'DiskLight']],
  ['Camera', ['Camera']],
];

/** A field for a USD file, with all those of the open folder below it. */
function FilePicker({ value, pick }: { value: string; pick: (path: string) => void }) {
  const files = useSignal<string[] | null>(null);
  const { source } = target.value!;
  useEffect(() => {
    // Of a scene from the web, only the files it uses are known.
    void usdFiles(source, [...layerNames.value.keys()]).then((list) => { files.value = list; });
  }, []);
  const words = value.toLowerCase().split(/\s+/);
  const chosen = files.value?.includes(value);
  const shown = files.value?.filter((f) => chosen || words.every((w) => f.toLowerCase().includes(w))) ?? [];
  return <>
    <input class="field" type="search" placeholder="Find a file, or type a path" aria-label="File" autofocus value={value}
      onInput={(e) => pick(e.currentTarget.value)} />
    <div class="choices files">
      {shown.slice(0, 300).map((f) => {
        const at = f.lastIndexOf('/') + 1;
        return <button type="button" key={f} aria-pressed={f === value} onClick={() => pick(f)}><small>{f.slice(0, at)}</small>{f.slice(at)}</button>;
      })}
      {files.value && !shown.length && <p class="hint">{value ? 'No such file in what you opened. USD will look for it as you typed it.' : 'There are no USD files here.'}</p>}
    </div>
  </>;
}
/** The path of a picked file as the core knows it, or what was typed. */
const fullPath = (file: string, all: boolean) => all ? `${target.value!.source.mount}/${file}` : file;

/** Asks for a file and maybe a prim in there, and shows what is wrong with it. */
function useFile() {
  const text = useSignal('');
  const known = useSignal<string[]>([]);
  useEffect(() => { void usdFiles(target.value!.source, []).then((l) => { known.value = l; }); }, []);
  return { text, path: () => fullPath(text.value.trim(), known.value.includes(text.value.trim()) || isLoaded(text.value.trim())) };
}
const isLoaded = (file: string) => layerNames.value.has(fullPath(file, true));

function AddPrim() {
  const { below } = adding.value!;
  const at = useSignal(below);
  const withFile = useSignal(false);
  const type = useSignal('');
  const file = useFile();
  const close = () => { adding.value = null; };
  const into = layerNames.value.get(editedLayer.value ?? '');
  return (
    <Dialog title={withFile.value ? 'Add a prim from a file' : 'Add a prim'} close={close}>
      <label class="setting"><span>Below</span>
        <select value={at.value} onChange={(e) => { at.value = e.currentTarget.value; }}>
          {[...new Set([below, ...ancestors(below).reverse(), '/'])].map((p) =>
            <option key={p} value={p}>{p === '/' ? 'The top of the scene' : p}</option>)}
        </select></label>
      {withFile.value ? <form onSubmit={(e) => { e.preventDefault(); if (file.text.value.trim()) void add(at.value, 'Xform', file.path()); }}>
        <FilePicker value={file.text.value} pick={(f) => { file.text.value = f; }} />
        <div class="buttons">
          <button type="button" onClick={() => { withFile.value = false; }}>Back</button>
          <button class="primary" disabled={!file.text.value.trim()}>Add to {into}</button>
        </div>
      </form> : <>
        {TYPES.map(([name, types]) => <section key={name}><h3>{name}</h3>
          <div class="types">{types.map((t) => <button key={t} onClick={() => void add(at.value, t)}>
            <Icon name={primIcon(t)} />{t.replace(/(?<=.)Light$/, ' light')}</button>)}</div></section>)}
        <section><h3>Other</h3><div class="types">
          <button onClick={() => { withFile.value = true; }}><Icon name="stack" />From a file…</button>
          <button onClick={() => void add(at.value, '')}><Icon name="prim" />Without a type</button></div></section>
        <form class="other-type" onSubmit={(e) => { e.preventDefault(); if (type.value.trim()) void add(at.value, type.value.trim()); }}>
          <TypeField label="Type" of="prims" value={type.value} set={(t) => { type.value = t; }} placeholder="Any other type, also of your own" />
          <button class="button" disabled={!type.value.trim()}>Add</button></form>
        <p class="hint">Goes into {into}.</p>
      </>}
    </Dialog>
  );
}

const KINDS: [ReferenceKind, string, string][] = [
  ['references', 'Reference', 'Always loaded'], ['payload', 'Payload', 'Other programs can leave it out until it is needed']];

function AddReference() {
  const { on, name } = referring.value!;
  const file = useFile();
  const path = useSignal('');
  const kind = useSignal<ReferenceKind>('references');
  const error = useSignal('');
  const close = () => { referring.value = null; };
  return (
    <Dialog title={`Add a reference to ${name}`} close={close}>
      <form onSubmit={async (e) => {
        e.preventDefault();
        const result = await addReference(on, kind.value, file.text.value.trim() && file.path(), path.value.trim());
        if (result.ok) close();
        else error.value = result.error ?? 'USD did not accept this.';
      }}>
        {error.value && <p class="error" role="alert">{error.value}</p>}
        <FilePicker value={file.text.value} pick={(f) => { file.text.value = f; error.value = ''; }} />
        <label class="setting"><span>Target prim</span>
          <input class="field" placeholder="Its default prim" value={path.value} spellcheck={false}
            onInput={(e) => { path.value = e.currentTarget.value; error.value = ''; }} /></label>
        <div class="setting"><span>As</span><div class="switch" role="group" aria-label="As">
          {KINDS.map(([id, label, title]) => <button type="button" key={id} title={title} aria-pressed={kind.value === id}
            onClick={() => { kind.value = id; }}>{label}</button>)}</div></div>
        <div class="buttons">
          <button type="button" onClick={close}>Cancel</button>
          <button class="primary" disabled={!file.text.value.trim() && !path.value.trim()}>
            Add to {layerNames.value.get(editedLayer.value ?? '')}</button>
        </div>
      </form>
    </Dialog>
  );
}

/** Asks for a prim or property that a relationship or a connection leads to. */
function AddTarget() {
  const about = targeting.value!;
  const text = useSignal('');
  const found = useSignal<string[] | null>(null);
  const error = useSignal('');
  const close = () => { targeting.value = null; };
  // Of a material, only materials make sense.
  const kind = about.name.startsWith('material:binding') ? 'material ' : '';
  useEffect(() => {
    // Full paths are typed, not searched for.
    if (text.value.startsWith('/')) return;
    const timer = setTimeout(async () => {
      const { paths } = await usd.search(about.on.layer, kind + text.value || 'a');
      found.value = paths.filter((p) => !p.includes('{'));
    }, 120);
    return () => clearTimeout(timer);
  }, [text.value]);
  const single = !about.isRelationship || isSingle(about.name);
  const set = async (change: Promise<EditResult>) => {
    const result = await change;
    if (result.ok) close();
    else error.value = result.error ?? 'USD did not accept this.';
  };
  const accept = (path: string) => set(addTarget(about, path));
  return (
    <Dialog title={`Choose where ${about.name} leads`} close={close}>
      <form onSubmit={(e) => { e.preventDefault(); void accept(text.value.trim()); }}>
        {error.value && <p class="error" role="alert">{error.value}</p>}
        {!single && about.targets.length > 0 && <ul class="now">{about.targets.map((t) => <li key={t}><span class="value">{t}</span>
          <button type="button" class="icon-button" title={`Take ${t} out`} aria-label={`Take ${t} out`} onClick={async () => {
            const left = about.targets.filter((x) => x !== t);
            const r = await setTargets(about, left);
            if (r.ok) targeting.value = { ...about, targets: left };
            else error.value = r.error ?? 'USD did not accept this.';
          }}><Icon name="close" /></button></li>)}</ul>}
        <input class="field" type="search" aria-label="Prim" autofocus value={text.value} spellcheck={false}
          placeholder={about.isRelationship ? 'Find a prim, or type its path' : 'Type a path, such as /World/Looks/Red/Color.outputs:rgb'}
          onInput={(e) => { text.value = e.currentTarget.value; error.value = ''; }} />
        <div class="choices files">
          <button type="button" class="none" title="Says that it leads nowhere, whatever weaker layers say"
            onClick={() => void set(setTargets(about, []))}>none</button>
          {found.value?.slice(0, 300).map((p) => {
            const at = p.lastIndexOf('/') + 1;
            return <button type="button" key={p} aria-pressed={about.targets.includes(p)} onClick={() => {
              if (about.isRelationship) void accept(p);
              else text.value = `${p}.outputs:`;
            }}><small>{p.slice(0, at)}</small>{p.slice(at)}</button>;
          })}
          {found.value && !found.value.length && <p class="hint">Nothing found.</p>}
        </div>
        <div class="buttons">
          <button type="button" onClick={close}>Cancel</button>
          <button class="primary" disabled={!text.value.trim().startsWith('/')}>Use this path</button>
        </div>
      </form>
    </Dialog>
  );
}

export const AddDialogs = () => <>
  {adding.value && <AddPrim key={`${layer.value}${adding.value.below}`} />}
  {referring.value && <AddReference />}
  {targeting.value && <AddTarget />}
</>;
