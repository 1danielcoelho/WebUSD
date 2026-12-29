// Everything about the selected prim: in the composed scene with the layer
// each value comes from, or in a single layer just what that layer says.
import { signal, useSignal } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { useEffect } from 'preact/hooks';
import {
  fileName, focusLayer, hierarchy, layer, layerColors, layerNames, layers, phase, playing, revision, say, selected, selectedSpec,
  selectRow, setLoaded, shortPath, time,
} from '../app';
import { usd } from '../core/client';
import { isUnder } from '../core/paths';
import type { AttrInfo, LayerNode, ListEdit, ListItem, Meta, MetaValue, PrimInfo, PropertyInfo, ReferenceKind, RelInfo } from '../core/types';
import { edit, editedLayer, placeOf, setVariantTarget, type Place } from '../edits';
import { addingMetadata, addingProperty, addingVariant, addTarget, applying, dragged, foldedMeta, foldMeta, NO_PLACE, referring, sending, targeting } from '../prims';
import { Icon, primIcon } from './icons';
import { METADATA, PROPERTIES, TYPES } from './metadataDocs';
import { Entry, MenuButton, showMenu } from './Popups';
import { Scroll } from './Scroll';
import { explained } from './Tip';
import { Shown, ValueEditor } from './ValueEditor';

/** Keeps the last result of an async query while its inputs change. */
function useQuery<T>(query: () => Promise<T>, deps: unknown[]): T | null {
  const result = useSignal<T | null>(null);
  useEffect(() => {
    let live = true;
    void query().then((r) => { if (live) result.value = r; }).catch(console.error);
    return () => { live = false; };
  }, deps);
  return result.value;
}

function LayerChip({ id, path, title }: { id: string; path?: string; title?: string }) {
  return (
    <button class="layer-chip" style={{ '--layer': layerColors.value.get(id) }}
      title={`${title ? title + '\n' : ''}Show ${shortPath(id)} on its own`} onClick={() => void focusLayer(id, path)}>
      <span class="chip" />{layerNames.value.get(id) ?? id.split('/').at(-1)}
    </button>
  );
}

/** The titles of the sections that the user has closed. */
const closed = signal<ReadonlySet<string>>(new Set(JSON.parse(localStorage.getItem('closedSections') ?? '[]')));
function setClosed(title: string, on: boolean) {
  if (closed.value.has(title) === on) return;
  const next = new Set(closed.value);
  if (on) next.add(title);
  else next.delete(title);
  closed.value = next;
  localStorage.setItem('closedSections', JSON.stringify([...next]));
}
/** @param aside goes to the end of the line with the title. */
function Section({ title, count, children, aside }: {
  title: string; count?: number; children: ComponentChildren; aside?: ComponentChildren;
}) {
  return (
    <details class="section" open={!closed.value.has(title)} onToggle={(e) => setClosed(title, !e.currentTarget.open)}>
      <summary><Icon name="chevron" class="turn" />{title}{count !== undefined && <small>{count}</small>}
        {aside && <><span class="space" />{aside}</>}</summary>
      {children}
    </details>
  );
}

/** Selects the prim that a path leads to, in the composed scene. */
async function goTo(path: string) {
  if (layer.value) await focusLayer(null);
  void selectRow(path.replace(/\.[^/]*$/, ''));
}
/** A path that keeps its end, which tells the most, where there is little room. */
const PathText = ({ path }: { path: string }) => {
  const at = path.lastIndexOf('/') + 1;
  return <span class="path"><span>{path.slice(0, at)}</span><b>{path.slice(at)}</b></span>;
};

/**
 * Where a relationship or a connection leads. A click changes that, and the arrow goes there.
 * @param passedOn the material that the prim gets from elsewhere.
 */
