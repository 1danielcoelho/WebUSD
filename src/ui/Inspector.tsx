// Everything about the selected prim: in the composed scene with the layer
// each value comes from, or in a single layer just what that layer says.
import { useSignal } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { useEffect } from 'preact/hooks';
import {
  fileName, focusLayer, hierarchy, layer, layerColors, layerNames, layers, playing, revision, selected, selectedSpec,
  selectRow, shortPath, time,
} from '../app';
import { usd } from '../core/client';
import type { AttrInfo, LayerNode, Meta, MetaValue, PrimInfo, PropertyInfo, RelInfo } from '../core/types';
import { edit, editedLayer } from '../edits';
import { Icon, primIcon } from './icons';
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

function LayerChip({ id, path }: { id: string; path?: string }) {
  return (
    <button class="layer-chip" style={{ '--layer': layerColors.value.get(id) }}
      title={`Show ${shortPath(id)} on its own`} onClick={() => void focusLayer(id, path)}>
      <span class="chip" />{layerNames.value.get(id) ?? id.split('/').at(-1)}
    </button>
  );
}

function Section({ title, count, children, closed }: {
  title: string; count?: number; children: ComponentChildren; closed?: boolean;
}) {
  return (
    <details class="section" open={!closed}>
      <summary><Icon name="chevron" class="turn" />{title}{count !== undefined && <small>{count}</small>}</summary>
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

/** Values that a piece of metadata starts with when it is added. */
const STAGE_META: Record<string, string> = { documentation: '', comment: '', defaultPrim: '', upAxis: 'Y',
  metersPerUnit: '1', startTimeCode: '1', endTimeCode: '100', timeCodesPerSecond: '24', framesPerSecond: '24' };
const PRIM_META: Record<string, string> = { active: 'false', kind: 'component', documentation: '', comment: '',
  displayName: '', hidden: 'true', instanceable: 'true' };
const META_OPTIONS: Record<string, string[]> = { upAxis: ['Y', 'Z'],
  kind: ['assembly', 'group', 'component', 'subcomponent'] };

function MetaTree({ value }: { value: MetaValue }) {
  if (typeof value === 'string') return <Shown value={value} />;
  return (
    <dl class="dict">
      {Object.entries(value).map(([k, v]) => <div key={k}><dt>{k}</dt><dd><MetaTree value={v} /></dd></div>)}
    </dl>
  );
}
/** @param on what the metadata belongs to, if it can be changed. */
function Metadata({ items, on }: { items: Meta[]; on?: { layer: string | null; prim: string } }) {
  return (
    <dl class="fields">
      {items.map((m) => <div key={m.key}><dt>{m.key}</dt><dd>
        {on && m.type && typeof m.value === 'string'
          ? <ValueEditor value={m.value} type={m.type} options={META_OPTIONS[m.key]} label={m.key} commit={edit}
              edit={(text) => ({ kind: 'metadata', ...on, key: m.key, text })} />
          : <MetaTree value={m.value} />}</dd>
        {on && m.own && <Remove what={m.key} run={() => edit({ kind: 'removeMetadata', ...on, key: m.key })} />}
      </div>)}
    </dl>
  );
}
function AddMetadata({ items, on }: { items: Meta[]; on: { layer: string | null; prim: string } }) {
  const all = on.prim === '/' ? STAGE_META : PRIM_META;
  const left = Object.keys(all).filter((k) => !items.some((m) => m.key === k));
  if (!left.length) return null;
  return (
    <select class="add" aria-label="Add metadata" value="" onChange={(e) => {
      const key = e.currentTarget.value;
      const text = key === 'defaultPrim' ? hierarchy.value?.lines[0]?.row.name ?? '' : all[key];
      e.currentTarget.value = '';
      void edit({ kind: 'metadata', ...on, key, text });
    }}>
      <option value="">Add…</option>
      {left.map((k) => <option key={k}>{k}</option>)}
    </select>
  );
}

function Remove({ what, run }: { what: string; run: () => void }) {
  const from = layerNames.value.get(editedLayer.value ?? '') ?? 'the layer';
  const label = `Remove ${what} from ${from}`;
  return <button class="remove" title={label} aria-label={label} onClick={run}><Icon name="remove" /></button>;
}

/** The keys that one layer has for an attribute. */
function Keys({ id, prim, attr }: { id: string; prim: string; attr: AttrInfo }) {
  const keys = useQuery(() => usd.timeSamples(id, prim, attr.name), [id, prim, attr.name, revision.value]);
  if (!keys?.length) return null;
  return <>
    <h4>{attr.samples!.toLocaleString()} keys{keys.length < attr.samples! ? `, the first ${keys.length} of them` : ''}</h4>
    <dl class="fields keys">
      {keys.map((k) => <div key={k.time}><dt>{k.time}</dt><dd>
        <ValueEditor {...k} type={attr.type} label={`${attr.name} at ${k.time}`} commit={edit}
          load={() => usd.valueText(id, prim, attr.name, k.time)}
          edit={isEditable(id) ? (text) => ({ kind: 'value', layer: id, prim, name: attr.name, text, time: k.time }) : null} />
      </dd>
        {isEditable(id) && <Remove what={`the key at ${k.time}`}
          run={() => edit({ kind: 'removeValue', layer: id, prim, name: attr.name, time: k.time })} />}
      </div>)}
    </dl>
  </>;
}

/** Whether a layer can be changed at all. */
function isEditable(id: string): boolean {
  const find = (l: Omit<LayerNode, 'children'> & { children?: LayerNode[] }): boolean =>
    (l.id === id && !!l.locked) || !!l.children?.some(find);
  return !layers.value?.stack.some(find) && !layers.value?.others.some(find);
}

/** The unfolded part of a property: who says what about it. */
function PropertyDetails({ prim, name }: { prim: string; name: string }) {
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
              <span class="value">
                {o.connection ?? o.value ?? (o.samples ? '' : 'no value')}
                {o.samples ? <small> {o.samples} time samples</small> : null}
              </span>
            </li>
          ))}
        </ol>
      </>}
      {info.stack.length === 0 && <p class="hint">Not set in any layer. This is the schema's default.</p>}
      {info.metadata.length > 0 && <><h4>Metadata</h4><Metadata items={info.metadata} /></>}
    </div>
  );
}

