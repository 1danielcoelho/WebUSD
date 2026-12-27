// The prim hierarchy. Children are fetched when a prim is unfolded, and only
// the rows in view are drawn, so large stages stay quick.
import { useSignal } from '@preact/signals';
import { useEffect, useMemo, useRef } from 'preact/hooks';
import { layer, revision, select, selected, selectedSpec, selectSpec, viewport } from '../app';
import { usd } from '../core/client';
import type { PrimRow } from '../core/types';
import { Icon, primIcon } from './icons';

const ROW = 24;
interface Line { row: PrimRow; depth: number; open: boolean }

/** The prims above a path, outermost first. Variant braces belong to a name. */
function ancestors(path: string): string[] {
  const out: string[] = [];
  let braces = 0;
  for (let i = 1; i < path.length; ++i) {
    if (path[i] === '{') { if (!braces++) out.push(path.slice(0, i)); }
    else if (path[i] === '}') { --braces; if (i + 1 < path.length) out.push(path.slice(0, i + 1)); }
    else if (path[i] === '/' && !braces && path[i - 1] !== '}') out.push(path.slice(0, i));
  }
  return [...new Set(out)].filter((p) => p !== path);
}

export function PrimTree() {
  const id = layer.value;
  const rev = revision.value;
  const current = id ? selectedSpec.value : selected.value;
  const query = useSignal('');
  const results = useSignal<PrimRow[] | null>(null);
  const version = useSignal(0);
  const scroll = useSignal(0);
  const height = useSignal(600);
  const box = useRef<HTMLDivElement>(null);

  /** What is unfolded survives a change of the stage, but not of the layer. */
  const open = useMemo(() => new Set<string>(), [id]);
  const kids = useMemo(() => new Map<string, PrimRow[]>(), [id, rev]);
  const fetchKids = async (path: string) => {
    if (kids.has(path)) return;
    kids.set(path, id ? await usd.specChildren(id, path) : await usd.primChildren(path));
  };
  const unfold = async (path: string) => {
    await fetchKids(path);
    open.add(path);
  };

  useEffect(() => {
    let live = true;
    void (async () => {
      await fetchKids('/');
      // Unfold what was open before, or else the first levels until they branch.
      if (open.size) await Promise.all([...open].map(fetchKids));
      else for (let p = '/', n = 0; n < 4; ++n) {
        const list = kids.get(p)!;
        if (list.length !== 1 || !list[0].kids) break;
        await unfold((p = list[0].path));
      }
      if (live) version.value++;
    })();
    return () => { live = false; };
  }, [kids]);

  const lines: Line[] = [];
  void version.value;
  if (results.value) {
    for (const row of results.value) lines.push({ row, depth: 0, open: false });
  } else {
    const walk = (path: string, depth: number) => {
      for (const row of kids.get(path) ?? []) {
        const isOpen = open.has(row.path);
        lines.push({ row, depth, open: isOpen });
        if (isOpen) walk(row.path, depth + 1);
      }
    };
    walk('/', 0);
  }

  // Bring a selection made elsewhere into view.
  const linesNow = useRef(lines);
  linesNow.current = lines;
  useEffect(() => {
    if (!current || current === '/') return;
    let live = true;
    void (async () => {
      if (!results.value) for (const p of ancestors(current)) await unfold(p);
      if (!live) return;
      version.value++;
      requestAnimationFrame(() => {
        const at = linesNow.current.findIndex((l) => l.row.path === current) * ROW;
        const el = box.current;
        if (!el || at < 0) return;
        if (at < el.scrollTop || at > el.scrollTop + el.clientHeight - ROW)
          el.scrollTop = at - el.clientHeight / 2;
      });
    })();
    return () => { live = false; };
  }, [current, kids]);

  useEffect(() => {
    const el = box.current!;
    const watch = new ResizeObserver(() => { height.value = el.clientHeight; });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  useEffect(() => {
    const q = query.value.trim();
    if (!q || id) { results.value = null; return; }
    let live = true;
    const timer = setTimeout(async () => {
      const found = await usd.findPrims(q);
      if (live) results.value = found;
    }, 150);
    return () => { live = false; clearTimeout(timer); };
  }, [query.value, id, rev]);

  const choose = (path: string) => { if (id) void selectSpec(path); else select(path); };
  const toggle = async (row: PrimRow) => {
    if (open.has(row.path)) open.delete(row.path);
    else await unfold(row.path);
    version.value++;
  };
  const onKey = (e: KeyboardEvent) => {
    const at = lines.findIndex((l) => l.row.path === current);
    const line = lines[at];
    if (e.key === 'ArrowDown' && at + 1 < lines.length) choose(lines[at + 1].row.path);
    else if (e.key === 'ArrowUp' && at > 0) choose(lines[at - 1].row.path);
    else if (e.key === 'ArrowRight' && line?.row.kids && !line.open) void toggle(line.row);
    else if (e.key === 'ArrowLeft' && line?.open) void toggle(line.row);
    else if (e.key === 'ArrowLeft' && line) {
      const up = ancestors(line.row.path).at(-1);
      if (up) choose(up);
    } else return;
    e.preventDefault();
  };

  const first = Math.max(0, Math.floor(scroll.value / ROW) - 8);
  const last = Math.min(lines.length, first + Math.ceil(height.value / ROW) + 16);
  return (
    <section class="tree-panel" aria-label="Hierarchy">
      {!id && <label class="search">
        <Icon name="search" />
        <input type="search" placeholder="Find by name or type" value={query.value}
          onInput={(e) => { query.value = e.currentTarget.value; }} />
      </label>}
      <div class="tree" ref={box} tabIndex={0} role="tree" onKeyDown={onKey}
        onScroll={(e) => { scroll.value = e.currentTarget.scrollTop; }}>
        <div style={{ height: `${lines.length * ROW}px`, position: 'relative' }}>
          {lines.slice(first, last).map(({ row, depth, open: isOpen }, i) => (
            <div key={row.path} role="treeitem" aria-selected={row.path === current}
              aria-expanded={row.kids ? isOpen : undefined} title={row.path}
              class={`row ${row.path === current ? 'selected' : ''} ${row.inactive ? 'inactive' : ''} ${row.spec === 'Over' ? 'over' : ''}`}
              style={{ top: `${(first + i) * ROW}px`, paddingLeft: `${6 + depth * 14}px` }}
              onClick={() => choose(row.path)}
              onDblClick={() => { if (selected.value) viewport.frame(selected.value); }}>
              <button class={`fold ${isOpen ? 'open' : ''}`} tabIndex={-1} aria-hidden={!row.kids}
                style={{ visibility: row.kids && !results.value ? 'visible' : 'hidden' }}
                onClick={(e) => { e.stopPropagation(); void toggle(row); }}><Icon name="chevron" /></button>
              <Icon name={row.variant ? 'variant' : primIcon(row.type)} />
              <span class="row-name">{row.name}</span>
              <span class="row-type">{row.type || (row.variant ? 'variant' : row.spec.toLowerCase())}</span>
              {row.reference && <span class="tag" title="Has references">ref</span>}
              {row.payload && <span class="tag" title="Has payloads">pay</span>}
              {row.instance && <span class="tag" title="Instance of a shared prototype">inst</span>}
            </div>
          ))}
        </div>
        {!lines.length && version.value > 0 && <p class="hint">
          {results.value ? 'No prim matches.' : id ? 'This layer defines no prims.' : 'The stage is empty.'}
        </p>}
      </div>
    </section>
  );
}