function Targets({ name, targets, on, isRelationship, authored, passedOn }: {
  name: string; targets: string[]; on: Place | null; isRelationship: boolean; authored: boolean;
  passedOn?: { path?: string; from?: string };
}) {
  const over = useSignal(false);
  const about = on && { on, name, targets, isRelationship };
  const other = !targets.length && passedOn?.path;
  const leads = other ? [other] : targets;
  const text = leads.length > 1 ? leads.map((t) => t.split('/').at(-1)).join(', ') : leads[0] ?? (authored ? 'none' : 'not set');
  const shown = leads.length === 1 ? <PathText path={leads[0]} /> : <span class={`one-line ${leads.length ? '' : 'none'}`}>{text}</span>;
  const title = `${leads.join('\n') || text}${other ? `\nBound on ${passedOn!.from}` : ''}`;
  return (
    <div class={`targets ${other ? 'faded' : ''}`} data-over={over.value || undefined}
      onDragOver={(e) => { if (about && dragged.value && isRelationship) { e.preventDefault(); over.value = true; } }}
      onDragLeave={() => { over.value = false; }}
      onDrop={(e) => {
        over.value = false;
        if (!about || !dragged.value || !isRelationship) return;
        e.preventDefault();
        e.stopPropagation();
        void addTarget(about, dragged.value).then((r) => { if (r.error) say(r.error, undefined, 'warning'); });
      }}>
      {about ? <button class="value field" aria-label={`${name}: ${text}`} onClick={() => { targeting.value = about; }}
        title={`${title}\nClick to change${isRelationship ? ', or drag a prim here from the hierarchy' : ''}`}>{shown}</button>
        : <span class="value one-line" title={title}>{shown}</span>}
      {leads.length > 0 && <button class="icon-button go" title={leads.length > 1 ? 'Go to…' : `Go to ${leads[0]}`} aria-label={`Go to where ${name} leads`}
        onClick={(e) => leads.length === 1 ? void goTo(leads[0])
          : showMenu(e, leads.map((t) => <button key={t} onClick={() => void goTo(t)}>{t}</button>))}><Icon name="go" /></button>}
    </div>
  );
}

/** An entry of a list. A path without a file is in the layer itself. */
function ListEntry({ item: i, layer: id }: { item: ListItem; layer?: string | null }) {
  const shift = [i.offset && `offset ${i.offset}`, i.scale && `scale ${i.scale}`].filter(Boolean).join(', ');
  const inside = i.layer ?? (i.asset ? null : id);
  return <>
    {i.text !== undefined && <span class="value">{i.text}</span>}
    {i.asset && (i.layer ? <LayerChip id={i.layer} path={i.path} title={i.asset} />
      : <span class="value">{i.asset}</span>)}
    {i.path && (inside ? <button class="path-link" onClick={() => void focusLayer(inside, i.path)}>{i.path}</button>
      : <span class="value">{i.path}</span>)}
    {shift && <span class="tag">{shift}</span>}
  </>;
}

/** What a list edit does, and to which references, paths or names. */
function ListView({ list, layer: id, composed }: { list: ListEdit; layer?: string | null; composed?: boolean }) {
  return (
    <ul class="list-edit">
      {list.map(({ op, items }) => <li key={op}>
        {!composed && <small title={op === 'explicit' ? 'Replaces the whole list, whatever weaker layers say' : undefined}>{op} </small>}
        {items.length ? <ul>{items.map((i, n) => <li key={n}><ListEntry item={i} layer={id} /></li>)}</ul> : <span class="value none">empty</span>}
      </li>)}
    </ul>
  );
}

/** A row of a section, whose name is cut off rather than wrapped. */
function Line({ name, id = name, kind, docs, depth = 0, from, faded, open, toggle, remove, menu, children }: {
  name: string;
  /** Its whole name, if that is more. */
  id?: string;
  /** What to say about it when the pointer rests on it. */
  kind?: string; docs?: () => Promise<string> | string;
  /** How far it is inside of other rows. */
  depth?: number; faded?: boolean;
  /** The layer that has the value. */
  from?: string;
  /** Set if the row unfolds. */
  open?: boolean; toggle?: () => void;
  remove?: { what: string; run: () => void } | false;
  menu?: (e: MouseEvent) => void;
  children: ComponentChildren;
}) {
  const label = <><span class="chip" title={from && `Set in ${shortPath(from)}`}
    style={{ '--layer': from ? layerColors.value.get(from) : 'transparent' }} />
    {depth > 0 && <span style={{ width: `${depth * 14}px`, flex: 'none' }} />}<span class="cut">{name}</span></>;
  const about = { 'data-name': id, ...explained(id, kind, docs) };
  return (
    <div class={`line ${faded ? 'faded' : ''}`} onContextMenu={menu}>
      {toggle ? <button class="name" aria-expanded={open} onClick={toggle} {...about}>{label}</button>
        : <span class="name" {...about}>{label}</span>}
      <div class="content">{children}</div>
      {remove ? <Remove {...remove} /> : <span />}
    </div>
  );
}

/** Values that a piece of metadata starts with when it is added. */
const STAGE_META: Record<string, string> = { documentation: '', comment: '', defaultPrim: '', upAxis: 'Y',
  metersPerUnit: '1', startTimeCode: '1', endTimeCode: '100', timeCodesPerSecond: '24', framesPerSecond: '24' };