/** @param editable whether the prim can be changed where it is shown. */
function PropertyRow({ prim, id, editable, attr, rel }: {
  prim: string; id: string | null; editable: boolean; attr?: AttrInfo; rel?: RelInfo;
}) {
  const open = useSignal(false);
  const { name, authored } = (attr ?? rel)!;
  const from = attr?.layer;
  const targets = attr?.connections ?? rel?.targets;
  // On its own, a layer may have nothing but keys. Those are listed below.
  const onlyKeys = id && attr?.samples && !attr.value;
  return (
    <div class={`prop ${authored ? '' : 'fallback'}`}>
      <div class="prop-line">
        <button class="prop-name" aria-expanded={open.value}
          title={`${name}\n${attr?.type ?? 'relationship'}`}
          onClick={() => { open.value = !open.value; }}>
          <span class="chip" title={from && `Set in ${shortPath(from)}`}
            style={{ '--layer': from ? layerColors.value.get(from) : 'transparent' }} />
          {name}
        </button>
        <div class="prop-value">
          {targets?.length ? <PathLinks paths={targets} />
            : onlyKeys ? null
            : attr ? <ValueEditor value={attr.value ?? ''} type={attr.type} size={attr.size} options={attr.options}
                label={name} commit={edit} load={() => usd.valueText(id, prim, name, id ? NaN : time.value)}
                edit={editable ? (text) => ({ kind: 'value', layer: id, prim, name, text, time: id ? NaN : time.value }) : null} />
            : <span class="value none">no targets</span>}
          {attr?.samples ? <button class="tag" onClick={() => { open.value = !open.value; }}
            title={attr.keyed ? 'Number of keys. A new value becomes a key at the current time.' : 'Number of keys'}>
            {attr.samples} keys</button> : null}
        </div>
        {editable && attr?.own && <Remove what={name} run={() => edit({ kind: 'removeValue', layer: id, prim, name })} />}
      </div>
      {open.value && (id
        ? <div class="details"><Metadata items={[{ key: 'type', value: attr?.type ?? 'relationship' },
            ...(attr?.metadata ?? []).filter((m) => m.key !== 'timeSamples')]} />
            {attr?.samples ? <Keys id={id} prim={prim} attr={attr} /> : null}</div>
        : <PropertyDetails prim={prim} name={name} />)}
    </div>
  );
}

