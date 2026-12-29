// The hierarchy panel. Only the rows in view are drawn, so large stages stay quick.
import { useSignal } from '@preact/signals';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { hierarchy, layer, layerNames, search, selected, selectedSpec, selectRow, setLoaded, time, viewport } from '../app';
import { usd } from '../core/client';
import { ancestors, isUnder } from '../core/paths';
import type { PrimInfo, PrimRow } from '../core/types';
import type { Hierarchy } from '../hierarchy';
import { edit, editedLayer, placeOf } from '../edits';
import {
  copy, cut, dragged, duplicate, makeDefault, NO_PLACE, pasteFromMenu, pasteParent, remove, rename, reparent, renaming, selectedPrim, sending,
  startAdding, startRename, toggleVisible,
} from '../prims';
import { Icon, primIcon } from './icons';
import { ContextMenu, Entry } from './Popups';
import { Scroll } from './Scroll';

const ROW = 24;
const TAGS = { ref: 'Has references', pay: 'Has payloads', inst: 'Instance of a shared prototype' };

/** What a menu wants to know about its prim. */
interface About { about?: PrimInfo | null; /** Which kinds there are, also below it. */ payloads?: { loaded: boolean; unloaded: boolean } }
/**
 * What there is to do with a prim, or with the hierarchy if there is no row.
 * @param info of the composed prim. Undefined until that is known, and null if there is none.
 */
function PrimMenu({ rows, row, about: info, payloads }: { rows: Hierarchy; row?: PrimRow } & About) {
  const id = layer.value, prim = selected.value;
  const target = layerNames.value.get(editedLayer.value ?? '');
  const place = row && placeOf(id, row.path, prim), kids = !row?.kids && 'There is nothing below it';
  const none = !row && 'Click on a prim with the right button for this';
  const variant = none || (!!row?.variant && 'This is a variant, not a prim');
  const composed = variant || ((!prim || info === null) && 'This prim is not part of the composed scene');
  const inside = variant || (info?.proxy && 'This prim is part of an instance. Edit it in a layer that it comes from.');
  /** For what goes into the layer that gets the edits. */
  const locked = none || (!place ? NO_PLACE : !place.layer && info?.locked);
  const whole = inside || (!selectedPrim() && NO_PLACE);
  const parent = pasteParent();
  return <>
    <Entry not={row && locked} run={() => startAdding(row?.path ?? '/')}>{row ? 'Add child prim…' : 'Add prim…'}</Entry>
    <Entry not={none || kids} run={() => void rows.expandAll(row!.path)}>Expand all below</Entry>
    <Entry not={none || kids} run={() => rows.collapseAll(row!.path)}>Collapse all below</Entry>
    <Entry run={() => void rows.expandAll('/')}>Expand whole hierarchy</Entry>
    <Entry run={() => rows.collapseAll('/')}>Collapse whole hierarchy</Entry>
    <hr />
    <Entry not={whole} keys="Ctrl X" run={() => void cut()}>Cut</Entry>
    <Entry not={variant} keys="Ctrl C" run={() => void copy()}>Copy</Entry>
    <Entry not={none} run={() => void navigator.clipboard.writeText(row!.path)}>Copy path</Entry>
    <Entry not={row && locked} keys="Ctrl V" title={`Goes ${!row || parent === '/' ? 'to the top' : `into ${parent.split('/').at(-1)}`}`}
      run={() => void pasteFromMenu(row ? undefined : '/')}>Paste</Entry>
    <Entry not={whole} keys="Ctrl D" run={duplicate}>Duplicate</Entry>
    <Entry not={whole} keys="F2" run={startRename}>Rename</Entry>
    <Entry not={whole} keys="Del" title={id && id === editedLayer.value ? `Only from ${target}` : undefined} run={remove}>Delete</Entry>
    <hr />
    <Entry not={composed} keys="F" run={() => viewport.frame(prim)}>Frame in view</Entry>
    <Entry not={composed || info?.locked || (info && !info.attrs.some((a) => a.name === 'visibility') && 'Prims of this type are not visible anyway')}
      keys="H" run={() => void toggleVisible()}>Hide or show</Entry>
    <Entry not={composed || (payloads && !payloads.unloaded && 'There are no payloads here that are not loaded')}
      run={() => void setLoaded(prim!, true)}>Load payloads</Entry>
    <Entry not={composed || (payloads && !payloads.loaded && 'There are no loaded payloads here')}
      run={() => void setLoaded(prim!, false)}>Unload payloads</Entry>
    <hr />
    <Entry not={variant || locked} run={() => void edit({ kind: 'metadata', ...place!, key: 'active',
      text: String(!!row!.inactive) })}>{row?.inactive ? 'Activate' : 'Deactivate'}</Entry>
    <Entry not={variant || (ancestors(row!.path).length > 0 && 'Only prims at the top can be the default prim') || (!placeOf(id, '/', '/') && NO_PLACE)}
      title="The one that others get when they reference this scene" run={() => void makeDefault(row!.name)}>Make default prim</Entry>
    <Entry not={composed || inside} title="Moves what one layer says about this prim into another layer"
      run={() => { sending.value = { prim: prim!, from: id ? { layer: id, path: row!.path } : undefined }; }}>Send opinions to layer…</Entry>
  </>;
}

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
  const menu = useSignal<{ x: number; y: number; row?: PrimRow } & About | null>(null);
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
    const at = { x: e.clientX, y: e.clientY, row };
    menu.value = at;
    if (!row) return;
    // What can be done with it takes a moment to find out.
    void selectRow(row.path).then(async () => {
      const prim = selected.value;
      const [about, payloads] = prim ? await Promise.all([usd.primInfo(prim, time.value), usd.payloadsBelow(prim)]) : [null];
      if (menu.value === at) menu.value = { ...at, about, payloads };
    });
  };

  const first = Math.max(0, Math.floor(scroll.value / ROW) - 8);
  const last = Math.min(lines.length, first + Math.ceil(height.value / ROW) + 16);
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
        <div class="add"><button class="button" aria-label="Add a prim" onClick={(e) => { e.stopPropagation(); startAdding(); }}>Add…</button></div>
      </Scroll>
      {menu.value && <ContextMenu x={menu.value.x} y={menu.value.y} close={() => { menu.value = null; }}>
        <PrimMenu rows={rows} {...menu.value} />
      </ContextMenu>}
    </>
  );
}
