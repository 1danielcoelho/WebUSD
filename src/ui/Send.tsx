// The dialog that moves opinions about a prim from one layer to another.
import { batch, useSignal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import { layerNames } from '../app';
import { usd } from '../core/client';
import type { Place, Sites } from '../core/types';
import { editedLayer } from '../edits';
import { sending } from '../prims';
import { Form, Setting } from './AddData';

type Site = Sites['sites'][number];
const keyOf = (p: Place) => `${p.layer}\n${p.path}`;
const nameOf = (item: string) => item.replace(/^\./, '');

export const SendDialog = () => sending.value && <Send />;

function Send() {
  const { prim, items: wanted, from: shown } = sending.value!;
  const name = prim.split('/').at(-1)!;
  const all = useSignal<Sites | null>(null);
  const from = useSignal(''), to = useSignal('');
  const picked = useSignal<ReadonlySet<string>>(new Set(wanted));
  const below = useSignal(false), keep = useSignal(false);
  const sites = all.value?.sites ?? [];
  const source = sites.find((s) => keyOf(s) === from.value), goal = sites.find((s) => keyOf(s) === to.value);

  /** Takes the opinions from somewhere else, and keeps what was chosen if that is there as well. */
  const start = (at: Site | undefined, among: Site[]) => batch(() => {
    from.value = at ? keyOf(at) : '';
    const kept = at?.items.filter((i) => picked.value.has(i)) ?? [];
    picked.value = new Set(kept.length ? kept : at?.items);
    if (!at?.below) below.value = false;
    if (to.value && to.value !== from.value) return;
    const free = among.filter((s) => s !== at && !s.locked);
    to.value = keyOf(free.find((s) => s.layer === editedLayer.value) ?? free.find((s) => s.local && s.layer.startsWith('/')) ?? free[0] ?? { layer: '', path: '' });
  });
  useEffect(() => {
    void usd.sites(prim).then((found) => batch(() => {
      all.value = found;
      const some = found.sites.filter((s) => s.items.length || s.below);
      start(some.find((s) => shown && keyOf(s) === keyOf(shown))
        ?? some.find((s) => wanted?.some((i) => s.items.includes(i)))
        ?? some.find((s) => !wanted && s.layer === editedLayer.value) ?? some[0], found.sites);
    }));
  }, []);

  const label = (s: Site) => `${layerNames.value.get(s.layer) ?? s.layer.split('/').at(-1)}${s.path === prim ? '' : `, at ${s.path}`}`;
  const Options = ({ of, off }: { of: Site[]; off: (s: Site) => boolean }) => <>
    {([['Layers of the scene', true], ['Where it comes from', false]] as const).map(([title, local]) => {
      const some = of.filter((s) => (s.local && s.path === prim) === local);
      return some.length > 0 && <optgroup key={title} label={title}>
        {some.map((s) => <option key={keyOf(s)} value={keyOf(s)} disabled={off(s)}>{label(s)}</option>)}</optgroup>;
    })}</>;
  const toggle = (item: string, on: boolean) => {
    const next = new Set(picked.value);
    if (on) next.add(item);
    else next.delete(item);
    picked.value = next;
  };
  const list = source?.items ?? [];
  const isAll = below.value || (list.length > 0 && list.every((i) => picked.value.has(i)));
  const stays = keep.value || !!source?.locked;
  return (
    <Form title={`Send opinions about ${name} to another layer`} accept={stays ? 'Copy' : 'Move'} close={() => { sending.value = null; }}
      ready={!!source && !!goal && source !== goal && (below.value || picked.value.size > 0)} why={all.value?.why}
      make={() => ({ kind: 'send', prim, from: { layer: source!.layer, path: source!.path }, to: { layer: goal!.layer, path: goal!.path },
        items: [...picked.value], below: below.value, keep: stays })}>
      <Setting name="From"><select aria-label="From" disabled={!sites.length} value={from.value}
        onChange={(e) => start(sites.find((s) => keyOf(s) === e.currentTarget.value), sites)}>
        <Options of={sites} off={(s) => !s.items.length && !s.below} /></select></Setting>
      <Setting name="To"><select aria-label="To" disabled={!sites.length} value={to.value} onChange={(e) => { to.value = e.currentTarget.value; }}>
        <Options of={sites} off={(s) => s.locked || keyOf(s) === from.value} /></select></Setting>
      <div class="send-list">
        <label class="check"><input type="checkbox" checked={isAll} disabled={below.value || !list.length}
          onChange={(e) => { picked.value = new Set(e.currentTarget.checked ? list : []); }} /><b>All of it</b></label>
        {list.map((i) => <label key={i} class="check"><input type="checkbox" aria-label={nameOf(i)} disabled={below.value} checked={below.value || picked.value.has(i)}
          onChange={(e) => toggle(i, e.currentTarget.checked)} /><span class="one-line">{nameOf(i)}</span>
          {goal?.items.includes(i) && <small title={`${label(goal)} already says something about this`}>replaces what is there</small>}</label>)}
      </div>
      <label class="check" title={source?.below ? undefined : 'This layer says nothing about prims below it'}><input type="checkbox" checked={below.value} disabled={!source?.below}
        onChange={(e) => { below.value = e.currentTarget.checked; }} />Also everything about the prims below {name}</label>
      <label class="check" title={source?.locked ? 'Layers inside of a .usdz cannot be edited' : undefined}><input type="checkbox" checked={stays} disabled={!!source?.locked}
        onChange={(e) => { keep.value = e.currentTarget.checked; }} />Leave a copy where they are now</label>
    </Form>
  );
}
