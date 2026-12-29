// The window that tells what a scene is made of, and what makes it heavy.
import { signal, useSignal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import { fileName, layer, focusLayer, selectRow, timings, viewport } from '../app';
import { usd } from '../core/client';
import type { Histogram, Statistics } from '../core/types';
import { Dialog } from './Popups';

export const counting = signal(false);

const count = (n: number) => n.toLocaleString('en');
const short = (n: number) => n >= 1e6 ? `${n / 1e6} M` : n >= 1e3 ? `${n / 1e3} k` : String(n);
const seconds = (ms: number) => ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;

/** The names of the ranges. @param whole whether the next range starts one above the last. */
const ranges = ({ limits }: Histogram, whole: boolean) => [...limits, Infinity].map((to, i) => {
  if (!i) return to ? `up to ${short(to)}` : '0';
  const from = limits[i - 1];
  return to === Infinity ? `more than ${short(from)}` : `${short(whole ? from + 1 : from)} – ${short(to)}`;
});

type Group = [title: string, rows: [name: string, value: string, share?: number][]];

function groupsOf(s: Statistics): Group[] {
  const { open, payloads } = timings.value;
  const histogram = (title: string, h: Histogram, whole = false): Group => {
    const names = ranges(h, whole), most = Math.max(...h.counts, 1);
    return [title, h.counts.map((n, i) => [names[i], count(n), n / most])];
  };
  return [
    ['Opening', [['Reading and composing', seconds(open)], ...(payloads ? [['Loading payloads', seconds(payloads)] as [string, string]] : []),
      ['Counting this', seconds(s.ms)]]],
    ['Prims', [['All, also inside of instances', count(s.prims)], ['Instances', count(s.instances)], ['Inside of instances', count(s.proxies)],
      ['Prototypes', count(s.prototypes)], ['Marked as instanceable', count(s.instanceable)], ['Inactive', count(s.inactive)], ['With payloads that are not loaded', count(s.unloaded)]]],
    ['Contents', [['Meshes', count(s.meshes)], ['Skinned meshes', count(s.skinnedMeshes)], ['Faces of all meshes', count(s.faces)], ['Lights', count(s.lights)],
      ['Materials', count(s.materials)], ['Render contexts of materials', s.contexts.map((c) => c || 'universal').join(', ') || 'none'],
      ['Point instancers', count(s.pointInstancers)], ['Copies by point instancers', count(s.points)], ['Point instancers inside of others', s.nested ? 'yes' : 'no']]],
    ['Most common types', s.types.slice(0, 12).map(({ type, count: n }) => [type || 'without a type', count(n), n / s.types[0].count])],
    histogram('Meshes by faces', s.meshSizes),
    histogram('Skinned meshes by faces', s.skinnedSizes),
    histogram('Copies by point instancers, by faces', s.instancedSizes),
    histogram('Prims by depth in the hierarchy', s.depths, true),
  ];
}

const asText = (groups: Group[], s: Statistics) => [fileName.value, ...[...groups,
  ['Largest meshes', s.largest.map((m) => [m.path, count(m.count)])] as Group,
  ['Largest point instancers', s.most.map((m) => [m.path, count(m.count)])] as Group]
  .map(([title, rows]) => {
    const width = Math.max(...rows.map(([name]) => name.length), 0) + 2;
    return `${title}\n${rows.map(([name, value]) => `  ${name.padEnd(width)}${value}`).join('\n')}`;
  })].join('\n\n');

export const StatisticsDialog = () => counting.value ? <Numbers /> : null;

function Numbers() {
  const now = useSignal<Statistics | null>(null);
  const error = useSignal('');
  useEffect(() => {
    void usd.statistics().then((s) => { now.value = s; }, (e: Error) => { error.value = e.message; });
  }, []);
  const close = () => { counting.value = false; };
  const s = now.value, groups = s && groupsOf(s);
  const show = async (path: string) => {
    close();
    if (layer.value) await focusLayer(null);
    await selectRow(path);
    viewport.frame(path);
  };
  const Top = ({ title, list, unit }: { title: string; list: { path: string; count: number }[]; unit: string }) => !list.length ? null : (
    <section class="across"><h3>{title}</h3><div class="top-list">{list.map((m) => <button key={m.path} title={`Go to ${m.path}`} onClick={() => void show(m.path)}>
      <span class="one-line">{m.path}</span><span>{count(m.count)} {unit}</span></button>)}</div></section>);
  return (
    <Dialog title="Stage statistics" close={close} wide>
      <div class="statistics">
        {error.value && <p class="error" role="alert">{error.value}</p>}
        {!s && !error.value && <p class="hint" role="status">Counting…</p>}
        {groups?.map(([title, rows]) => <section key={title}><h3>{title}</h3><dl>
          {rows.map(([name, value, share]) => <div key={name} class={value === '0' ? 'none' : ''}>
            <dt>{name}</dt><dd>{share !== undefined && <span class="share"><i style={{ width: `${share * 100}%` }} /></span>}<span>{value}</span></dd></div>)}
        </dl></section>)}
        {s && <><Top title="Largest meshes" list={s.largest} unit="faces" /><Top title="Largest point instancers" list={s.most} unit="copies" /></>}
      </div>
      <div class="buttons">
        <button disabled={!s} onClick={() => void navigator.clipboard.writeText(asText(groups!, s!))}>Copy as text</button>
        <button class="primary" onClick={close}>Close</button>
      </div>
    </Dialog>
  );
}