const PRIM_META: Record<string, string> = { active: 'false', kind: 'component', documentation: '', comment: '',
  displayName: '', hidden: 'true', instanceable: 'true' };
const ATTRIBUTE_META: Record<string, string> = { documentation: '', comment: '', displayName: '', displayGroup: '',
  hidden: 'true', interpolation: 'constant', elementSize: '1', colorSpace: 'raw' };
const RELATIONSHIP_META: Record<string, string> = { documentation: '', comment: '', displayName: '', displayGroup: '',
  hidden: 'true' };
const META_OPTIONS: Record<string, string[]> = { upAxis: ['Y', 'Z'],
  bindMaterialAs: ['weakerThanDescendants', 'strongerThanDescendants'],
  interpolation: ['constant', 'uniform', 'varying', 'vertex', 'faceVarying'],
  kind: ['assembly', 'group', 'component', 'subcomponent'] };

/** A piece of metadata, or a dictionary with more of them. */
interface Item { key: string; name: string; meta?: Meta; entries?: Item[] }

const READ_ONLY = 'This cannot be edited in here';
/** Why something cannot be removed from the layer that gets the edits. */
const notOwn = (on: Place | null | undefined, own: boolean) => !on ? READ_ONLY
  : !own && `${layerNames.value.get(editedLayer.value ?? '')}, where edits go, says nothing about it`;

/** Puts "customData:a:b" into a dictionary "a" in "customData". */
function nested(items: Meta[]): Item[] {
  const top: Item[] = [];
  const inside = (key: string, value: Exclude<MetaValue, string>, layer?: string): Item[] =>
    Object.entries(value).map(([name, v]) => {
      const at = `${key}:${name}`;
      return typeof v === 'string' ? { key: at, name, meta: { key: at, value: v, layer } } : { key: at, name, entries: inside(at, v, layer) };
    });
  for (const m of items) {
    const names = m.key.split(':');
    let list = top;
    for (let i = 1; i < names.length; ++i) {
      const key = names.slice(0, i).join(':');
      let group = list.find((e) => e.key === key);
      if (!group) list.push(group = { key, name: names[i - 1], entries: [] });
      list = group.entries ??= [];
    }
    const name = names.at(-1)!;
    // These are not taken apart by the core, as their names could not be told apart, or as they are no dictionaries in USD.
    list.push(m.value && typeof m.value !== 'string' ? { key: m.key, name, meta: m, entries: inside(m.key, m.value, m.layer) }
      : { key: m.key, name, meta: m });
  }
  return top;
}
const leaves = (e: Item): Meta[] => e.entries ? [...e.meta ? [e.meta] : [], ...e.entries.flatMap(leaves)] : [e.meta!];

/**
 * @param on what the metadata belongs to, if it can be changed.
 * @param prim the composed prim that it is about, if there is one.
 * @param prop the property of it that this is about, if any.
 * @param name what it belongs to, in the words of the user.
 */
