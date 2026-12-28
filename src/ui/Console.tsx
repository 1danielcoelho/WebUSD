// The console: what USD and the page had to say, and a line to type commands into.
import { useComputed, useSignal } from '@preact/signals';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { focusLayer, layer, phase, selectRow } from '../app';
import { runScript } from '../edits';
import { clearLog, entries } from '../log';

/** Selects a prim in the composed scene. */
async function goTo(prim: string) {
  if (layer.value) await focusLayer(null);
  void selectRow(prim);
}

const LAST = 'commands';
/** What was typed before, oldest first. */
const typed: string[] = JSON.parse(localStorage.getItem(LAST) ?? '[]');

/** The line to type into. Shift+Enter makes more of them, up and down go through the last ones. */
function Prompt() {
  const text = useSignal('');
  const at = useSignal(typed.length);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => box.current?.focus(), []);
  useLayoutEffect(() => {
    const el = box.current!;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  });
  const run = () => {
    const code = text.value.trim();
    if (!code) return;
    if (typed.at(-1) !== code) typed.push(code);
    typed.splice(0, typed.length - 50);
    localStorage.setItem(LAST, JSON.stringify(typed));
    at.value = typed.length;
    text.value = '';
    void runScript(code);
  };
  const recall = (e: KeyboardEvent, by: number) => {
    const el = box.current!;
    // In between, the arrows move through the lines of this one.
    if (by < 0 ? el.value.slice(0, el.selectionStart).includes('\n') : el.value.slice(el.selectionEnd).includes('\n')) return;
    const next = Math.min(Math.max(at.value + by, 0), typed.length);
    e.preventDefault();
    if (next === at.value) return;
    at.value = next;
    text.value = typed[next] ?? '';
  };
  return (
    <label class="prompt"><span aria-hidden="true">›</span>
      <textarea ref={box} rows={1} spellcheck={false} autocomplete="off" aria-label="Command" value={text.value}
        disabled={phase.value !== 'ready'}
        placeholder={phase.value === 'ready' ? 'move(selected, [0, 1, 0])   help() lists all commands' : 'Open a scene to run commands'}
        onInput={(e) => { text.value = e.currentTarget.value; }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); run(); }
          else if (e.key === 'ArrowUp') recall(e, -1);
          else if (e.key === 'ArrowDown') recall(e, 1);
          else if (e.key === 'Escape') e.currentTarget.blur();
        }} /></label>
  );
}

export function Console() {
  const problems = useSignal(false);
  const filter = useSignal('');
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

  const copy = () => void navigator.clipboard.writeText(shown.value.map((e) =>
    [e.time.toLocaleTimeString(), e.level, e.from, e.text, e.prim].filter(Boolean).join('  ')).join('\n'));
  return (
    <div class="console">
      <header>
        <input type="search" placeholder="Filter" aria-label="Filter the console" value={filter.value}
          onInput={(e) => { filter.value = e.currentTarget.value; }} />
        <label><input type="checkbox" checked={problems.value}
          onChange={(e) => { problems.value = e.currentTarget.checked; }} />Problems only</label>
        <span class="space" />
        <button onClick={copy}>Copy</button>
        <button onClick={clearLog}>Clear</button>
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
      <Prompt />
    </div>
  );
}
