// Everything about the selected prim: in the composed scene with the layer
// each value comes from, or in a single layer just what that layer says.
import { signal, useSignal } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { useEffect } from 'preact/hooks';
import {
  fileName, focusLayer, hierarchy, layer, layerColors, layerNames, layers, phase, playing, revision, say, selected, selectedSpec,
  selectRow, shortPath, time,
} from '../app';
import { usd } from '../core/client';
import type { AttrInfo, LayerNode, ListEdit, ListItem, Meta, MetaValue, PrimInfo, PropertyInfo, RelInfo } from '../core/types';
import { edit, editedLayer, placeOf, type Place } from '../edits';
import { addingMetadata, addingProperty, addTarget, dragged, referring, targeting } from '../prims';
import { Icon, primIcon } from './icons';
import { Dialog, MenuButton, showMenu, Skeleton } from './Popups';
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

/** @param aside goes to the end of the line with the title. */
function Section({ title, count, children, closed, aside }: {
  title: string; count?: number; children: ComponentChildren; closed?: boolean; aside?: ComponentChildren;
}) {
  return (
    <details class="section" open={!closed}>
      <summary><Icon name="chevron" class="turn" />{title}{count !== undefined && <small>{count}</small>}
        {aside && <><span class="space" />{aside}</>}</summary>
      {children}
    </details>
  );
}

function PathLinks({ paths }: { paths: string[] }) {
  return <>{paths.map((p) => (
    <button key={p} class="path-link" title={p} onClick={async () => {
      if (layer.value) await focusLayer(null);
      void selectRow(p.replace(/\.[^/]*$/, ''));
    }}>{p}</button>
  ))}</>;
}

/** Where a relationship or a connection leads, to follow and to change. */
function Targets({ name, targets, on, isRelationship }: {
  name: string; targets: string[]; on: Place | null; isRelationship: boolean;
}) {
  const over = useSignal(false);
  if (!on) return targets.length ? <PathLinks paths={targets} /> : <span class="value none">no targets</span>;
  const about = { on, name, targets, isRelationship };
  return (
    <div class="targets" data-over={over.value || undefined}
      onDragOver={(e) => { if (dragged.value && isRelationship) { e.preventDefault(); over.value = true; } }}
      onDragLeave={() => { over.value = false; }}
      onDrop={(e) => {
        over.value = false;
        if (!dragged.value || !isRelationship) return;
        e.preventDefault();
        e.stopPropagation();
        void addTarget(about, dragged.value).then((r) => { if (r.error) say(r.error, undefined, 'warning'); });
      }}>
      {targets.length ? <PathLinks paths={targets} /> : <span class="value none">no targets</span>}
      <button class="icon-button" aria-label={`Change ${name}`}
        title={isRelationship ? 'Change the targets. You can also drag a prim here from the hierarchy.' : 'Change what this is connected to'}
        onClick={() => { targeting.value = about; }}><Icon name="pencil" /></button>
    </div>
  );
}

/** All materials of the scene. Read again in the background, so that nobody waits for them. */
const materials = signal<string[]>([]);
let readAt = -1;
function readMaterials() {
  if (readAt === revision.peek()) return;
  readAt = revision.peek();
  void usd.materials().then((list) => { materials.value = list; }).catch(console.error);
}