function Metadata({ items, on, prim, prop, layer: id, name }: {
  items: Meta[]; on?: Place | null; prim?: string | null; prop?: string; layer?: string | null; name: string;
}) {
  const field = (key: string) => key.split(':')[0];
  const menu = ({ key, toggle, open, add, value, own }: { key: string; toggle?: () => void; open?: boolean; add?: () => void; value?: MetaValue; own: boolean }) =>
    (e: MouseEvent) => showMenu(e, <>
      <Entry not={!toggle && 'Only dictionaries have entries'} run={toggle!}>{open ? 'Collapse' : 'Expand'}</Entry>
      <Entry not={!toggle ? 'Only dictionaries have entries' : !add && (on ? 'This is not a dictionary of its own' : READ_ONLY)} run={add!}>Add entry…</Entry>
      <hr />
      <Entry run={() => copy(key)}>Copy name</Entry>
      <Entry not={typeof value !== 'string' && 'Only single values can be copied'} run={() => copy(value as string)}>Copy value</Entry>
      <hr />
      <Entry not={!prim ? 'Metadata of the scene only counts in its root layer' : prop && 'Send the whole property instead'}
        run={() => { sending.value = { prim: prim!, items: [field(key)], from: id ? { layer: id, path: on?.prim ?? prim! } : undefined }; }}>Send opinion to layer…</Entry>
      <Entry not={notOwn(on, own)} run={() => void edit({ kind: 'removeMetadata', ...on!, prop, key })}>Remove</Entry>
    </>);
  const row = ({ key, name: label, meta: m, entries }: Item, depth: number): ComponentChildren => {
    const remove = () => void edit({ kind: 'removeMetadata', ...on!, prop, key });
    const docs = depth ? undefined : () => METADATA[key] ?? '';
    if (entries) {
      const all = leaves({ key, name: label, meta: m, entries });
      const from = new Set(all.map((x) => x.layer));
      const own = all.some((x) => x.own), open = !foldedMeta.value.has(key);
      const toggle = () => foldMeta(key, open);
      // Selected variants and the like only look like dictionaries.
      const add = on && !m && (() => { addingMetadata.value = { on, prop, name, into: key }; });
      return [
        <Line key={key} name={label} id={key} kind="dictionary" docs={docs} depth={depth} from={from.size === 1 ? [...from][0] : undefined}
          open={open} toggle={toggle} remove={!!on && own && { what: key, run: remove }}
          menu={menu({ key, toggle, open, add: add || undefined, value: undefined, own })}>
          <button class="fold-dict" aria-label={`${open ? 'Collapse' : 'Expand'} ${key}`} onClick={toggle}>
            <span class={`fold ${open ? 'open' : ''}`}><Icon name="chevron" /></span>
            {entries.length} {entries.length === 1 ? 'entry' : 'entries'}</button>
          {add && <button class="button small" aria-label={`Add an entry to ${key}`} onClick={add}>Add…</button>}
        </Line>,
        open && entries.map((e) => row(e, depth + 1))];
    }
    const schemas = key === 'apiSchemas' && !prop && on ? () => { applying.value = { on, name }; } : undefined;
    return (
      <Line key={key} name={label} id={key} kind={m!.type === 'raw' ? undefined : m!.type} docs={docs} depth={depth} from={m!.layer}
        menu={menu({ key, value: m!.value, own: !!m!.own })}
        remove={!!on && m!.own && { what: key, run: remove }}>
        {m!.list ? <ListView list={m!.list} layer={m!.layer ?? id} composed={!id} />
          : on && m!.type && typeof m!.value === 'string'
          ? <ValueEditor value={m!.value} type={m!.type} options={META_OPTIONS[key]} label={key} commit={edit}
              edit={(text) => ({ kind: 'metadata', ...on, prop, key, type: m!.type, text })} />
          : <Shown value={m!.value as string ?? ''} label={key} />}
        {schemas && <button class="button small" aria-label="Edit the applied schemas" onClick={schemas}>Edit…</button>}
      </Line>);
  };
  return <div class="lines">{nested(items).map((e) => row(e, 0))}</div>;
}
const copy = (text: string) => void navigator.clipboard.writeText(text);

/** Offers the metadata that is not there yet, and to make up some. */
function AddMetadata({ items, on, prop, of, name }: {
  items: Meta[]; on: Place; prop?: string; of?: 'attribute' | 'relationship';
  /** What gets it, in the words of the user. */
  name: string;
}) {
  const all = of === 'attribute' ? ATTRIBUTE_META : of ? { ...prop!.startsWith('material:binding') && { bindMaterialAs: 'strongerThanDescendants' }, ...RELATIONSHIP_META }
    : on.prim === '/' ? STAGE_META : PRIM_META;
  const there = (key: string) => items.some((m) => m.key === key) && 'It is there already';
  return (
    <div class="add metadata"><MenuButton label="Add…">
      {Object.keys(all).map((key) => <Entry key={key} not={there(key)} run={() => void edit({ kind: 'metadata', ...on, prop, key,
        text: key === 'defaultPrim' ? hierarchy.value?.lines[0]?.row.name ?? '' : all[key] })}>{key}</Entry>)}
      {!prop && on.prim !== '/' && <Entry not={there('apiSchemas')} run={() => { applying.value = { on, name }; }}>apiSchemas…</Entry>}
      <hr />
      <Entry run={() => { addingMetadata.value = { on, prop, name }; }}>Custom…</Entry>
    </MenuButton></div>
  );
}

function Remove({ what, run }: { what: string; run: () => void }) {
  const from = layerNames.value.get(editedLayer.value ?? '') ?? 'the layer';
  const label = `Remove ${what} from ${from}`;
  return <button class="remove" title={label} aria-label={label} onClick={run}><Icon name="remove" /></button>;
}

