// The layers of the scene as vertical tabs. The first tab is the composed
// result; every other one shows a single layer on its own.
import { computed, useSignal } from '@preact/signals';
import {
  focusLayer, layer, layerColors, layerNames, layers, missing, nextLayer, selectRow, setMuted, shortPath, target,
} from '../app';
import type { LayerNode } from '../core/types';
import { editedLayer, isLocal, setTarget } from '../edits';
import { Icon } from './icons';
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

/** Goes to a layer. On the one already shown, goes from its prims to itself. */
const show = (id: string | null) =>
  void (layer.value === id && nextLayer.value === id ? selectRow(null) : focusLayer(id));

function LayerTab({ node, depth, isRoot, folded = false }: {
  node: LayerNode; depth: number; isRoot?: boolean; folded?: boolean;
}) {
  const closed = useSignal(folded);
  const active = nextLayer.value === node.id;
  const shifted = (node.offset ?? 0) !== 0 || (node.scale ?? 1) !== 1;
  return (
    <>
      <div class={`tab ${active ? 'active' : ''} ${node.muted ? 'muted' : ''} ${node.missing ? 'gone' : ''}`}
        style={{ '--depth': depth, '--layer': layerColors.value.get(node.id) }}>
        <button class="tab-main" disabled={node.missing || node.muted}
          title={`${node.anonymous ? 'Only what this session changed, in memory' : shortPath(node.id)}\n` +
            `Shows only what this layer itself authors${node.children.length ? ', without its sublayers' : ''}`}
          onClick={() => show(node.id)}>
          <span class="chip" />
          <span class="tab-name">{layerNames.value.get(node.id) ?? node.name}</span>
          {shifted && <span class="tag" title={`Time offset ${node.offset}, scale ${node.scale}`}>time</span>}
          {node.missing && <span class="tag bad">not found</span>}
          <Unsaved id={node.id} />
        </button>
        {node.children.length > 0 &&
          <button class={`fold ${closed.value ? '' : 'open'}`}
            aria-label={closed.value ? 'Show sublayers' : 'Hide sublayers'}
            onClick={() => { closed.value = !closed.value; }}><Icon name="chevron" /></button>}
        {!node.missing &&
          <button class="mute" aria-pressed={!!node.muted} aria-disabled={isRoot}
            title={isRoot ? 'USD cannot mute the root layer of a stage. Its sublayers can be muted one by one.'
              : node.muted ? 'Unmute this layer' : 'Mute this layer (does not change the file)'}
            onClick={() => { if (!isRoot) void setMuted(node.id, !node.muted); }}>
            <Icon name={node.muted ? 'hidden' : 'eye'} />
          </button>}
        <Pencil node={node} />
      </div>
      {!closed.value && node.children.map((c) => <LayerTab key={c.id} node={c} depth={depth + 1} />)}
    </>
  );
}

/** Marks the layer that edits go to, and picks another one. */
function Pencil({ node }: { node: LayerNode }) {
  const on = editedLayer.value === node.id;
  const local = isLocal(node.id);
  if (!local && !on) return <span class="pencil" />;
  const why = node.locked ? 'Layers inside of a .usdz cannot be edited'
    : node.missing || node.muted ? 'This layer is not in use'
    : on ? 'Your edits go to this layer' : 'Send edits to this layer';
  const off = !!(node.locked || node.missing || node.muted);
  return <button class="pencil" aria-label={why} title={why} aria-pressed={on && !off} aria-disabled={off || on}
    onClick={async () => {
      if (off || on) return;
      // A layer shown on its own gets the edits itself, so go to its neighbour.
      if (layer.value) await focusLayer(null);
      await setTarget(node.id);
    }}><Icon name="pencil" /></button>;
}

export function LayerRail() {
  const all = layers.value;
  if (!all) return <nav class="rail" />;
  const [session, root] = all.stack;
  const shown = new Set<string>();
  const note = (n: LayerNode) => { shown.add(n.id); n.children.forEach(note); };
  all.stack.forEach(note);
  const lost = missing.value.filter((m) => !shown.has(m));
  // Muted layers drop out of the stage, so list them to be able to bring them back.
  const muted = all.mutedIds.filter((id) => !shown.has(id) && !all.others.some((l) => l.id === id));
  return (
    <nav class="rail" aria-label="Layers" onClick={(e) => {
      // Only the space below the list. The gaps in it are too easy to hit.
      const { currentTarget: nav, target } = e;
      if (target === nav && e.clientY > nav.lastElementChild!.getBoundingClientRect().bottom) show(null);
    }}>
      <button class={`tab composed ${nextLayer.value === null ? 'active' : ''}`} onClick={() => show(null)}>
        <Icon name="stack" />
        <span class="tab-name">Composed scene</span>
      </button>

      <h2 title="Opinions in a layer win over those in the layers below it">
        Layer stack <small>strongest on top</small></h2>
      <LayerTab key={session.id} node={session} depth={0} />
      <LayerTab key={root.id} node={root} depth={0} isRoot />

      {referenced.value.length + muted.length > 0 && <h2>Referenced layers</h2>}
      {referenced.value.map((n) => <LayerTab key={n.id} node={n} depth={0}
        folded={all.others.length > 30} />)}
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
