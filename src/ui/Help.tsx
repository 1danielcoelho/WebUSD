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
        <div><dt>Licenses</dt><dd>{['OpenUSD', 'oneTBB', 'three', 'preact'].map((name) => (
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
          <Key on={['Right drag']}>Pan. Also Shift or Ctrl + left drag</Key>
          <Key on={['Wheel']}>Zoom. Also middle drag</Key>
          <Key on={['Click']}>Select a prim, or nothing on empty space</Key>
          <Key on={['F']}>Frame the selection</Key>
          <Key on={['A']}>Frame everything</Key>
          <Key on={['Space']}>Play or pause</Key>
        </Group>
        <Group name="Layers">
          <Key on={['Click']}>Show only what that layer authors</Key>
          <Key on={['Click empty space']}>Back to the composed scene</Key>
        </Group>
        <Group name="Hierarchy">
          <Key on={['Double click']}>Fold or unfold</Key>
          <Key on={['Right click']}>Expand all, collapse all and more</Key>
          <Key on={['Click empty space']}>Select the layer instead of a prim</Key>
          <Key on={['↑', '↓', '←', '→']}>Move, fold and unfold</Key>
          <Key on={['Ctrl F']}>Search</Key>
          <Key on={['Enter', 'Shift Enter']}>Next or previous match, while searching</Key>
        </Group>
        <Group name="Editing">
          <Key on={['Pencil']}>The layer that your edits go to. Click another one to change it</Key>
          <Key on={['Drag a number']}>Change it. Shift for faster, Alt for finer</Key>
          <Key on={['Click a value']}>Type a new one, then Enter. Esc cancels</Key>
        </Group>
        <Group name="Anywhere">
          <Key on={['Ctrl O']}>Open a file</Key>
          <Key on={['Ctrl S']}>Save the changed layers</Key>
          <Key on={['Ctrl Z', 'Ctrl Y']}>Undo, redo</Key>
          <Key on={['Esc']}>Deselect the prim, then the layer</Key>
          <Key on={['?']}>Show this list</Key>
        </Group>
      </div>
      <form method="dialog"><button class="primary">Close</button></form>
    </Dialog>
  );
}

export const Help = () =>
  help.value === 'about' ? <About /> : help.value === 'controls' ? <Controls /> : null;