const ARCS: Record<ReferenceKind, [name: string, docs: string]> = {
  references: ['reference', 'Another file or prim whose content goes in here.'],
  payload: ['payload', 'Another file or prim whose content goes in here, and that can be loaded and unloaded.'],
  inherits: ['inherit', 'Another prim of the scene that this one follows.'],
  specializes: ['specialize', 'Another prim of the scene that this one starts out as.'],
};
/** What a prim brings in from other files and prims, and from where that is asked for. */
function References({ info, on }: { info: PrimInfo; on: Place | null }) {
  const count = info.references.reduce((n, r) => n + r.list.reduce((m, l) => m + l.items.length, 0), 0);
  return (
    <Section title="References" count={count} aside={info.payloads &&
      <button class="aside" title="With everything below it. This does not change the files."
        onClick={(e) => { e.preventDefault(); void setLoaded(info.path, !info.loaded); }}>{info.loaded ? 'unload' : 'load'} payload</button>}>
      <div class="lines">{info.references.flatMap((r) => r.list.flatMap(({ op, items }) => items.map((item, index) => {
        const [name, docs] = ARCS[r.kind];
        return <Line key={`${r.kind}${r.in}${op}${index}`} from={r.in}
          name={op === 'delete' ? `not this ${name}` : name} kind={op}
          docs={() => docs}
          remove={!!on && r.own && { what: `this ${name}`,
            run: () => void edit({ kind: 'removeReference', ...on, list: r.kind, op, index }) }}>
          <div class="reference"><ListEntry item={item} layer={r.in} />{!item.asset && !item.path && <span class="value none">nothing</span>}</div>
        </Line>;
      })))}</div>
      {on && <div class="add"><button class="button" onClick={() => { referring.value = { on, name: info.name }; }}>Add…</button></div>}
    </Section>
  );
}

/** The keys that one layer has for an attribute. */
function Keys({ id, prim, attr, editable }: { id: string; prim: string; attr: AttrInfo; editable: boolean }) {
  const keys = useQuery(() => usd.timeSamples(id, prim, attr.name), [id, prim, attr.name, revision.value]);
  if (!keys?.length) return null;
  return <>
    <h4>{attr.samples!.toLocaleString()} keys{keys.length < attr.samples! ? `, the first ${keys.length} of them` : ''}</h4>
    <div class="lines keys">
      {keys.map((k) => (
        <Line key={k.time} name={String(k.time)} remove={editable && { what: `the key at ${k.time}`,
          run: () => void edit({ kind: 'removeValue', layer: id, prim, name: attr.name, time: k.time }) }}>
          <ValueEditor {...k} type={attr.type} label={`${attr.name} at ${k.time}`} commit={edit}
            load={() => usd.valueText(id, prim, attr.name, k.time)}
            edit={editable ? (text) => ({ kind: 'value', layer: id, prim, name: attr.name, text, time: k.time }) : null} />
        </Line>
      ))}
    </div>
  </>;
}

/** The unfolded part of a property: who says what about it. */
function PropertyDetails({ prim, name, on, of }: { prim: string; name: string; on: Place | null; of: 'attribute' | 'relationship' }) {
  const info: PropertyInfo | null = useQuery(
    () => usd.propertyInfo(prim, name, time.peek()), [prim, name, revision.value]);
  if (!info) return null;
  return (
    <div class="details">
      {info.value && info.value.length > 60 && <pre>{info.value}</pre>}
      {info.stack.length > 0 && <>
        <h4>Opinions, strongest first</h4>
        <ol class="opinions">
          {info.stack.map((o, i) => (
            <li key={i}>
              <LayerChip id={o.layer} path={o.path.replace(/\.[^/]*$/, '')} />
              {o.list && <ListView list={o.list} layer={o.layer} />}
              {(!o.list || o.value !== undefined || !!o.samples) && <span class="value">
                {o.value ?? (o.samples ? '' : 'no value')}
                {o.samples ? <small> {o.samples} time samples</small> : null}
              </span>}
            </li>
          ))}
        </ol>
      </>}
      {(info.metadata.length > 0 || on) && <h4>Metadata</h4>}
      <Metadata items={info.metadata} on={on} prop={name} name={name} />
      {on && <AddMetadata items={info.metadata} on={on} prop={name} of={of} name={name} />}
    </div>
  );
}

