// The dialogs that add a prim, a reference to a prim, or the target of a relationship.
import { batch, useSignal } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { useEffect } from 'preact/hooks';
import { layer, layerColors, layerNames, layers, shortPath, target } from '../app';
import { usd } from '../core/client';
import { ancestors, isUnder } from '../core/paths';
import type { EditResult, ReferenceKind } from '../core/types';
import { edit, editedLayer, type Place } from '../edits';
import { usdFiles } from '../files/intake';
import { adding, addReference, addTarget, BINDING, isSingle, NO_PLACE, placeBelow, referring, setTargets, targeting } from '../prims';
import { Icon, primIcon, type IconName } from './icons';
import { Dialog } from './Popups';
import { TypeField } from './AddData';

const TYPES: [string, string[]][] = [
  ['Groups', ['Xform', 'Scope']],
  ['Shapes', ['Cube', 'Sphere', 'Cylinder', 'Cone', 'Capsule', 'Plane']],
  ['Lights', ['DistantLight', 'DomeLight', 'RectLight', 'SphereLight', 'DiskLight']],
  ['Camera', ['Camera']],
];

/** A field for a USD file, with all those of the open folder below it. */
export function FilePicker({ value, pick }: { value: string; pick: (path: string) => void }) {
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
export function useFile() {
  const text = useSignal('');
  const known = useSignal<string[]>([]);
  useEffect(() => { void usdFiles(target.value!.source, []).then((l) => { known.value = l; }); }, []);
  return { text, path: () => fullPath(text.value.trim(), known.value.includes(text.value.trim()) || isLoaded(text.value.trim())) };
}
const isLoaded = (file: string) => layerNames.value.has(fullPath(file, true));

/** A name with a number that is not taken, like the core would find it. */
function freeName(name: string, taken: Set<string>): string {
  if (!taken.has(name)) return name;
  const base = name.replace(/\d+$/, '');
  for (let n = Math.max(1, Number(name.slice(base.length)) + 1); ; ++n) if (!taken.has(base + n)) return base + n;
}
const IDENTIFIER = /^[\p{L}_][\p{L}\p{N}_]*$/u;

function AddPrim() {
  const { below } = adding.value!;
  const at = useSignal(below);
  /** Where it goes, and the names that are taken there. Undefined until that is known. */
  const place = useSignal<Place | null | undefined>(undefined);
  const taken = useSignal(new Set<string>());
  /** Null for as long as the user types none. Then it follows the type. */
  const typed = useSignal<string | null>(null);
  const type = useSignal<string | null>(null);
  const custom = useSignal<string | null>(null);
  const error = useSignal('');
  useEffect(() => {
    let live = true;
    void placeBelow(at.value).then(async (to) => {
      const [[, rows]] = to ? await usd.children(to.layer, [to.prim]) : [['', []]];
      if (live) batch(() => { place.value = to; taken.value = new Set(rows.map((r) => r.name)); });
    });
    return () => { live = false; };
  }, [at.value]);

  const close = () => { adding.value = null; };
  const picked = custom.value !== null ? custom.value.trim() : type.value;
  const isType = custom.value !== null ? IDENTIFIER.test(picked!) : picked !== null;
  const name = typed.value?.trim() ?? freeName(isType && picked || 'Prim', taken.value);
  const wrong = place.value === null ? NO_PLACE
    : typed.value === null || !name ? '' : !IDENTIFIER.test(name) ? 'Names have letters, digits and _, and no digit at the start.'
    : taken.value.has(name) ? `There already is a ${name} here.` : '';
  const ready = !!place.value && isType && !!name && !wrong;
  const add = async () => {
    if (!ready) return;
    const result = await edit({ kind: 'addPrim', ...place.value!, name, type: picked! });
    if (result.ok) close();
    else error.value = result.error ?? 'USD did not accept this.';
  };
  const id = editedLayer.value ?? '', inside = layers.value?.inVariant;
  const pick = (t: string) => { type.value = t; custom.value = null; error.value = ''; };
  const TypeButton = ({ t, icon, children }: { t: string; icon: IconName; children: ComponentChildren }) =>
    <button type="button" aria-pressed={custom.value === null && type.value === t} onClick={() => pick(t)} onDblClick={() => void add()}>
      <Icon name={icon} />{children}</button>;
  return (
    <Dialog title="Add a prim" close={close}>
      <form class="add-prim" onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <div class="setting"><span>Layer</span>
          <span class="layer-chip" title={shortPath(id)} style={{ '--layer': layerColors.value.get(id) }}><span class="chip" />{layerNames.value.get(id)}
            {inside && place.value && isUnder(place.value.prim, inside.prim) && <small>variant {inside.name}</small>}</span></div>
        <label class="setting"><span>Parent</span>
          <select value={at.value} onChange={(e) => { at.value = e.currentTarget.value; }}>
            {[...new Set([below, ...ancestors(below).reverse(), '/'])].map((p) =>
              <option key={p} value={p}>{p === '/' ? 'None, at the top of the scene' : p}</option>)}
          </select></label>
        <label class="setting"><span>Name</span>
          <input class="field" aria-label="Name" autofocus spellcheck={false} value={typed.value ?? name} onFocus={(e) => e.currentTarget.select()}
            onInput={(e) => { typed.value = e.currentTarget.value; error.value = ''; }} /></label>
        <div class="setting tall"><span>Type</span><div class="type-box">
          {TYPES.map(([title, types]) => <section key={title}><h3>{title}</h3>
            <div class="types">{types.map((t) => <TypeButton key={t} t={t} icon={primIcon(t)}>{t.replace(/(?<=.)Light$/, ' light')}</TypeButton>)}</div></section>)}
          <section><h3>Other</h3><div class="types">
            <TypeButton t="" icon="prim">Without a type</TypeButton>
            <div class="custom-type" data-on={custom.value !== null || undefined} onClick={(e) => e.currentTarget.querySelector('input')!.focus()}
              onFocusIn={() => { custom.value ??= ''; }}>
              <span>Custom type</span>
              <TypeField label="Custom type" of="prims" value={custom.value ?? ''} set={(t) => { custom.value = t; error.value = ''; }} placeholder="MyCustomType" />
            </div></div></section>
        </div></div>
        <p class="error" role="alert">{error.value || wrong}</p>
        <div class="buttons">
          <button type="button" onClick={close}>Cancel</button>
          <button class="primary" disabled={!ready}>Add</button>
        </div>
      </form>
    </Dialog>
  );
}

/** The prims that a text finds, while it is no whole path. Null until there is an answer. */
function usePrims(on: string | null, text: string, kind = ''): string[] | null {
  const found = useSignal<string[] | null>(null);
  useEffect(() => {
    // Full paths are typed, not searched for.
    if (text.startsWith('/')) return;
    const timer = setTimeout(async () => {
      const { paths } = await usd.search(on, kind + text || 'a');
      found.value = paths.filter((p) => !p.includes('{'));
    }, 120);
    return () => clearTimeout(timer);
  }, [text]);
  return found.value;
}
const PathButton = ({ path, pressed, pick }: { path: string; pressed: boolean; pick: () => void }) => {
  const at = path.lastIndexOf('/') + 1;
  return <button type="button" aria-pressed={pressed} onClick={pick}><small>{path.slice(0, at)}</small>{path.slice(at)}</button>;
};

const KINDS: [ReferenceKind, string, string][] = [
  ['references', 'Reference', 'Another file or prim whose content goes in here. Always loaded.'],
  ['payload', 'Payload', 'Like a reference, but other programs can leave it out until it is needed.'],
  ['inherits', 'Inherit', 'Follows another prim of the scene. Changes to that one arrive here, also from stronger layers.'],
  ['specializes', 'Specialize', 'Starts out as another prim of the scene. Anything that is said about this one is stronger.']];

function AddReference() {
  const { on, name } = referring.value!;
  const file = useFile();
  const path = useSignal('');
  const kind = useSignal<ReferenceKind>('references');
  const error = useSignal('');
  const found = usePrims(on.layer, path.value);
  const close = () => { referring.value = null; };
  const inScene = kind.value === 'inherits' || kind.value === 'specializes';
  return (
    <Dialog title={`Add a reference to ${name}`} close={close}>
      <form onSubmit={async (e) => {
        e.preventDefault();
        const result = await addReference(on, kind.value, !inScene && file.text.value.trim() ? file.path() : '', path.value.trim());
        if (result.ok) close();
        else error.value = result.error ?? 'USD did not accept this.';
      }}>
        <div class="switch kinds" role="group" aria-label="Kind">
          {KINDS.map(([id, label]) => <button type="button" key={id} aria-pressed={kind.value === id}
            onClick={() => { kind.value = id; path.value = error.value = ''; }}>{label}</button>)}</div>
        <p class="about-kind">{KINDS.find(([id]) => id === kind.value)![2]}</p>
        {inScene ? <>
          <input class="field" type="search" placeholder="Find a prim, or type its path" aria-label="Target prim" autofocus value={path.value} spellcheck={false}
            onInput={(e) => { path.value = e.currentTarget.value; error.value = ''; }} />
          <div class="choices files">{found?.slice(0, 300).map((p) => <PathButton key={p} path={p} pressed={p === path.value} pick={() => { path.value = p; }} />)}
            {found && !found.length && <p class="hint">Nothing found.</p>}</div>
        </> : <FilePicker value={file.text.value} pick={(f) => { file.text.value = f; error.value = ''; }} />}
        <label class="setting" style={inScene ? { visibility: 'hidden' } : undefined}><span>Target prim</span>
          <input class="field" placeholder="Its default prim" value={path.value} spellcheck={false}
            onInput={(e) => { path.value = e.currentTarget.value; error.value = ''; }} /></label>
        <p class="error" role="alert">{error.value}</p>
        <div class="buttons">
          <button type="button" onClick={close}>Cancel</button>
          <button class="primary" disabled={inScene ? !path.value.startsWith('/') : !file.text.value.trim() && !path.value.trim()}>
            Add to {layerNames.value.get(editedLayer.value ?? '')}</button>
        </div>
      </form>
    </Dialog>
  );
}

const PURPOSES: [string, string, string][] = [['', 'All purposes', 'For everything that has no binding of its own'],
  [':preview', 'Preview', 'Only where previews are drawn, such as here'], [':full', 'Full', 'Only for final renders']];

/** Asks for a prim or property that a relationship or a connection leads to. */
function AddTarget() {
  const about = targeting.value!;
  const text = useSignal('');
  const error = useSignal('');
  const close = () => { targeting.value = null; };
  // Of a material, only materials make sense.
  const kind = about.name.startsWith('material:binding') ? 'material ' : '';
  const found = usePrims(about.on.layer, text.value, kind);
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
        {BINDING.test(about.name) && !about.on.layer && <div class="setting"><span>Used for</span>
          <div class="switch" role="group" aria-label="Used for">{PURPOSES.map(([end, label, title]) => {
            const name = `material:binding${end}`;
            return <button type="button" key={end} title={title} aria-pressed={about.name === name}
              onClick={() => { targeting.value = { ...about, name, targets: [] }; }}>{label}</button>;
          })}</div></div>}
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
          {found?.slice(0, 300).map((p) => <PathButton key={p} path={p} pressed={about.targets.includes(p)} pick={() => {
            if (about.isRelationship) void accept(p);
            else text.value = `${p}.outputs:`;
          }} />)}
          {found && !found.length && <p class="hint">Nothing found.</p>}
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
