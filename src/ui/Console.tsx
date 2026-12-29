// The console: what USD and the page had to say, and a line to type commands into.
import { useComputed, useSignal } from '@preact/signals';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { focusLayer, layer, phase, selectRow } from '../app';
import { usd } from '../core/client';
import { loadPython, runFile, runScript } from '../edits';
import { pickFiles } from '../files/intake';
import { clearLog, entries, log } from '../log';
import { nextIndent } from './indent';
import { Scroll } from './Scroll';

/** Selects a prim in the composed scene. */
async function goTo(prim: string) {
  if (layer.value) await focusLayer(null);
  void selectRow(prim);
}

const LAST = 'commands';
/** What was typed before, oldest first. */
const typed: string[] = JSON.parse(localStorage.getItem(LAST) ?? '[]');

/** What all of them start with. */
function common(all: string[]): string {
  let n = 0;
  while (all[0][n] && all.every((s) => s[n] === all[0][n])) ++n;
  return all[0].slice(0, n);
}

/** Types into a field in a way that the browser can undo. */
function type(el: HTMLTextAreaElement, text: string, replaced = 0) {
  el.setSelectionRange(el.selectionStart - replaced, el.selectionEnd);
  document.execCommand('insertText', false, text);
}

/** The field to type into. Up and down go through what was typed before. */
function Prompt() {
  const text = useSignal('');
  const at = useSignal(typed.length);
  const box = useRef<HTMLTextAreaElement>(null);
  /** What the name in front of the cursor could become. */
  const found = useSignal<{ list: [text: string, kind: string][]; replaced: number; at: number } | null>(null);
  const ready = phase.value === 'ready';
  useEffect(() => box.current?.focus(), []);
  useLayoutEffect(() => {
    const el = box.current!;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  });
  const run = () => {
    const code = text.value.trimEnd();
    if (!code.trim()) return;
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
  const complete = async () => {
    const el = box.current!, before = el.value.slice(0, el.selectionStart);
    if (!before.split('\n').at(-1)!.trim()) return type(el, '    ');
    try {
      await loadPython();
      const [list, replaced] = await usd.completePython(before);
      // The user may have gone on typing.
      if (!list.length || el.value.slice(0, el.selectionStart) !== before) return;
      const start = common(list.map(([t]) => t));
      if (start.length > replaced) type(el, start, replaced);
      if (list.length > 1) found.value = { list, replaced: Math.max(start.length, replaced), at: 0 };
    } catch (e) {
      log('error', (e as Error).message, { from: 'Python' });
    }
  };
  const pick = (n: number) => {
    const { list, replaced } = found.value!;
    found.value = null;
    box.current!.focus();
    type(box.current!, list[n][0], replaced);
  };
  const onKey = (e: KeyboardEvent & { currentTarget: HTMLTextAreaElement }) => {
    const el = e.currentTarget, plain = !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
    const now = found.value;
    if (now && plain) {
      const by = { ArrowDown: 1, Tab: 1, ArrowUp: -1 }[e.key];
      if (by || e.key === 'Enter' || e.key === 'Escape') {
        e.preventDefault();
        if (by) found.value = { ...now, at: (now.at + by + now.list.length) % now.list.length };
        else if (e.key === 'Enter') pick(now.at);
        else found.value = null;
        return;
      }
    }
    if (e.key === 'Enter' && !e.isComposing && !e.shiftKey) {
      e.preventDefault();
      const rest = el.value.slice(el.selectionEnd), indent = nextIndent(el.value.slice(0, el.selectionStart));
      if (e.ctrlKey || e.metaKey || (!rest.trim() && indent === null)) run();
      else type(el, '\n' + ' '.repeat(indent ?? 0));
    } else if (e.key === 'Tab' && plain) {
      e.preventDefault();
      void complete();
    } else if (e.key === 'ArrowUp') recall(e, -1);
    else if (e.key === 'ArrowDown') recall(e, 1);
    else if (e.key === 'Escape') el.blur();
  };
  return (
    <label class="prompt"><span aria-hidden="true">{'>>>'}</span>
      <textarea ref={box} rows={1} spellcheck={false} autocomplete="off" aria-label="Python" value={text.value}
        disabled={!ready}
        placeholder={ready ? 'This is a Python REPL. Use "help" for a list of commands' : ''}
        onInput={(e) => {
          text.value = e.currentTarget.value;
          found.value = null;
          // It takes a moment, so be ready when the user is.
          void loadPython().catch(() => {});
        }}
        onBlur={() => { found.value = null; }} onKeyDown={onKey} />
      {found.value && <ul class="found" role="listbox" aria-label="Completions">
        {found.value.list.map(([name, kind], n) => (
          <li key={name} role="option" aria-selected={n === found.value!.at}
            ref={(el) => { if (n === found.value?.at) el?.scrollIntoView({ block: 'nearest' }); }}
            onPointerDown={(e) => { e.preventDefault(); pick(n); }}>{name}<small>{kind}</small></li>))}
      </ul>}</label>
  );
}

async function askForScript() {
  const [file] = await pickFiles({ accept: '.py' });
  if (file) await runFile(file);
}

export function Console() {
  const problems = useSignal(false);
  const filter = useSignal('');
  const list = useRef<HTMLDivElement>(null);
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
        <button disabled={phase.value !== 'ready'} title="Run a Python file (.py) on this scene"
          onClick={() => void askForScript()}>Run file…</button>
        <button onClick={copy}>Copy</button>
        <button onClick={clearLog}>Clear</button>
      </header>
      <Scroll box={list} class="entries" onScroll={({ currentTarget: el }) => {
        atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
      }}><ol>
        {shown.value.map((e) => <li key={e.id} class={e.level}>
          <time>{e.time.toLocaleTimeString()}</time>
          <span class="from">{e.from ?? 'Page'}</span>
          <span class="message">{e.text}{e.prim &&
            <button class="path-link" title="Select this prim" onClick={() => void goTo(e.prim!)}>{e.prim}</button>}</span>
        </li>)}
        {!shown.value.length && entries.value.length > 0 && <li class="none">Nothing matches.</li>}
      </ol></Scroll>
      <Prompt />
    </div>
  );
}
