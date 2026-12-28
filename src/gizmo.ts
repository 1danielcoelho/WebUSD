// The tools that move, rotate and scale the selected prim.
import { computed, effect, signal, untracked } from '@preact/signals';
import { camera, phase, playing, revision, say, selected, time, viewport } from './app';
import { usd } from './core/client';
import type { GizmoInfo, TransformTool } from './core/types';
import { Gesture } from './edits';

export type Tool = 'select' | TransformTool;

const TOOLS: Tool[] = ['select', 'move', 'rotate', 'scale'];
const saved = localStorage.getItem('tool') as Tool;
export const tool = signal<Tool>(TOOLS.includes(saved) ? saved : 'move');
/** Whether the tools use the axes of the prim instead of those of the scene. */
export const localAxes = signal(localStorage.getItem('localAxes') === 'true');

const info = signal<GizmoInfo | null>(null);
/** Why the selected prim cannot be moved. */
export const locked = computed(() => info.value?.locked);

export function setTool(to: Tool) {
  tool.value = to;
  localStorage.setItem('tool', to);
  if (to !== 'select' && locked.value) say(locked.value);
}
export function setLocalAxes(on: boolean) {
  localAxes.value = on;
  localStorage.setItem('localAxes', String(on));
}

let gesture: Gesture | null = null;
/** What the gesture is about, even if the selection changes meanwhile. */
let about = { prim: '', time: NaN };

export function drag(what: TransformTool, by: number[], step: number) {
  if (!gesture) {
    gesture = new Gesture(true);
    about = { prim: selected.value!, time: time.value };
  }
  gesture.update({ kind: 'transform', layer: null, ...about, tool: what, by, step });
}
export async function drop(cancelled: boolean) {
  const last = gesture;
  gesture = null;
  try {
    if (cancelled) await last?.cancel();
    else {
      const result = await last?.end();
      if (result?.error) say(result.error, undefined, 'warning');
    }
  } finally {
    viewport.endDrag();
    await place();
  }
}

/** Puts the handles where the selected prim is now. */
async function place() {
  const prim = selected.value;
  // They would always be behind while the scene plays.
  const next = prim && phase.value === 'ready' && !playing.value ? await usd.gizmoInfo(prim, time.value) : null;
  if (prim !== selected.value || viewport.isDragging) return;
  info.value = next;
  viewport.setGizmo(next);
}

/** Starts to keep the handles up to date. */
export function start() {
  effect(() => { viewport.setTool(tool.value === 'select' ? null : tool.value); });
  effect(() => { viewport.setLocalAxes(localAxes.value); });
  effect(() => {
    void [selected.value, revision.value, time.value, playing.value, phase.value, camera.value];
    untracked(() => place().catch(console.error));
  });
}
