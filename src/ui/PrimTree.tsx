// The hierarchy panel. Only the rows in view are drawn, so large stages stay quick.
import { useSignal } from '@preact/signals';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { hierarchy, layer, layerNames, search, selected, selectedSpec, selectRow, setLoaded, viewport } from '../app';
import { ancestors, isUnder } from '../core/paths';
import type { PrimRow } from '../core/types';
import type { Hierarchy } from '../hierarchy';
import { edit, editedLayer, placeOf } from '../edits';
import {
  copy, cut, dragged, duplicate, makeDefault, pasteFromMenu, pasteParent, remove, rename, reparent, renaming, selectedPrim, startAdding, startRename, toggleVisible,
} from '../prims';
import { Icon, primIcon } from './icons';
import { ContextMenu } from './Popups';
import { Scroll } from './Scroll';

const ROW = 24;
const TAGS = { ref: 'Has references', pay: 'Has payloads', inst: 'Instance of a shared prototype' };

/** Where a paste goes, in the words of a menu. */
const nameOf = (parent: string) => parent === '/' ? 'at the top' : `into ${parent.split('/').at(-1)}`;

/** The name of a row while it is being changed. */
function NameField({ name }: { name: string }) {
  const done = useRef(false);
  const finish = (to: string) => {
    if (done.current) return;
    done.current = true;
    void rename(to.trim());
  };
  return <input class="field rename" aria-label="Name" value={name} spellcheck={false}
    ref={(el) => { if (el && document.activeElement !== el && !done.current) { el.focus(); el.select(); } }}
    onClick={(e) => e.stopPropagation()} onDblClick={(e) => e.stopPropagation()}
    onKeyDown={(e) => {
      e.stopPropagation();
      if (e.key === 'Enter') finish(e.currentTarget.value);
      if (e.key === 'Escape') finish('');
    }} onBlur={(e) => finish(e.currentTarget.value)} />;
}

export const PrimTree = () => (
  <section class="tree-panel" aria-label="Hierarchy">{hierarchy.value && <Tree rows={hierarchy.value} />}</section>
);