/** What an object looks like, and which prim says so. */
function Material({ info, on }: { info: PrimInfo; on: Place }) {
  useEffect(readMaterials, [revision.value]);
  const { path, from } = info.material!;
  const own = from === info.path && path;
  const all = [...new Set([...(path ? [path] : []), ...materials.value])];
  const nameOf = (p: string) => p.split('/').at(-1)!;
  const twice = new Set(all.map(nameOf).filter((n, i, list) => list.indexOf(n) !== i));
  return (
    <Section title="Material">
      <div class="lines"><Line name={!path ? 'binding' : own ? 'bound here' : `from ${nameOf(from!)}`} title={from && `Bound on ${from}`}>
        <div class="with-swatch">
          <select class="field choice" aria-label="Material" value={own || ''}
            onChange={(e) => void edit({ kind: 'bind', layer: null, prim: on.prim, material: e.currentTarget.value })}>
            <option value="">{path && !own ? nameOf(path) : 'none'}</option>
            {all.map((m) => <option key={m} value={m}>{twice.has(nameOf(m)) ? m : nameOf(m)}</option>)}
          </select>
          {path && <button class="icon-button" title={`Go to ${path}`} aria-label="Go to the material" onClick={() => void selectRow(path)}>
            <Icon name="chevron" /></button>}
        </div></Line></div>
    </Section>
  );
}

/** An entry of a list. A path without a file is in the layer itself. */
function Item({ item: i, layer: id }: { item: ListItem; layer?: string | null }) {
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
        {items.length ? <ul>{items.map((i, n) => <li key={n}><Item item={i} layer={id} /></li>)}</ul> : <span class="value none">empty</span>}
      </li>)}
    </ul>
  );
}

