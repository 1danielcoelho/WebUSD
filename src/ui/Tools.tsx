// The tools above the 3D view.
import type { ComponentChildren } from 'preact';
import { selected } from '../app';
import { localAxes, locked, setLocalAxes, setTool, tool, type Tool } from '../gizmo';
import { Icon, type IconName } from './icons';

const TOOLS: [Tool, IconName, string, string][] = [
  ['select', 'pointer', 'Select', 'Q'], ['move', 'move', 'Move', 'W'],
  ['rotate', 'rotate', 'Rotate', 'E'], ['scale', 'scale', 'Scale', 'R']];

function Button({ label, pressed, press, children }: {
  label: string; pressed: boolean; press: () => void; children: ComponentChildren;
}) {
  return <button aria-pressed={pressed} aria-label={label} title={label} onClick={press}>{children}</button>;
}

export function Tools() {
  const why = selected.value && locked.value;
  return <>
    <div class={`switch tools ${why ? 'off' : ''}`} role="group" aria-label="Tool" title={why || undefined}>
      {TOOLS.map(([id, icon, name, key]) => (
        <Button key={id} label={why && id !== 'select' ? why : `${name} (${key})`} pressed={tool.value === id}
          press={() => setTool(id)}><Icon name={icon} /></Button>))}
    </div>
    <div class="switch tools" role="group" aria-label="Axes">
      <Button label="Along the axes of the scene (X)" pressed={!localAxes.value} press={() => setLocalAxes(false)}>
        <Icon name="world" /></Button>
      <Button label="Along the axes of the prim (X)" pressed={localAxes.value} press={() => setLocalAxes(true)}>
        <Icon name="mesh" /></Button>
    </div>
  </>;
}

/** Handles the keys of the tools. False if it is none of them. */
export function toolKey(key: string): boolean {
  const hit = TOOLS.find(([, , , k]) => k.toLowerCase() === key);
  if (hit) setTool(hit[0]);
  else if (key === 'x') setLocalAxes(!localAxes.value);
  else return false;
  return true;
}
