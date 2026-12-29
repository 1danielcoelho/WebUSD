// The layers of the scene as vertical tabs. The first tab is the composed
// result; every other one shows a single layer on its own.
import { computed, signal } from '@preact/signals';
import {
  focusLayer, layer, layerColors, layerNames, layers, missing, nextLayer, selectRow, setMuted, shortPath, target,
} from '../app';
import type { LayerNode } from '../core/types';
import { chooseTarget, edit, editedLayer, isEditable } from '../edits';
import { layering } from '../prims';
import { save, saveLayerAs, unsaved } from '../saving';
import { Icon } from './icons';
import { Entry, showMenu } from './Popups';
import { Unsaved } from './Save';
import { Scroll } from './Scroll';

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

/** The place of a sublayer: the layer that lists it, and its position there. The strongest is 0. */
interface Slot { parent: string; index: number }

function openMenu(e: MouseEvent, node?: LayerNode, isRoot = false, slot?: Slot) {
  const all = [...layers.value!.stack, ...referenced.value];
  const none = !node && 'Click on a layer with the right button for this';
  const lock = none || lockOf(node!);
  const gone = none || (node!.missing && 'This layer was not found');
  const name = node ? nameOf(node) : '', parent = slot && layerNames.value.get(slot.parent);
  const listed = none || (isRoot ? 'The scene is made of this layer' : !slot ? (node!.anonymous ? 'The session layer always comes along with the scene'
    : 'This layer comes from a reference. Only sublayers can be changed here')
    : !isEditable(slot.parent) && `${parent} lists it, and cannot be edited`);
  const kids = !node?.children.length && 'There are no layers below it';
  showMenu(e, <>
    <Entry not={lock || (editedLayer.value === node!.id && 'Edits go to this layer already')} run={() => void chooseTarget(node!.id)}>Send edits here</Entry>
    <Entry not={gone || (isRoot && ROOT_STAYS)} run={() => void setMuted(node!.id, !node!.muted)}>{node?.muted ? 'Unmute' : 'Mute'}</Entry>
    <hr />
    <Entry not={lock || (node!.anonymous ? 'This layer is only in memory. Use “Save as…” to put it into a file'
      : !unsaved.value.includes(node!.id) && 'Nothing in it has changed since it was saved')} run={() => void save(node!.id)}>Save</Entry>
    <Entry not={gone || (node!.muted && 'This layer is not in use')} title="Writes a copy of the layer into another file"
      run={() => void saveLayerAs(node!.id, slot && isEditable(slot.parent) ? slot : undefined)}>Save as…</Entry>
    <Entry not={none || (node!.anonymous && 'This layer has no file')} run={() => void navigator.clipboard.writeText(shortPath(node!.id))}>Copy path</Entry>
    <hr />
    <Entry not={lock} run={() => { layering.value = { parent: node!.id, index: 0 }; }}>Add sublayer…</Entry>
    <Entry not={listed} run={() => { layering.value = { ...slot!,
      times: { name, offset: node!.ownOffset ?? 0, scale: node!.ownScale ?? 1 } }; }}>Offset and scale times…</Entry>
    <Entry not={listed} title={`Takes it out of ${parent}. Its file stays`} run={() => removeLayer(slot!)}>Remove</Entry>
    <hr />
    <Entry not={none || kids} run={() => fold(foldable([node!]), false)}>Expand all below</Entry>
    <Entry not={none || kids} run={() => fold(foldable([node!]), true)}>Collapse all below</Entry>
    <Entry run={() => fold(foldable(all), false)}>Expand all layers</Entry>
    <Entry run={() => fold(foldable(all), true)}>Collapse all layers</Entry>
  </>);
}
const ROOT_STAYS = 'USD cannot mute the root layer of a stage. Its sublayers can be muted one by one.';
/** Why edits cannot go to a layer. */
const lockOf = (node: LayerNode) => node.locked ? 'Layers inside of a .usdz cannot be edited'
  : node.missing || node.muted ? 'This layer is not in use' : undefined;

const nameOf = (node: LayerNode) => layerNames.value.get(node.id) ?? node.name;
const removeLayer = ({ parent, index }: Slot) => void edit({ kind: 'removeSublayer', layer: parent, index });