/** A row of a section, whose name is cut off rather than wrapped. */
function Line({ name, of, title, from, faded, open, toggle, remove, menu, children }: {
  name: string;
  /** The dictionary that it is in. */
  of?: string; title?: string; faded?: boolean;
  /** The layer that has the value. */
  from?: string;
  /** Set if the row unfolds. */
  open?: boolean; toggle?: () => void;
  remove?: { what: string; run: () => void } | false;
  menu?: (e: MouseEvent) => void;
  children: ComponentChildren;
}) {
  const label = <><span class="chip" title={from && `Set in ${shortPath(from)}`}
    style={{ '--layer': from ? layerColors.value.get(from) : 'transparent' }} /><span class="cut">{name}{of && <small> {of}</small>}</span></>;
  return (
    <div class={`line ${faded ? 'faded' : ''}`} onContextMenu={menu}>
      {toggle ? <button class="name" aria-expanded={open} title={title ?? name} onClick={toggle}>{label}</button>
        : <span class="name" title={title ?? name}>{label}</span>}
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
  interpolation: ['constant', 'uniform', 'varying', 'vertex', 'faceVarying'],
  kind: ['assembly', 'group', 'component', 'subcomponent'] };

/** On one line, with the rest a click away. */
function MetaTree({ value, label }: { value: MetaValue; label: string }) {
  const text = (v: MetaValue): string => typeof v === 'string' ? v
    : Object.entries(v).map(([k, x]) => `${k}: ${typeof x === 'string' ? x : `{ ${text(x)} }`}`).join(', ');
  const open = useSignal(false);
  if (typeof value === 'string') return <Shown value={value} label={label} />;
  return <>
    <button class="value one-line" title="Click to see all of it" onClick={() => { open.value = true; }}>{text(value)}</button>
    {open.value && <Dialog wide title={label} close={() => { open.value = false; }}><Dictionary value={value} /></Dialog>}
  </>;
}
function Dictionary({ value }: { value: Exclude<MetaValue, string> }) {
  return (
    <dl class="dict">
      {Object.entries(value).map(([k, v]) => <div key={k}><dt>{k}</dt>
        <dd>{typeof v === 'string' ? <span class="value">{v}</span> : <Dictionary value={v} />}</dd></div>)}
    </dl>
  );
}
/**
 * @param on what the metadata belongs to, if it can be changed.
 * @param prop the property of it that this is about, if any.
 */
function Metadata({ items, on, prop, layer: id }: { items: Meta[]; on?: Place | null; prop?: string; layer?: string | null }) {
  return <div class="lines">{items.map((m) => {
    const remove = () => void edit({ kind: 'removeMetadata', ...on!, prop, key: m.key });
    const colon = m.key.indexOf(':');
    return (
    <Line key={m.key} name={m.key.slice(colon + 1)} of={colon > 0 ? m.key.slice(0, colon) : undefined} title={m.key} from={m.layer}
      menu={(e) => showMenu(e, <>
        <button onClick={() => copy(m.key)}>Copy name</button>
        <button disabled={typeof m.value !== 'string'} onClick={() => copy(m.value as string)}>Copy value</button>
        <hr />
        <button disabled={!on || !m.own} onClick={remove}>Remove from {layerNames.value.get(editedLayer.value ?? '')}</button>
      </>)}
      remove={!!on && m.own && { what: m.key, run: remove }}>
      {m.list ? <ListView list={m.list} layer={m.layer ?? id} composed={!id} />
        : on && m.type && typeof m.value === 'string'
        ? <ValueEditor value={m.value} type={m.type} options={META_OPTIONS[m.key]} label={m.key} commit={edit}
            edit={(text) => ({ kind: 'metadata', ...on, prop, key: m.key, type: m.type, text })} />
        : <MetaTree value={m.value ?? ''} label={m.key} />}
    </Line>);
  })}</div>;
}
const copy = (text: string) => void navigator.clipboard.writeText(text);

/** Offers the metadata that is not there yet, and to make up some. */
function AddMetadata({ items, on, prop, of, name }: {
  items: Meta[]; on: Place; prop?: string; of?: 'attribute' | 'relationship';
  /** What gets it, in the words of the user. */
  name: string;
}) {
  const all = of === 'attribute' ? ATTRIBUTE_META : of ? RELATIONSHIP_META : on.prim === '/' ? STAGE_META : PRIM_META;
  const left = Object.keys(all).filter((k) => !items.some((m) => m.key === k));
  return (
    <div class="add metadata"><MenuButton label="Add…">
      {left.map((key) => <button key={key} onClick={() => void edit({ kind: 'metadata', ...on, prop, key,
        text: key === 'defaultPrim' ? hierarchy.value?.lines[0]?.row.name ?? '' : all[key] })}>{key}</button>)}
      {left.length > 0 && <hr />}
      <button onClick={() => { addingMetadata.value = { on, prop, name }; }}>Custom…</button>
    </MenuButton></div>
  );
}

function Remove({ what, run }: { what: string; run: () => void }) {
  const from = layerNames.value.get(editedLayer.value ?? '') ?? 'the layer';
  const label = `Remove ${what} from ${from}`;
  return <button class="remove" title={label} aria-label={label} onClick={run}><Icon name="remove" /></button>;
}

/** What a prim brings in from other files, and from where that is asked for. */
function References({ info, on }: { info: PrimInfo; on: Place | null }) {
  const count = info.references.reduce((n, r) => n + r.list.reduce((m, l) => m + l.items.length, 0), 0);
  if (!count && !on) return null;
  return (
    <Section title="References" count={count} closed={!count}>
      <div class="lines">{info.references.flatMap((r) => r.list.flatMap(({ op, items }) => items.map((item, index) => {
        const name = r.kind === 'payload' ? 'payload' : 'reference';
        return <Line key={`${r.kind}${r.in}${op}${index}`} from={r.in}
          name={op === 'delete' ? `not this ${name}` : name} title={`${op} ${name}\nin ${shortPath(r.in)}`}
          remove={!!on && r.own && { what: `this ${name}`,
            run: () => void edit({ kind: 'removeReference', ...on, list: r.kind, op, index }) }}>
          <div class="reference"><Item item={item} layer={r.in} />{!item.asset && !item.path && <span class="value none">nothing</span>}</div>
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
      {info.stack.length === 0 && <p class="hint">Not set in any layer. This is the schema's default.</p>}
      {(info.metadata.length > 0 || on) && <h4>Metadata</h4>}
      <Metadata items={info.metadata} on={on} prop={name} />
      {on && <AddMetadata items={info.metadata} on={on} prop={name} of={of} name={name} />}
    </div>
  );
}

/** @param on what an edit is about, if the prim can be changed. */
function PropertyRow({ prim, id, on, attr, rel }: {
  prim: string; id: string | null; on: Place | null; attr?: AttrInfo; rel?: RelInfo;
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
  const menu = (e: MouseEvent) => showMenu(e, <>
    <button onClick={toggle}>{open.value ? 'Hide details' : 'Show details'}</button>
    <hr />
    <button onClick={() => copy(name)}>Copy name</button>
    <button onClick={() => copy(`${prim}.${name}`)}>Copy path</button>
    <button disabled={!attr?.value && !targets?.length} onClick={async () => copy(!attr ? targets!.join('\n')
      : (await usd.valueText(id, prim, name, id ? NaN : time.value)) ?? attr.value ?? '')}>Copy value</button>
    <hr />
    <button disabled={!from || !!id} onClick={() => void focusLayer(from!)}>{from && !id ? `Show ${layerNames.value.get(from)}, which sets it` : 'Show the layer that sets it'}</button>
    <button disabled={!on} onClick={() => { addingMetadata.value = { on: on!, prop: name, name }; }}>Add metadata…</button>
    <hr />
    <button disabled={!own} onClick={remove}>Remove from {layerNames.value.get(editedLayer.value ?? '')}</button>
  </>);
  return (
    <div class="prop">
      <Line name={name} title={`${name}\n${attr?.type ?? 'relationship'}`} from={from} faded={!authored}
        open={open.value} toggle={toggle} menu={menu} remove={own && { what: name, run: remove }}>
        {rel || targets?.length ? <Targets name={name} targets={targets ?? []} on={on} isRelationship={!!rel} />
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
        ? <div class="details"><Metadata layer={id} on={on} prop={name}
            items={[{ key: 'type', value: attr?.type ?? 'relationship' }, ...meta]} />
            {on?.layer && <AddMetadata items={meta} on={on} prop={name} of={of} name={name} />}
            {attr?.samples ? <Keys id={id} prim={prim} attr={attr} editable={!!on?.layer} /> : null}</div>
        : <PropertyDetails prim={prim} name={name} on={on} of={of} />)}
    </div>
  );
}

/** Whether to list properties that no layer sets. Stays from one prim to the next. */
const withDefaults = signal(false);

function Properties({ info, id, on }: { info: PrimInfo; id: string | null; on: Place | null }) {
  const filter = useSignal('');
  const props = [
    ...info.attrs.map((attr) => ({ name: attr.name, authored: attr.authored, attr })),
    ...info.rels.map((rel) => ({ name: rel.name, authored: rel.authored, rel })),
  ];
  const q = filter.value.toLowerCase();
  const shown = props.filter((p) => (withDefaults.value || id || p.authored) && p.name.toLowerCase().includes(q));
  const hidden = props.filter((p) => !p.authored).length;
  if (!props.length && !on) return null;
  return (
    <Section title="Properties" count={shown.length} aside={!id && hidden > 0 &&
      <button class="aside" onClick={(e) => {
        e.preventDefault(); // does not fold the section
        withDefaults.value = !withDefaults.value;
      }}>{withDefaults.value ? 'hide' : 'show'} {hidden} {hidden === 1 ? 'default' : 'defaults'}</button>}>
      {props.length > 8 && <input class="filter" type="search" placeholder="Filter properties"
        value={filter.value} onInput={(e) => { filter.value = e.currentTarget.value; }} />}
      <div class="lines">{shown.map((p) => <PropertyRow key={p.name} prim={info.path} id={id} on={on}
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

const Placeholder = () => (
  <aside class="inspector" aria-label="Details">
    {phase.value === 'empty' ? <p class="hint">What you select shows up here, with all its properties.</p> : <Skeleton rows={12} />}
  </aside>
);
export const Inspector = () => phase.value === 'ready' ? <Details /> : <Placeholder />;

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
  if (!info) return <Placeholder />;
  // Until the answer for a new selection is there, the last one stays.
  const { id, info: p } = info;
  if (!p) return <aside class="inspector"><p class="hint">Nothing here for {info.path}.</p></aside>;
  const isRoot = p.path === '/';
  const on = p.locked ? null : placeOf(id, p.path, info.prim);
  /** Looking at one layer while the edits go to another one. */
  const apart = !!id && !on?.layer;
  const states = [p.active === false && 'inactive', p.loaded === false && 'unloaded',
    p.visible === false && 'hidden', p.instance && 'instance', p.proxy && 'instance proxy',
    p.purpose && p.purpose !== 'default' && p.purpose, p.kind].filter(Boolean) as string[];
  const add = on && !apart ? on : null;
  const name = isRoot ? (id ? layerNames.value.get(id)! : fileName.value) : p.name || p.path;
  return (
    <aside class="inspector" aria-label="Details" onContextMenu={(e) => showMenu(e, <>
      <button disabled={isRoot} onClick={() => copy(p.path)}>Copy path</button>
      <hr />
      <button disabled={!on || isRoot} onClick={() => { addingProperty.value = { on: on!, name }; }}>Add property…</button>
      <button disabled={!on || isRoot} onClick={() => { referring.value = { on: on!, name }; }}>Add reference…</button>
      <button disabled={!add} onClick={() => { addingMetadata.value = { on: add!, name }; }}>Add metadata…</button>
      {!id && !isRoot && <><hr />
        <button onClick={() => { withDefaults.value = !withDefaults.value; }}>{withDefaults.value ? 'Hide' : 'Show'} properties at their defaults</button></>}
    </>)}>
      <header>
        <Icon name={isRoot ? 'stack' : primIcon(p.type)} />
        <div>
          <p class="kind">{isRoot ? (id ? 'Selected layer' : 'Composed scene') : 'Selected prim'}
            {id && !isRoot && <>, in <LayerChip id={id} /></>}</p>
          <h1>{name}</h1>
          <p class="sub">{isRoot ? (id ? shortPath(id) : 'Nothing selected. This is the metadata of the stage.')
            : `${id ? p.spec.toLowerCase() + ' ' : ''}${p.type || 'untyped prim'}`}
            {states.map((s) => <span key={s} class="tag">{s}</span>)}
            {!on && <span class="tag" title={p.locked}>read-only</span>}</p>
          {!isRoot && <button class="prim-path" title="Copy path"
            onClick={() => void navigator.clipboard.writeText(p.path)}>{p.path}</button>}
        </div>
      </header>

      {id && isRoot && <Sublayers id={id} />}

      {!!p.variants?.length && <Section title="Variants">
        <div class="lines">{p.variants.map((v) => (
          <Line key={v.set} name={v.set}>
            <select class="field choice" aria-label={`Variant ${v.set}`} value={v.selection} disabled={!on} onChange={(e) =>
              void edit({ kind: 'variant', ...on!, set: v.set, name: e.currentTarget.value })}>
              <option value="">{id ? 'not set here' : 'none'}</option>
              {v.options.map((o) => <option key={o}>{o}</option>)}
            </select>
          </Line>
        ))}</div>
      </Section>}

      {!id && on && p.material && <Material key={`material${p.path}`} info={p} on={on} />}

      {!isRoot && <Properties key={`${id}${p.path}`} info={p} id={id} on={on} />}

      {!isRoot && <References key={`refs${id}${p.path}`} info={p} on={on} />}

      {!!p.apis?.length && <Section title="Applied schemas" count={p.apis.length}>
        <p class="tags">{p.apis.map((a) => <span key={a} class="tag">{a}</span>)}</p>
      </Section>}

      {(p.metadata.length > 0 || add) && <Section title="Metadata" count={p.metadata.length}>
        <Metadata items={p.metadata} on={on} layer={id} />
        {add && <AddMetadata items={p.metadata} on={add} name={name} />}
      </Section>}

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
    </aside>
  );
}