/** @param on what an edit is about, if the prim can be changed. */
function PropertyRow({ prim, composed, id, on, attr, rel, material }: {
  prim: string; /** The prim in the scene that it is about, if there is one. */ composed: string | null;
  id: string | null; on: Place | null; attr?: AttrInfo; rel?: RelInfo;
  /** The material that the prim ends up with, for the property that says so. */
  material?: PrimInfo['material'];
}) {
  const open = useSignal(false);
  const { name, authored, layer: from } = (attr ?? rel)!;
  const toggle = () => { open.value = !open.value; };
  const targets = attr?.connections ?? rel?.targets;
  // On its own, a layer may have nothing but keys. Those are listed below.
  const onlyKeys = id && attr?.samples && !attr.value;
  const of = attr ? 'attribute' : 'relationship';
  const meta = ((attr ?? rel)?.metadata ?? []).filter((m) => m.key !== 'timeSamples');
  const own = !!on && !!(attr ?? rel)?.own;
  const remove = () => void edit({ kind: 'removeValue', ...on!, name });
  const unset = !authored && 'No layer says anything about it. This is the default of its schema.';
  const menu = (e: MouseEvent) => showMenu(e, <>
    <Entry run={toggle}>{open.value ? 'Hide details' : 'Show details'}</Entry>
    <Entry not={id ? 'You are looking at that layer' : unset} title={from && `Goes to ${layerNames.value.get(from)}`} run={() => void focusLayer(from!)}>Show the layer that sets it</Entry>
    <hr />
    <Entry run={() => copy(name)}>Copy name</Entry>
    <Entry run={() => copy(`${prim}.${name}`)}>Copy path</Entry>
    <Entry not={!attr?.value && !targets?.length && 'It has no value'} run={async () => copy(!attr ? targets!.join('\n')
      : (await usd.valueText(id, prim, name, id ? NaN : time.value)) ?? attr.value ?? '')}>Copy value</Entry>
    <hr />
    <Entry not={!on && READ_ONLY} run={() => { addingMetadata.value = { on: on!, prop: name, name }; }}>Add metadata…</Entry>
    <Entry not={composed ? unset : 'This prim is not part of the composed scene'} title="Moves what one layer says about it into another layer"
      run={() => { sending.value = { prim: composed!, items: [`.${name}`], from: id ? { layer: id, path: prim } : undefined }; }}>Send opinion to layer…</Entry>
    <Entry not={notOwn(on, own)} title={`Only from ${layerNames.value.get(editedLayer.value ?? '')}`} run={remove}>Remove</Entry>
  </>);
  return (
    <div class="prop">
      <Line name={name} kind={attr?.type ?? 'relationship'} docs={async () => (await usd.documentation(id, prim, name)) || PROPERTIES[name]} from={from} faded={!authored}
        open={open.value} toggle={toggle} menu={menu} remove={own && { what: name, run: remove }}>
        {rel || targets?.length ? <Targets name={name} targets={targets ?? []} on={on} isRelationship={!!rel} authored={authored} passedOn={material} />
          : onlyKeys ? null
          : attr ? <ValueEditor value={attr.value ?? ''} type={attr.type} size={attr.size} options={attr.options}
              label={name} commit={edit} load={() => usd.valueText(id, prim, name, id ? NaN : time.value)}
              edit={on && ((text) => ({ kind: 'value', ...on, name, text, time: on.layer ? NaN : time.value }))} />
          : null}
        {attr?.samples ? <button class="tag" onClick={toggle}
          title={attr.keyed ? 'Number of keys. A new value becomes a key at the current time.' : 'Number of keys'}>
          {attr.samples} keys</button> : null}
      </Line>
      {open.value && (id
        ? <div class="details"><Metadata layer={id} on={on} prop={name} name={name}
            items={[{ key: 'type', value: attr?.type ?? 'relationship' }, ...meta]} />
            {on?.layer && <AddMetadata items={meta} on={on} prop={name} of={of} name={name} />}
            {attr?.samples ? <Keys id={id} prim={prim} attr={attr} editable={!!on?.layer} /> : null}</div>
        : <PropertyDetails prim={prim} name={name} on={on} of={of} />)}
    </div>
  );
}

/** Whether to list properties that no layer sets. Stays from one prim to the next. */
const withDefaults = signal(false);

