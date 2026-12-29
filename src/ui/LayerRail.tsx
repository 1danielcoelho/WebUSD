// The layers of the scene as vertical tabs. The first tab is the composed
// result; every other one shows a single layer on its own.
import { computed, signal } from '@preact/signals';
import {
  focusLayer, layer, layerColors, layerNames, layers, missing, nextLayer, phase, selectRow, setMuted, shortPath, target,
} from '../app';
import type { LayerNode } from '../core/types';
import { chooseTarget, editedLayer } from '../edits';
import { Icon } from './icons';
import { showMenu, Skeleton } from './Popups';
import { Unsaved } from './Save';

/**
 * Referenced layers as a tree: each sits below the first layer that names it.
 * That is where it comes from, not how strong it is.
 */
const referenced = computed((): LayerNode[] => {
  const all = layers.value;
  if (!all) return [];
  const nodes = new Map(all.others.map((l) => [l.id, { ...l, children: [] as LayerNode[] }]));
  const roots: LayerNode[] = [];
  const placed = new Set<string>();
  const place = (id: string, into: LayerNode[]) => {
    const node = nodes.get(id);
    if (!node || placed.has(id)) return;
    placed.add(id);
    into.push(node);
    for (const next of all.uses[id] ?? []) place(next, node.children);
  };
  const local = (l: LayerNode) => {
    for (const id of all.uses[l.id] ?? []) place(id, roots);
    l.children.forEach(local);
  };
  all.stack.forEach(local);
  for (const id of nodes.keys()) place(id, roots);
  return roots;
});

/** Layers whose sublayers the user has shown or hidden. All others show them unless there are many. */
const folds = signal(new Map<string, boolean>());
const isFolded = (id: string) => folds.value.get(id) ??
  (layers.value!.others.length > 30 && layers.value!.others.some((l) => l.id === id));
function fold(ids: string[], on: boolean) {
  const next = new Map(folds.value);
  for (const id of ids) next.set(id, on);
  folds.value = next;
}
/** A layer and everything below it that can be folded. */
const foldable = (nodes: LayerNode[]): string[] =>
  nodes.flatMap((n) => n.children.length ? [n.id, ...foldable(n.children)] : []);

function openMenu(e: MouseEvent, node?: LayerNode, isRoot = false) {
  const all = [...layers.value!.stack, ...referenced.value];
  const why = node && lockOf(node);
  showMenu(e, <>
    {node && <>
      <button disabled={node.missing || node.muted} onClick={() => void focusLayer(node.id)}>Show only this layer</button>
      <button disabled={!!why || editedLayer.value === node.id} title={why}
        onClick={() => void chooseTarget(node.id)}>Send edits here</button>
      <button disabled={isRoot || node.missing} title={isRoot ? ROOT_STAYS : undefined}
        onClick={() => void setMuted(node.id, !node.muted)}>{node.muted ? 'Unmute' : 'Mute'}</button>
      <hr />
      <button disabled={!node.children.length} onClick={() => fold(foldable([node]), false)}>Expand all below</button>
      <button disabled={!node.children.length} onClick={() => fold(foldable([node]), true)}>Collapse all below</button>
      <hr />
    </>}
    <button onClick={() => fold(foldable(all), false)}>Expand all layers</button>
    <button onClick={() => fold(foldable(all), true)}>Collapse all layers</button>
    {node && !node.anonymous && <><hr />
      <button onClick={() => void navigator.clipboard.writeText(shortPath(node.id))}>Copy path</button></>}
  </>);
}
const ROOT_STAYS = 'USD cannot mute the root layer of a stage. Its sublayers can be muted one by one.';
/** Why edits cannot go to a layer. */
const lockOf = (node: LayerNode) => node.locked ? 'Layers inside of a .usdz cannot be edited'
  : node.missing || node.muted ? 'This layer is not in use' : undefined;

/** Goes to a layer. On the one already shown, goes from its prims to itself. */
const show = (id: string | null) =>
  void (layer.value === id && nextLayer.value === id ? selectRow(null) : focusLayer(id));