function Tree({ rows }: { rows: Hierarchy }) {
  const id = layer.value;
  const current = id ? selectedSpec.value : selected.value;
  const scroll = useSignal(0);
  const height = useSignal(600);
  const menu = useSignal<{ x: number; y: number; row?: PrimRow } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  /** The row to scroll to as soon as it is there. */
  const goal = useRef<string | null>(null);

  void rows.version.value;
  const { lines, matches } = rows;

  // Bring a selection made elsewhere into view.
  useLayoutEffect(() => {
    goal.current = current;
    if (current) void rows.reveal(current);
  }, [current, rows]);
  // Without a selection to look at, show the first thing that was found.
  useLayoutEffect(() => {
    if (!matches?.size) return;
    const at = scroll.peek() / ROW, end = (scroll.peek() + height.peek()) / ROW - 1;
    if (!lines.some((l, i) => l.match && i >= at && i <= end))
      goal.current = lines.find((l) => l.match)?.row.path ?? null;
  }, [matches]);
  useLayoutEffect(() => {
    const el = box.current!;
    const at = goal.current ? lines.findIndex((l) => l.row.path === goal.current) : -1;
    if (at >= 0) {
      goal.current = null;
      if (at * ROW < el.scrollTop || at * ROW > el.scrollTop + el.clientHeight - ROW)
        el.scrollTop = at * ROW - el.clientHeight / 2;
    }
    // Scroll events come a frame late, and the rows would be missing until then.
    scroll.value = el.scrollTop;
  });

  useEffect(() => {
    const el = box.current!;
    const watch = new ResizeObserver(() => { height.value = el.clientHeight; });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  // A new hierarchy already comes with the search applied.
  const query = search.value;
  useEffect(() => {
    const timer = setTimeout(async () => {
      await rows.search(query);
      // Folding back must not hide what was found and selected.
      if (!query.trim() && current) {
        goal.current = current;
        await rows.reveal(current);
      }
    }, query ? 150 : 0);
    return () => clearTimeout(timer);
  }, [query]);

  const onKey = (e: KeyboardEvent) => {
    const at = lines.findIndex((l) => l.row.path === current);
    const line = lines[at];
    if (e.key === 'ArrowDown' && at + 1 < lines.length) void selectRow(lines[at + 1].row.path);
    else if (e.key === 'ArrowUp' && at > 0) void selectRow(lines[at - 1].row.path);
    else if (e.key === 'ArrowRight' && line?.row.kids && !line.open) void rows.toggle(line.row.path);
    else if (e.key === 'ArrowLeft' && line?.open) void rows.toggle(line.row.path);
    else if (e.key === 'ArrowLeft' && line) {
      const up = ancestors(line.row.path).at(-1);
      if (up) void selectRow(up);
    } else return;
    e.preventDefault();
  };
  /** Selects the next match below the selection, or the last one above it. */
  const step = (back: boolean) => {
    const at = lines.findIndex((l) => l.row.path === current);
    const found = lines.flatMap((l, i) => (l.match ? [i] : []));
    const next = back ? found.findLast((i) => i < at) ?? found.at(-1)
      : found.find((i) => i > at) ?? found[0];
    if (next !== undefined) void selectRow(lines[next].row.path);
  };
  /** The row that a dragged prim would go below. "/" stands for the top. */
  const over = useSignal<string | null>(null);
  const timer = useRef(0);
  const dropOn = (path: string, folded?: boolean) => ({
    onDragOver: (e: DragEvent) => {
      if (!dragged.value) return;
      e.stopPropagation();
      if (path !== '/' && isUnder(path, dragged.value)) { over.value = null; return; }
      e.preventDefault();
      if (over.value === path) return;
      over.value = path;
      clearTimeout(timer.current);
      if (folded) timer.current = window.setTimeout(() => { if (over.value === path) void rows.toggle(path); }, 700);
    },
    onDrop: (e: DragEvent) => {
      if (!dragged.value || over.value !== path) return;
      e.preventDefault();
      e.stopPropagation();
      over.value = null;
      void reparent(path);
    },
  });
  const openMenu = (e: MouseEvent, row?: PrimRow) => {
    e.preventDefault();
    e.stopPropagation();
    if (row) void selectRow(row.path);
    menu.value = { x: e.clientX, y: e.clientY, row };
  };
  const frame = () => { if (selected.value) viewport.frame(selected.value); };

  const first = Math.max(0, Math.floor(scroll.value / ROW) - 8);
  const last = Math.min(lines.length, first + Math.ceil(height.value / ROW) + 16);
  const row = menu.value?.row;
  const about = row && selectedPrim();
  const place = row && placeOf(id, row.path, selected.value);
  return (
    <>
      <label class="search">
        <Icon name="search" />
        <input type="search" value={query}
          placeholder={id ? `Find in ${layerNames.value.get(id)}` : 'Find in the composed scene'}
          onInput={(e) => { search.value = e.currentTarget.value; }}
          onKeyDown={(e) => { if (e.key === 'Enter' && matches) step(e.shiftKey); }} />
        {matches && <span class="found" role="status">
          {matches.size ? `${matches.size.toLocaleString()}${rows.moreMatches ? '+' : ''} found` : 'None found'}</span>}
      </label>
      <Scroll class="tree" box={box} tabIndex={0} role="tree" onKeyDown={onKey}
        onClick={() => void selectRow(null)} onContextMenu={(e) => openMenu(e)}
        {...dropOn('/')} data-over={over.value === '/' || undefined}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) over.value = null; }}
        onScroll={(e) => { scroll.value = e.currentTarget.scrollTop; }}>
        <div class="rows" style={{ height: `${lines.length * ROW}px` }}>
          {lines.slice(first, last).map(({ row, depth, open, match }, i) => (
            <div key={row.path} role="treeitem" aria-selected={row.path === current}
              aria-expanded={row.kids ? open : undefined} title={row.path}
              class={`row ${row.path === current ? 'selected' : ''} ${match ? '' : 'other'} ${row.inactive ? 'inactive' : ''} ${row.spec === 'Over' ? 'over' : ''}`}
              style={{ top: `${(first + i) * ROW}px`, paddingLeft: `${6 + depth * 14}px` }}
              data-over={over.value === row.path || undefined}
              draggable={!row.variant && renaming.value !== row.path} {...(row.variant ? {} : dropOn(row.path, row.kids && !open))}
              onDragStart={(e) => {
                e.dataTransfer!.setData('text/plain', row.path);
                e.dataTransfer!.effectAllowed = 'all';
                // Without selecting it, or the field that it is meant for would be gone.
                dragged.value = row.path;
              }}
              onDragEnd={() => { dragged.value = over.value = null; clearTimeout(timer.current); }}
              onClick={(e) => { e.stopPropagation(); void selectRow(row.path); }}
              onDblClick={() => { if (row.kids) void rows.toggle(row.path); }}
              onContextMenu={(e) => openMenu(e, row)}>
              <button class={`fold ${open ? 'open' : ''}`} tabIndex={-1} aria-hidden={!row.kids}
                style={{ visibility: row.kids ? 'visible' : 'hidden' }}
                onDblClick={(e) => e.stopPropagation()}
                onClick={(e) => { e.stopPropagation(); void rows.toggle(row.path); }}><Icon name="chevron" /></button>
              <Icon name={row.variant ? 'variant' : primIcon(row.type)} />
              {renaming.value === row.path ? <NameField name={row.name} /> : <span class="row-name">{row.name}</span>}
              <span class="row-type">{row.label}</span>
              {row.tags.map((t) => t === 'pay' && !id
                ? <button key={t} class={`tag load ${row.unloaded ? 'unloaded' : ''}`} tabIndex={-1} aria-pressed={!row.unloaded}
                  title={row.unloaded ? 'Has payloads that are not loaded. Click to load them.' : 'Has payloads. Click to unload them.'}
                  onDblClick={(e) => e.stopPropagation()}
                  onClick={(e) => { e.stopPropagation(); void setLoaded(row.path, !!row.unloaded); }}>{row.unloaded ? 'unloaded' : 'pay'}</button>
                : <span key={t} class="tag" title={TAGS[t]}>{t}</span>)}
            </div>
          ))}
        </div>
        {!lines.length && <p class="hint">
          {rows.layer ? 'This layer doesn’t author any prims.' : 'The stage is empty.'}</p>}
        <div class="add"><button class="button" aria-label="Add a prim" onClick={(e) => { e.stopPropagation(); startAdding(); }}>Add…</button></div>
      </Scroll>
      {menu.value && <ContextMenu x={menu.value.x} y={menu.value.y} close={() => { menu.value = null; }}>
        {row ? <>
          <button disabled={!place} onClick={() => startAdding(row.path)}>Add child prim…</button>
          <hr />
          <button disabled={!about} onClick={() => void cut()}>Cut <kbd>Ctrl X</kbd></button>
          <button disabled={!!row.variant} onClick={() => void copy()}>Copy <kbd>Ctrl C</kbd></button>
          <button disabled={!place} onClick={() => void pasteFromMenu()}>Paste {nameOf(pasteParent())} <kbd>Ctrl V</kbd></button>
          <button disabled={!about} onClick={duplicate}>Duplicate <kbd>Ctrl D</kbd></button>
          <button disabled={!about} onClick={startRename}>Rename <kbd>F2</kbd></button>
          <button disabled={!about} onClick={remove}>{id && id === editedLayer.value
            ? `Remove from ${layerNames.value.get(id)}` : 'Delete'} <kbd>Del</kbd></button>
          <hr />
          <button disabled={!selected.value} onClick={() => void toggleVisible()}>Hide or show <kbd>H</kbd></button>
          <button disabled={!place} onClick={() => void edit({ kind: 'metadata', ...place!, key: 'active',
            text: String(!!row.inactive) })}>{row.inactive ? 'Activate' : 'Deactivate'}</button>
          <button disabled={ancestors(row.path).length > 0 || !placeOf(id, '/', '/')} title="The one that others get when they reference this scene"
            onClick={() => void makeDefault(row.name)}>Make default prim</button>
          <button disabled={!selected.value} onClick={() => void setLoaded(selected.value!, true)}>Load payloads</button>
          <button disabled={!selected.value} onClick={() => void setLoaded(selected.value!, false)}>Unload payloads</button>
          <hr />
          <button disabled={!selected.value} onClick={frame}>Frame in view <kbd>F</kbd></button>
          <button onClick={() => void navigator.clipboard.writeText(row.path)}>Copy path</button>
          <hr />
          <button disabled={!row.kids} onClick={() => void rows.expandAll(row.path)}>Expand all below</button>
          <button disabled={!row.kids} onClick={() => rows.collapseAll(row.path)}>Collapse all below</button>
        </> : <>
          <button onClick={() => startAdding('/')}>Add prim…</button>
          <button onClick={() => void pasteFromMenu('/')}>Paste at the top</button>
          <hr />
        </>}
        <button onClick={() => void rows.expandAll('/')}>Expand whole hierarchy</button>
        <button onClick={() => rows.collapseAll('/')}>Collapse whole hierarchy</button>
      </ContextMenu>}
    </>
  );
}