function Properties({ info, id, editable }: { info: PrimInfo; id: string | null; editable: boolean }) {
  const filter = useSignal('');
  const all = useSignal(false);
  const props = [
    ...info.attrs.map((attr) => ({ name: attr.name, authored: attr.authored, attr })),
    ...info.rels.map((rel) => ({ name: rel.name, authored: rel.authored, rel })),
  ];
  const q = filter.value.toLowerCase();
  const shown = props.filter((p) => (all.value || id || p.authored) && p.name.toLowerCase().includes(q));
  const hidden = props.filter((p) => !p.authored).length;
  if (!props.length) return null;
  return (
    <Section title="Properties" count={shown.length}>
      {props.length > 8 && <input class="filter" type="search" placeholder="Filter properties"
        value={filter.value} onInput={(e) => { filter.value = e.currentTarget.value; }} />}
      {shown.map((p) => <PropertyRow key={p.name} prim={info.path} id={id} editable={editable}
        attr={'attr' in p ? p.attr : undefined} rel={'rel' in p ? p.rel : undefined} />)}
      {!id && hidden > 0 && <button class="link" onClick={() => { all.value = !all.value; }}>
        {all.value ? 'Hide' : 'Show'} {hidden} at their defaults</button>}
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

export function Inspector() {
  const shown = layer.value;
  const path = (shown ? selectedSpec.value : selected.value) ?? '/';
  // While playing, reading every value again would slow the picture down.
  const at = playing.value ? 0 : time.value;
  const info = useQuery(
    async () => ({ id: shown, path,
      info: shown ? await usd.specInfo(shown, path) : await usd.primInfo(path, time.peek()) }),
    [shown, path, at, revision.value]);
  if (!info) return <aside class="inspector" />;
  // Until the answer for a new selection is there, the last one stays.
  const { id, info: p } = info;
  if (!p) return <aside class="inspector"><p class="hint">Nothing here for {info.path}.</p></aside>;
  const isRoot = p.path === '/';
  const [session, root] = layers.value?.stack ?? [];
  const goesTo = editedLayer.value;
  // The stage only has the metadata of its root layer, with the session's on top.
  const editable = id ? isEditable(id)
    : isRoot ? goesTo === root?.id || goesTo === session?.id : !p.proxy;
  const on = editable ? { layer: id, prim: p.path } : undefined;
  const states = [p.active === false && 'inactive', p.loaded === false && 'unloaded',
    p.visible === false && 'hidden', p.instance && 'instance', p.proxy && 'instance proxy',
    p.purpose && p.purpose !== 'default' && p.purpose, p.kind].filter(Boolean) as string[];
  return (
    <aside class="inspector" aria-label="Details">
      <header>
        <Icon name={isRoot ? 'stack' : primIcon(p.type)} />
        <div>
          <p class="kind">{isRoot ? (id ? 'Selected layer' : 'Composed scene') : 'Selected prim'}
            {id && !isRoot && <>, only in <LayerChip id={id} /></>}</p>
          <h1>{isRoot ? (id ? layerNames.value.get(id) : fileName.value) : p.name || p.path}</h1>
          <p class="sub">{isRoot ? (id ? shortPath(id) : 'Nothing selected. This is the metadata of the stage.')
            : `${id ? p.spec.toLowerCase() + ' ' : ''}${p.type || 'untyped prim'}`}
            {states.map((s) => <span key={s} class="tag">{s}</span>)}</p>
          {!isRoot && <button class="prim-path" title="Copy path"
            onClick={() => void navigator.clipboard.writeText(p.path)}>{p.path}</button>}
          <p class="goes-to" style={{ '--layer': layerColors.value.get(goesTo ?? '') }}>
            {!editable ? <>{id ? 'Read-only: inside of a .usdz' : isRoot ? <>Only {root?.name} can have metadata of the stage</>
                : 'Read-only: part of an instance. Edit it in a layer it comes from'}</>
              : id ? null : <><Icon name="pencil" />Edits go to <span class="chip" />{layerNames.value.get(goesTo!)}</>}</p>
        </div>
      </header>

      {id && isRoot && <Sublayers id={id} />}

      {!!p.variants?.length && <Section title="Variants">
        {p.variants.map((v) => (
          <label key={v.set} class="variant">
            <span>{v.set}</span>
            <select value={v.selection} disabled={!editable} onChange={(e) =>
              void edit({ kind: 'variant', prim: p.path, set: v.set, name: e.currentTarget.value })}>
              <option value="">none</option>
              {v.options.map((o) => <option key={o}>{o}</option>)}
            </select>
          </label>
        ))}
      </Section>}

      <Properties key={`${id}${p.path}`} info={p} id={id} editable={editable} />

      {!!p.apis?.length && <Section title="Applied schemas" count={p.apis.length}>
        <p class="tags">{p.apis.map((a) => <span key={a} class="tag">{a}</span>)}</p>
      </Section>}

      {(p.metadata.length > 0 || on) && <Section title="Metadata" count={p.metadata.length}>
        <Metadata items={p.metadata} on={on} />
        {on && <AddMetadata items={p.metadata} on={on} />}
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
