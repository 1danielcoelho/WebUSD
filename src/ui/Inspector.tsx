// Everything about the selected prim: in the composed scene with the layer
// each value comes from, or in a single layer just what that layer says.
import { useSignal } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { useEffect } from 'preact/hooks';
import {
  fileName, focusLayer, layer, layerColors, layerNames, layers, playing, revision, selected, selectedSpec,
  selectRow, setVariant, shortPath, time,
} from '../app';
import { usd } from '../core/client';
import type { AttrInfo, LayerNode, Meta, MetaValue, PrimInfo, PropertyInfo, RelInfo } from '../core/types';
import { Icon, primIcon } from './icons';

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

function Value({ value, type, size }: { value: string; type?: string; size?: number }) {
  // Colours are written as (r, g, b), alone or as the only item of an array.
  const color = type?.startsWith('color3') && (size ?? 1) === 1
    ? value.match(/-?[\d.]+(e-?\d+)?/g)?.slice(0, 3).map(Number) : undefined;
  const css = color?.map((c) => {
    const x = Math.min(Math.max(c, 0), 1);
    return Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055));
  });
  return (
    <span class="value">
      {css?.length === 3 && <i class="swatch" style={{ background: `rgb(${css.join()})` }} />}
      {value}
      {size !== undefined && size > 1 && <small> {size.toLocaleString()} items</small>}
    </span>
  );
}

function MetaTree({ value }: { value: MetaValue }) {
  if (typeof value === 'string') return <Value value={value} />;
  return (
    <dl class="dict">
      {Object.entries(value).map(([k, v]) => <div key={k}><dt>{k}</dt><dd><MetaTree value={v} /></dd></div>)}
    </dl>
  );
}
const Metadata = ({ items }: { items: Meta[] }) => (
  <dl class="fields">
    {items.map((m) => <div key={m.key}><dt>{m.key}</dt><dd><MetaTree value={m.value} /></dd></div>)}
  </dl>
);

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

function PropertyRow({ prim, attr, rel }: { prim: string | null; attr?: AttrInfo; rel?: RelInfo }) {
  const open = useSignal(false);
  const { name, authored } = (attr ?? rel)!;
  const from = attr?.layer;
  const targets = attr?.connections ?? rel?.targets;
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
            : attr ? <Value value={attr.value ?? ''} type={attr.type} size={attr.size} />
            : <span class="value none">no targets</span>}
          {attr?.samples ? <small class="tag" title="Number of time samples">{attr.samples} keys</small> : null}
        </div>
      </div>
      {open.value && (prim
        ? <PropertyDetails prim={prim} name={name} />
        : <div class="details"><Metadata items={[{ key: 'type', value: attr?.type ?? 'relationship' },
          ...(attr?.metadata ?? [])]} /></div>)}
    </div>
  );
}

function Properties({ info, composed }: { info: PrimInfo; composed: boolean }) {
  const filter = useSignal('');
  const all = useSignal(false);
  const props = [
    ...info.attrs.map((attr) => ({ name: attr.name, authored: attr.authored, attr })),
    ...info.rels.map((rel) => ({ name: rel.name, authored: rel.authored, rel })),
  ];
  const q = filter.value.toLowerCase();
  const shown = props.filter((p) => (all.value || !composed || p.authored) && p.name.toLowerCase().includes(q));
  const hidden = props.filter((p) => !p.authored).length;
  if (!props.length) return null;
  return (
    <Section title="Properties" count={shown.length}>
      {props.length > 8 && <input class="filter" type="search" placeholder="Filter properties"
        value={filter.value} onInput={(e) => { filter.value = e.currentTarget.value; }} />}
      {shown.map((p) => <PropertyRow key={p.name} prim={composed ? info.path : null}
        attr={'attr' in p ? p.attr : undefined} rel={'rel' in p ? p.rel : undefined} />)}
      {composed && hidden > 0 && <button class="link" onClick={() => { all.value = !all.value; }}>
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
        </div>
      </header>

      {id && isRoot && <Sublayers id={id} />}

      {!!p.variants?.length && <Section title="Variants">
        {p.variants.map((v) => (
          <label key={v.set} class="variant">
            <span>{v.set}</span>
            <select value={v.selection} onChange={(e) => void setVariant(p.path, v.set, e.currentTarget.value)}>
              <option value="">none</option>
              {v.options.map((o) => <option key={o}>{o}</option>)}
            </select>
          </label>
        ))}
        <p class="hint">Changes go to the session layer. Your files stay as they are.</p>
      </Section>}

      <Properties key={`${id}${p.path}`} info={p} composed={!id} />

      {!!p.apis?.length && <Section title="Applied schemas" count={p.apis.length}>
        <p class="tags">{p.apis.map((a) => <span key={a} class="tag">{a}</span>)}</p>
      </Section>}

      {p.metadata.length > 0 && <Section title="Metadata" count={p.metadata.length}>
        <Metadata items={p.metadata} />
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
