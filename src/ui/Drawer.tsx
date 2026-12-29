// The bar at the bottom of the window, and the panels that it opens: the
// console, and the history of all changes.
import { useSignal } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { arriving, dressing, fileName, layerColors, layerNames, layers, loading, opening, phase, progress, stop } from '../app';
import { jump } from '../edits';
import { drawer, entries, toggleDrawer, unseen } from '../log';
import { Console } from './Console';
import { Scroll } from './Scroll';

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
  if (phase.value !== 'ready') return null;
  return (
    <Scroll class="history"><ol ref={list}>
      {row(0, `Opened ${fileName.value}`, null)}
      {steps.map((s) => row(s.id, s.label, <>
        {s.layers.map((l) => <span key={l} class="layer-chip" style={{ '--layer': layerColors.value.get(l) }}>
          <span class="chip" />{layerNames.value.get(l) ?? l.split('/').at(-1)}</span>)}
        {s.saved.length > 0 && <span class="tag" title={`The file has everything up to here:\n${s.saved.join('\n')}`}>saved</span>}
      </>, s.undone))}
    </ol></Scroll>
  );
}

/** What is going on right now, and how much of it is done, from 0 to 1. */
function activity(): { text: string; done?: number; stop?: boolean } | null {
  const rest = loading.value, geometry = arriving.value;
  const of = (what: string, done: number, total: number) => (
    { text: `Loading ${what}, ${done.toLocaleString()} of ${total.toLocaleString()}`, done: done / total });
  if (opening.value) return null; // has a place of its own
  if (progress.value) return { text: progress.value };
  if (rest) return { ...of('payloads', rest.done, rest.done + rest.left), stop: true };
  if (geometry) return of('geometry', geometry.done, geometry.total);
  return dressing.value ? { text: 'Preparing materials' } : null;
}

/** The console's button and, next to it in the same frame, what it has to say. */
function ConsoleBar() {
  const n = unseen.value.length;
  const bad = unseen.value.some((e) => e.level === 'error');
  const last = entries.value.at(-1);
  const isOpen = drawer.value === 'console', now = activity();
  // All of it is one button, except for the one to stop.
  return (
    <div class={`console-bar ${isOpen ? 'open' : ''}`} onClick={() => toggleDrawer('console')}>
      <button aria-expanded={isOpen} title={n ? `${n} new ${n === 1 ? 'problem' : 'problems'}` : 'Messages, and Python to work on the scene with ( ` )'}>
        Console<span class="counts">{n > 0 && <span class={`count ${bad ? 'bad' : ''}`}>{n > 99 ? '99+' : n}</span>}</span></button>
      <div class="line-out">
        {now ? <div class="progress" role="status">
          <i class={now.done === undefined ? 'bar' : ''} style={now.done === undefined ? undefined : { width: `${now.done * 100}%` }} />
          <span class="cut">{now.text}</span>
          {now.stop && <button class="stop" title="Leave out what is not loaded yet"
            onClick={(e) => { e.stopPropagation(); void stop(); }}>Stop</button>}
        </div>
          : !isOpen && <div class={`last cut ${last?.level ?? ''}`} title={last?.text}>{last?.text}</div>}
      </div>
    </div>
  );
}

export function Drawer() {
  const height = useSignal(200);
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
          History<small>{steps || ''}</small></Toggle>
        <ConsoleBar />
      </nav>
    </footer>
  );
}
