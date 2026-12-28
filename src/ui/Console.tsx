// The console at the bottom of the window: what USD and the page had to say.
import { useComputed, useSignal } from '@preact/signals';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { focusLayer, layer, selectRow } from '../app';
import { clearLog, consoleOpen, entries, showConsole, unseen } from '../log';
import { Icon } from './icons';

export function ConsoleButton() {
  const n = unseen.value.length;
  const bad = unseen.value.some((e) => e.level === 'error');
  return (
    <button class="console-button" aria-pressed={consoleOpen.value}
      title={n ? `${n} new ${n === 1 ? 'problem' : 'problems'}` : 'What USD and this page have to say'}
      onClick={() => showConsole(!consoleOpen.value)}>
      Console{n > 0 && <span class={`count ${bad ? 'bad' : ''}`}>{n > 99 ? '99+' : n}</span>}
    </button>
  );
}

/** Selects a prim in the composed scene. */
async function goTo(prim: string) {
  if (layer.value) await focusLayer(null);
  void selectRow(prim);
}

export function Console() {
  const problems = useSignal(false);
  const filter = useSignal('');
  const height = useSignal(200);
  const list = useRef<HTMLOListElement>(null);
  /** Stays at the end as long as the user does not scroll away from it. */
  const atEnd = useRef(true);
  const shown = useComputed(() => {
    const q = filter.value.toLowerCase();
    return entries.value.filter((e) => (!problems.value || e.level !== 'info') &&
      `${e.from ?? ''} ${e.text} ${e.prim ?? ''}`.toLowerCase().includes(q));
  });
  useLayoutEffect(() => {
    if (list.current && atEnd.current) list.current.scrollTop = list.current.scrollHeight;
  });
  if (!consoleOpen.value) return null;

  const copy = () => void navigator.clipboard.writeText(shown.value.map((e) =>
    [e.time.toLocaleTimeString(), e.level, e.from, e.text, e.prim].filter(Boolean).join('  ')).join('\n'));
  const resize = (e: PointerEvent) => {
    const el = e.currentTarget as HTMLElement;
    const from = e.clientY + height.value;
    el.setPointerCapture(e.pointerId);
    el.onpointermove = (m) => { height.value = Math.min(Math.max(from - m.clientY, 80), innerHeight * 0.8); };
    el.onlostpointercapture = () => { el.onpointermove = null; };
  };
  return (
    <section class="console" aria-label="Console" style={{ height: `${height.value}px` }}>
      <div class="splitter across" onPointerDown={resize} />
      <header>
        <h2>Console</h2>
        <input type="search" placeholder="Filter" aria-label="Filter the console" value={filter.value}
          onInput={(e) => { filter.value = e.currentTarget.value; }} />
        <label><input type="checkbox" checked={problems.value}
          onChange={(e) => { problems.value = e.currentTarget.checked; }} />Problems only</label>
        <span class="space" />
        <button onClick={copy}>Copy</button>
        <button onClick={clearLog}>Clear</button>
        <button class="icon-button" aria-label="Close the console" onClick={() => showConsole(false)}><Icon name="close" /></button>
      </header>
      <ol ref={list} onScroll={({ currentTarget: el }) => {
        atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
      }}>
        {shown.value.map((e) => <li key={e.id} class={e.level}>
          <time>{e.time.toLocaleTimeString()}</time>
          <span class="from">{e.from ?? 'Page'}</span>
          <span class="message">{e.text}{e.prim &&
            <button class="path-link" title="Select this prim" onClick={() => void goTo(e.prim!)}>{e.prim}</button>}</span>
        </li>)}
        {!shown.value.length && <li class="none">{entries.value.length ? 'Nothing matches.' : 'Nothing so far.'}</li>}
      </ol>
    </section>
  );
}