function Properties({ info, prim, id, on }: { info: PrimInfo; prim: string | null; id: string | null; on: Place | null }) {
  const filter = useSignal('');
  // What one can see is what one may want to give a material.
  const needsMaterial = !!info.material?.path || primIcon(info.type) === 'mesh';
  const props = [
    ...info.attrs.map((attr) => ({ name: attr.name, usual: attr.authored, attr })),
    ...info.rels.map((rel) => ({ name: rel.name, usual: rel.authored || (needsMaterial && rel.name === 'material:binding'), rel })),
  ];
  const q = filter.value.toLowerCase();
  const shown = props.filter((p) => (withDefaults.value || id || p.usual) && p.name.toLowerCase().includes(q));
  const hidden = props.filter((p) => !p.usual).length;
  return (
    <Section title="Properties" count={shown.length} aside={!id && hidden > 0 &&
      <button class="aside" onClick={(e) => {
        e.preventDefault(); // does not fold the section
        withDefaults.value = !withDefaults.value;
      }}>{withDefaults.value ? 'hide' : 'show'} {hidden} {hidden === 1 ? 'default' : 'defaults'}</button>}>
      {props.length > 8 && <input class="filter" type="search" placeholder="Filter properties"
        value={filter.value} onInput={(e) => { filter.value = e.currentTarget.value; }} />}
      <div class="lines">{shown.map((p) => <PropertyRow key={p.name} prim={info.path} composed={prim} id={id} on={on}
        material={p.name === 'material:binding' ? info.material : undefined}
        attr={'attr' in p ? p.attr : undefined} rel={'rel' in p ? p.rel : undefined} />)}</div>
      {on && <div class="add"><button class="button" onClick={() => { addingProperty.value = { on, name: info.name }; }}>Add…</button></div>}
    </Section>
  );
}

/** Says that a layer is shown without its sublayers, and leads to them. */
function Sublayers({ id }: { id: string }) {
  const find = (list: LayerNode[]): LayerNode | undefined => {
    for (const l of list) {
      const hit = l.id === id ? l : find(l.children);
      if (hit) return hit;
    }
  };
  const subs = find(layers.value?.stack ?? [])?.children ?? [];
  if (!subs.length) return null;
  return (
    <Section title="Sublayers" count={subs.length}>
      <p class="hint">Not included here: you see only what {layerNames.value.get(id)} itself authors.</p>
      <ol class="opinions">{subs.map((l) => <li key={l.id}>
        {l.muted || l.missing ? <span class="value none">{l.name} ({l.muted ? 'muted' : 'not found'})</span>
          : <LayerChip id={l.id} />}</li>)}</ol>
    </Section>
  );
}

/** Makes edits to a prim go into its selected variant. */
function VariantPencil({ prim, set, name }: { prim: string; set: string; name: string }) {
  const now = layers.value?.inVariant;
  const on = now?.prim === prim && now.set === set;
  const title = !name ? 'Pick a variant to put edits into it' : on ? `Edits to this prim go into the variant ${name}. Click to put them next to the variants again.`
    : `Put edits to this prim, and to those below it, into the variant ${name}`;
  return <button class="icon-button pencil-in" aria-label={title} title={title} aria-pressed={on} disabled={!name}
    onClick={() => void setVariantTarget(prim, on ? '' : set, on ? '' : name)}><Icon name="pencil" /></button>;
}

/** Without anything to show, it is empty. */
export const Inspector = () => (
  <aside class="inspector" aria-label="Details">{phase.value === 'ready' && <Details />}</aside>
);