/** The sublayer that is being dragged. */
const carried = signal<(Slot & { id: string }) | null>(null);
/** Where it would go. */
const goal = signal<{ id: string; slot?: Slot; at: 'before' | 'into' | 'after' } | null>(null);
/** Properties for a tab that sublayers can be dragged from, and dropped on or next to. */
const dragging = (node: LayerNode, slot?: Slot) => ({
  draggable: !!slot && isEditable(slot.parent),
  onDragStart: (e: DragEvent) => {
    e.stopPropagation();
    e.dataTransfer!.setData('text/plain', shortPath(node.id));
    e.dataTransfer!.effectAllowed = 'move';
    carried.value = { ...slot!, id: node.id };
  },
  onDragEnd: () => { carried.value = goal.value = null; },
  onDragOver: (e: DragEvent) => {
    const from = carried.value;
    if (!from) return;
    const { top, height } = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const y = (e.clientY - top) / height;
    // Next to the root layer there is no place.
    const at = slot && y < 0.3 ? 'before' : slot && y > 0.7 ? 'after' : 'into';
    const to = at === 'into' ? node.id : slot!.parent;
    // Not below itself, and not where it is.
    const has = (l: LayerNode, id: string): boolean => l.id === id || l.children.some((c) => has(c, id));
    const find = (list: LayerNode[]): LayerNode | undefined => {
      for (const l of list) {
        const hit = l.id === from.id ? l : find(l.children);
        if (hit) return hit;
      }
    };
    const own = find(layers.value!.stack);
    goal.value = !own || has(own, to) || !isEditable(to) || (at === 'into' && from.parent === to) ? null : { id: node.id, slot, at };
    if (goal.value) e.preventDefault();
  },
  onDragLeave: () => { goal.value = null; },
  onDrop: (e: DragEvent) => {
    const from = carried.value, to = goal.value;
    carried.value = goal.value = null;
    if (!from || !to) return;
    e.preventDefault();
    void edit({ kind: 'moveSublayer', layer: from.parent, index: from.index,
      ...to.at === 'into' ? { to: node.id, at: 0 } : { to: slot!.parent, at: slot!.index + (to.at === 'after' ? 1 : 0) } });
  },
  'data-over': goal.value?.id === node.id && goal.value.slot?.parent === slot?.parent ? goal.value.at : undefined,
});

/** Goes to a layer. On the one already shown, goes from its prims to itself. */
const show = (id: string | null) =>
  void (layer.value === id && nextLayer.value === id ? selectRow(null) : focusLayer(id));

/** @param slot where it is a sublayer, if that is in the layer stack. */
function LayerTab({ node, depth, isRoot, slot }: { node: LayerNode; depth: number; isRoot?: boolean; slot?: Slot }) {
  const closed = isFolded(node.id);
  const active = nextLayer.value === node.id;
  const unused = node.missing || node.muted;
  const shifted = (node.offset ?? 0) !== 0 || (node.scale ?? 1) !== 1;
  return (
    <>
      <div class={`tab ${active ? 'active' : ''} ${node.muted ? 'muted' : ''} ${node.missing ? 'gone' : ''}`}
        {...dragging(node, slot)}
        style={{ '--depth': depth, '--layer': layerColors.value.get(node.id) }} onContextMenu={(e) => openMenu(e, node, isRoot, slot)}>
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
      {!closed && node.children.map((c, index) => <LayerTab key={c.id} node={c} depth={depth + 1}
        slot={isRoot || slot || node.anonymous ? { parent: node.id, index } : undefined} />)}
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
  if (!all) return <nav class="rail" aria-label="Layers" />;
  const [session, root] = all.stack;
  const shown = new Set<string>();
  const note = (n: LayerNode) => { shown.add(n.id); n.children.forEach(note); };
  all.stack.forEach(note);
  const lost = missing.value.filter((m) => !shown.has(m));
  // Muted layers drop out of the stage, so list them to be able to bring them back.
  const muted = all.mutedIds.filter((id) => !shown.has(id) && !all.others.some((l) => l.id === id));
  return (
    <nav class="rail" aria-label="Layers"><Scroll onContextMenu={(e) => openMenu(e)} onClick={(e) => {
      // Only the space below the list. The gaps in it are too easy to hit.
      const { currentTarget: box, target } = e, list = box.firstElementChild!;
      if ((target === box || target === list) && e.clientY > list.lastElementChild!.getBoundingClientRect().bottom) show(null);
    }}>
      <button class={`tab composed ${nextLayer.value === null ? 'active' : ''}`} onClick={() => show(null)}>
        <Icon name="stack" />
        <span class="tab-name">Composed scene</span>
      </button>
      <h2 title="Opinions in a layer win over those in the layers below it">Layer stack <small>strongest on top</small></h2>
      <LayerTab key={session.id} node={session} depth={0} />
      <LayerTab key={root.id} node={root} depth={0} isRoot />
      <div class="add"><button class="button" aria-label="Add a layer" onClick={() => { layering.value = { parent: root.id, index: 0 }; }}>Add…</button></div>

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
    </Scroll></nav>
  );
}

function whereabouts(id: string) {
  const mount = target.value?.source.mount;
  const dir = id.slice(0, id.lastIndexOf('/')) || '/';
  if (!mount || id.startsWith(mount + '/')) return shortPath(dir);
  return target.value?.source.kind === 'folder' ? `outside of ${mount.slice(1)}: ${dir}` : dir;
}
