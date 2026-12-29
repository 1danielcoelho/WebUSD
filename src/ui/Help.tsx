// The dialogs of the Help menu.
import { signal, useSignal } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { useEffect } from 'preact/hooks';
import { usd } from '../core/client';
import { Dialog } from './Popups';

export const help = signal<'about' | 'controls' | null>(null);
const close = () => { help.value = null; };

function About() {
  const version = useSignal('');
  useEffect(() => { void usd.version().then((v) => { version.value = v; }); }, []);
  return (
    <Dialog title="WebUSD" close={close}>
      <p>Opens USD scenes right in the browser and shows how they are put together:
        layers, prims, properties, and which layer each value comes from. Change them,
        and save the layers back to your disk.</p>
      <p>Nothing is uploaded. Your files stay on your computer, and are only changed when you save.</p>
      <dl class="fields">
        <div><dt>OpenUSD</dt><dd>{version.value}, compiled to WebAssembly</dd></div>
        <div><dt>3D view</dt><dd>three.js, an approximation of usdview</dd></div>
        <div><dt>Source</dt><dd><a href="https://github.com/1danielcoelho/WebUSD" target="_blank">GitHub</a></dd></div>
        <div><dt>Licenses</dt><dd>{['OpenUSD', 'oneTBB', 'Python', 'three', 'preact', 'CodeMirror'].map((name) => (
          <a key={name} href={`licenses/${name}.txt`} target="_blank">{name}</a>))}</dd></div>
      </dl>
      <form method="dialog"><button class="primary">Close</button></form>
    </Dialog>
  );
}

const Group = ({ name, children }: { name: string; children: ComponentChildren }) => (
  <section><h3>{name}</h3><dl>{children}</dl></section>
);
const Key = ({ on, children }: { on: string[]; children: ComponentChildren }) => (
  <div><dt>{on.map((k) => <kbd key={k}>{k}</kbd>)}</dt><dd>{children}</dd></div>
);

function Controls() {
  return (
    <Dialog title="Controls" close={close}>
      <div class="controls">
        <Group name="3D view">
          <Key on={['Left drag']}>Orbit</Key>
          <Key on={['Middle drag']}>Pan. Also Shift or Ctrl + left drag</Key>
          <Key on={['Wheel']}>Zoom</Key>
          <Key on={['Right drag']}>Look around</Key>
          <Key on={['W', 'A', 'S', 'D']}>Fly, while the right button is held</Key>
          <Key on={['Q', 'E']}>The same, down and up. The wheel sets the speed, Shift is faster</Key>
          <Key on={['Click']}>Select a prim, or nothing on empty space</Key>
          <Key on={['Q', 'W', 'E', 'R']}>Select only, move, rotate, scale</Key>
          <Key on={['X']}>Axes of the scene, or of the prim</Key>
          <Key on={['Ctrl']}>While moving things: in steps</Key>
          <Key on={['F']}>Frame the selection</Key>
          <Key on={['H']}>Hide the selection, or show it again</Key>
          <Key on={['Ctrl A']}>Frame everything</Key>
          <Key on={['Space']}>Play or pause</Key>
        </Group>
        <Group name="Anywhere">
          <Key on={['Ctrl O']}>Open a file</Key>
          <Key on={['Ctrl S']}>Save the changed layers</Key>
          <Key on={['Ctrl Z', 'Ctrl Y']}>Undo, redo</Key>
          <Key on={['Ctrl C', 'Ctrl X', 'Ctrl V']}>Copy, cut and paste a prim with everything below it</Key>
          <Key on={['Ctrl D']}>Duplicate the prim</Key>
          <Key on={['F2']}>Rename the prim</Key>
          <Key on={['Drag']}>In the hierarchy: move a prim below another one. In the layers: change which ones are stronger, or what they belong to</Key>
          <Key on={['Del']}>Delete the prim</Key>
          <Key on={['Esc']}>Stop moving a prim. Or deselect the prim, then the layer</Key>
          <Key on={['`']}>Open or close the console</Key>
          <Key on={['?']}>Show this list</Key>
        </Group>
        <Group name="Text of a layer">
          <Key on={['Ctrl Enter']}>Apply the changes to the layer</Key>
          <Key on={['Ctrl F']}>Find and replace</Key>
          <Key on={['Ctrl Z', 'Ctrl Y']}>Undo, redo what you typed</Key>
        </Group>
        <Group name="Console">
          <Key on={['Enter']}>Run what you typed, or go on with a block</Key>
          <Key on={['Shift Enter']}>Another line</Key>
          <Key on={['Ctrl Enter']}>Run it in any case</Key>
          <Key on={['Tab']}>Complete a name or a path</Key>
          <Key on={['↑', '↓']}>What you typed before</Key>
        </Group>
      </div>
      <form method="dialog"><button class="primary">Close</button></form>
    </Dialog>
  );
}

export const Help = () =>
  help.value === 'about' ? <About /> : help.value === 'controls' ? <Controls /> : null;