function Details() {
  const shown = layer.value;
  const path = (shown ? selectedSpec.value : selected.value) ?? '/';
  const prim = selected.value;
  // While playing, reading every value again would slow the picture down.
  const at = playing.value ? 0 : time.value;
  const info = useQuery(
    async () => ({ id: shown, path, prim,
      info: shown ? await usd.specInfo(shown, path, prim) : await usd.primInfo(path, time.peek()) }),
    [shown, path, prim, at, revision.value]);
  if (!info) return null;
  // Until the answer for a new selection is there, the last one stays.
  const { id, info: p } = info;
  if (!p) return <p class="hint">Nothing here for {info.path}.</p>;
  const isRoot = p.path === '/';
  const on = p.locked ? null : placeOf(id, p.path, info.prim);
  /** Looking at one layer while the edits go to another one. */
  const apart = !!id && !on?.layer;
  const states = [p.active === false && 'inactive', p.loaded === false && 'unloaded',
    p.visible === false && 'hidden', p.instance && 'instance', p.proxy && 'instance proxy',
    p.purpose && p.purpose !== 'default' && p.purpose, p.kind].filter(Boolean) as string[];
  const add = on && !apart ? on : null;
  /** Why nothing can be added to the prim. */
  const fixed = isRoot ? 'Select a prim for this' : !on && (p.locked ?? NO_PLACE);
  const variant = layers.value?.inVariant, inside = !id && variant && isUnder(p.path, variant.prim) ? variant : null;
  const name = isRoot ? (id ? layerNames.value.get(id)! : fileName.value) : p.name || p.path;
  // They come first, as they decide about all the rest.
  const variants = <Section title="Variants" count={p.variants?.length ?? 0}>
    <div class="lines">{p.variants?.map((v) => (
      <Line key={v.set} name={v.set} kind="variant set">
        <select class="field choice" aria-label={`Variant ${v.set}`} value={v.selection} disabled={!on} onChange={(e) =>
          void edit({ kind: 'variant', ...on!, set: v.set, name: e.currentTarget.value })}>
          <option value="">{id ? 'not set here' : 'none'}</option>
          {v.options.map((o) => <option key={o}>{o}</option>)}
        </select>
        {on && !on.layer && <VariantPencil prim={p.path} set={v.set} name={v.selection} />}
      </Line>
    ))}</div>
    {on && <div class="add"><button class="button" onClick={() => {
      addingVariant.value = { on, name, sets: p.variants?.map((v) => v.set) ?? [] };
    }}>Add…</button></div>}
  </Section>;
  return (
    <Scroll onContextMenu={(e) => showMenu(e, <>
      <Entry not={isRoot && 'Select a prim for this'} run={() => copy(p.path)}>Copy path</Entry>
      <hr />
      <Entry not={fixed} run={() => { addingVariant.value = { on: on!, name, sets: p.variants?.map((v) => v.set) ?? [] }; }}>Add variant…</Entry>
      <Entry not={fixed} run={() => { addingProperty.value = { on: on!, name }; }}>Add property…</Entry>
      <Entry not={fixed} run={() => { referring.value = { on: on!, name }; }}>Add reference…</Entry>
      <Entry not={!add && (p.locked ?? (apart && on ? 'Edits go to another layer' : NO_PLACE))} run={() => { addingMetadata.value = { on: add!, name }; }}>Add metadata…</Entry>
      <Entry not={fixed} run={() => { applying.value = { on: on!, name }; }}>Edit schemas…</Entry>
      <hr />
      <Entry not={(id && 'A single layer has no defaults') || (isRoot && 'Select a prim for this')}
        run={() => { withDefaults.value = !withDefaults.value; }}>{withDefaults.value ? 'Hide' : 'Show'} properties at their defaults</Entry>
    </>)}>
      <header>
        <Icon name={isRoot ? 'stack' : primIcon(p.type)} />
        <div>
          <p class="kind">{isRoot ? (id ? 'Selected layer' : 'Composed scene') : 'Selected prim'}
            {id && !isRoot && <>, in <LayerChip id={id} /></>}</p>
          <h1>{name}</h1>
          <p class="sub">{isRoot ? (id ? shortPath(id) : 'Nothing selected. This is the metadata of the stage.')
            : <span {...explained(p.type || 'untyped prim', undefined, () => p.type ? TYPES[p.type] ?? usd.schemaDocumentation(p.type) : 'A prim without a type is only there to hold others, or to add to what another layer says.')}>
              {`${id ? p.spec.toLowerCase() + ' ' : ''}${p.type || 'untyped prim'}`}</span>}
            {states.map((s) => <span key={s} class="tag">{s}</span>)}
            {inside && !on?.layer && <span class="tag" title={`Edits to this prim go into the variant ${inside.name} of ${inside.prim}`}>edits variant {inside.name}</span>}
            {!on && <span class="tag" title={p.locked}>read-only</span>}</p>
          {!isRoot && <button class="prim-path" title="Copy path"
            onClick={() => void navigator.clipboard.writeText(p.path)}>{p.path}</button>}
        </div>
      </header>

      {id && isRoot && <Sublayers id={id} />}

      {!isRoot && variants}

      {!isRoot && <Properties key={`${id}${p.path}`} info={p} prim={id ? info.prim : p.path} id={id} on={on} />}

      {!isRoot && <References key={`refs${id}${p.path}`} info={p} on={on} />}

      <Section title="Metadata" count={nested(p.metadata).length}>
        <Metadata items={p.metadata} on={on} prim={isRoot ? null : id ? info.prim : p.path} layer={id} name={name} />
        {add && <AddMetadata items={p.metadata} on={add} name={name} />}
      </Section>

      {!!p.stack?.length && <Section title="Composed from" count={p.stack.length}>
        <ol class="opinions">
          {p.stack.map((o, i) => (
            <li key={i}>
              <LayerChip id={o.layer} path={o.path} />
              <span class="value"><small>{o.arc}</small> {o.path}</span>
            </li>
          ))}
        </ol>
      </Section>}
    </Scroll>
  );
}