function LayerTab({ node, depth, isRoot }: { node: LayerNode; depth: number; isRoot?: boolean }) {
  const closed = isFolded(node.id);
  const active = nextLayer.value === node.id;
  const unused = node.missing || node.muted;
  const shifted = (node.offset ?? 0) !== 0 || (node.scale ?? 1) !== 1;
  return (
    <>
      <div class={`tab ${active ? 'active' : ''} ${node.muted ? 'muted' : ''} ${node.missing ? 'gone' : ''}`}
        style={{ '--depth': depth, '--layer': layerColors.value.get(node.id) }} onContextMenu={(e) => openMenu(e, node, isRoot)}>
        {/* Not disabled, as Firefox would open no menu on it then. */}
        <button class="tab-main" aria-disabled={unused}
          title={`${node.anonymous ? 'Only what this session changed, in memory' : shortPath(node.id)}\n` +
            `Shows only what this layer itself authors${node.children.length ? ', without its sublayers' : ''}`}
          onClick={() => { if (!unused) show(node.id); }}>
          <span class="chip" />
          <span class="tab-name">{layerNames.value.get(node.id) ?? node.name}</span>
          {shifted && <span class="tag" title={`Time offset ${node.offset}, scale ${node.scale}`}>time</span>}
          {node.missing && <span class="tag bad">not found</span>}
          <Unsaved id={node.id} />
        </button>
        {node.children.length > 0 &&
          <button class={`fold ${closed ? '' : 'open'}`}
            aria-label={closed ? 'Show sublayers' : 'Hide sublayers'}
            onClick={() => fold([node.id], !closed)}><Icon name="chevron" /></button>}
        {!node.missing &&
          <button class="mute" aria-pressed={!!node.muted} aria-disabled={isRoot}
            title={isRoot ? ROOT_STAYS
              : node.muted ? 'Unmute this layer' : 'Mute this layer (does not change the file)'}
            onClick={() => { if (!isRoot) void setMuted(node.id, !node.muted); }}>
            <Icon name={node.muted ? 'hidden' : 'eye'} />
          </button>}
        <Pencil node={node} />
      </div>
      {!closed && node.children.map((c) => <LayerTab key={c.id} node={c} depth={depth + 1} />)}
    </>
  );
}

/** Marks the layer that edits go to, and picks another one. */
function Pencil({ node }: { node: LayerNode }) {
  const on = editedLayer.value === node.id;
  const off = !!lockOf(node);
  const why = lockOf(node) ?? (on ? 'Edits go to this layer' : 'Send edits to this layer');
  return <button class="pencil" aria-label={why} title={why} aria-pressed={on && !off} aria-disabled={off || on}
    onClick={() => { if (!off && !on) void chooseTarget(node.id); }}><Icon name="pencil" /></button>;
}

export function LayerRail() {
  const all = layers.value;
  const composed = (
    <button class={`tab composed ${nextLayer.value === null && all ? 'active' : ''}`} disabled={!all} onClick={() => show(null)}>
      <Icon name="stack" />
      <span class="tab-name">Composed scene</span>
    </button>
  );
  const title = <h2 title="Opinions in a layer win over those in the layers below it">Layer stack <small>strongest on top</small></h2>;
  if (!all) return <nav class="rail" aria-label="Layers">{composed}{title}
    {phase.value === 'loading' ? <Skeleton rows={4} /> : <p class="hint">The layers of a scene show up here.</p>}</nav>;
  const [session, root] = all.stack;
  const shown = new Set<string>();
  const note = (n: LayerNode) => { shown.add(n.id); n.children.forEach(note); };
  all.stack.forEach(note);
  const lost = missing.value.filter((m) => !shown.has(m));
  // Muted layers drop out of the stage, so list them to be able to bring them back.
  const muted = all.mutedIds.filter((id) => !shown.has(id) && !all.others.some((l) => l.id === id));
  return (
    <nav class="rail" aria-label="Layers" onContextMenu={(e) => openMenu(e)} onClick={(e) => {
      // Only the space below the list. The gaps in it are too easy to hit.
      const { currentTarget: nav, target } = e;
      if (target === nav && e.clientY > nav.lastElementChild!.getBoundingClientRect().bottom) show(null);
    }}>
      {composed}
      {title}
      <LayerTab key={session.id} node={session} depth={0} />
      <LayerTab key={root.id} node={root} depth={0} isRoot />

      {referenced.value.length + muted.length > 0 && <h2>Referenced layers</h2>}
      {referenced.value.map((n) => <LayerTab key={n.id} node={n} depth={0} />)}
      {muted.map((id) => <LayerTab key={id} depth={0}
        node={{ id, name: id.split('/').at(-1)!, muted: true, children: [] }} />)}

      {lost.length > 0 && <h2>Not found</h2>}
      {lost.map((id) => (
        <div key={id} class="lost" title={id}>
          {shortPath(id).split('/').at(-1)}
          <small>{whereabouts(id)}</small>
        </div>
      ))}
    </nav>
  );
}

function whereabouts(id: string) {
  const mount = target.value?.source.mount;
  const dir = id.slice(0, id.lastIndexOf('/')) || '/';
  if (!mount || id.startsWith(mount + '/')) return shortPath(dir);
  return target.value?.source.kind === 'folder' ? `outside of ${mount.slice(1)}: ${dir}` : dir;
}
