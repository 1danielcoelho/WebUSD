// The bar at the bottom of the window, and the panels that it opens: the
// console, and the history of all changes.
import { useSignal } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { fileName, layerColors, layerNames, layers, phase } from '../app';
import { jump } from '../edits';
import { drawer, entries, toggleDrawer, unseen } from '../log';
import { Console } from './Console';

function Toggle({ which, title, children }: { which: 'console' | 'history'; title: string; children: ComponentChildren }) {
  return <button aria-expanded={drawer.value === which} title={title} onClick={() => toggleDrawer(which)}>{children}</button>;
}

function History() {
  const steps = layers.value?.steps ?? [];
  const now = steps.findLast((s) => !s.undone)?.id ?? 0;
  const list = useRef<HTMLOListElement>(null);
  useLayoutEffect(() => { list.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' }); }, [now, steps.length]);
  const row = (id: number, label: string, rest: ComponentChildren, undone?: boolean) => (
    <li key={id}><button class={undone ? 'undone' : ''} aria-current={id === now ? 'step' : undefined}
      title={id === now ? 'This is what you see now' : undone ? 'Redo up to here' : 'Undo everything after this'}
      onClick={() => { if (id !== now) jump(id); }}>
      <span class="cut">{label}</span>{rest}</button></li>
  );
  if (phase.value !== 'ready') return <p class="hint">What you change shows up here.</p>;
  return (
    <ol class="history" ref={list}>
      {row(0, `Opened ${fileName.value}`, null)}
      {steps.map((s) => row(s.id, s.label, <>
        {s.layers.map((l) => <span key={l} class="layer-chip" style={{ '--layer': layerColors.value.get(l) }}>
          <span class="chip" />{layerNames.value.get(l) ?? l.split('/').at(-1)}</span>)}
        {s.saved.length > 0 && <span class="tag" title={`The file has everything up to here:\n${s.saved.join('\n')}`}>saved</span>}
      </>, s.undone))}
    </ol>
  );
}

export function Drawer() {
  const height = useSignal(200);
  const n = unseen.value.length;
  const bad = unseen.value.some((e) => e.level === 'error');
  const last = entries.value.at(-1);
  const steps = layers.value?.steps.filter((s) => !s.undone).length ?? 0;
  const resize = (e: PointerEvent) => {
    const el = e.currentTarget as HTMLElement;
    const from = e.clientY + height.value;
    el.setPointerCapture(e.pointerId);
    el.onpointermove = (m) => { height.value = Math.min(Math.max(from - m.clientY, 90), innerHeight * 0.8); };
    el.onlostpointercapture = () => { el.onpointermove = null; };
  };
  return (
    <footer class="bottom">
      {drawer.value && <section class="drawer" aria-label={drawer.value === 'console' ? 'Console' : 'History'}
        style={{ height: `${height.value}px` }}>
        <div class="splitter across" onPointerDown={resize} />
        {drawer.value === 'console' ? <Console /> : <History />}
      </section>}
      <nav>
        <Toggle which="history" title="Everything you changed, to go back and forth">
          History{steps > 0 && <small>{steps}</small>}</Toggle>
        <Toggle which="console" title={n ? `${n} new ${n === 1 ? 'problem' : 'problems'}` : 'Messages, and Python to work on the scene with ( ` )'}>
          Console{n > 0 && <span class={`count ${bad ? 'bad' : ''}`}>{n > 99 ? '99+' : n}</span>}</Toggle>
        {last && drawer.value !== 'console' && <button class={`last cut ${last.level}`} title={last.text}
          onClick={() => toggleDrawer('console')}>{last.text}</button>}
      </nav>
    </footer>
  );
}
