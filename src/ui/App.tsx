import { useSignal } from '@preact/signals';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import {
  arriving, dressing, camera, cameras, canReload, choice, choose, createViewport, fileName, frustums, giveFolder, grid,
  hasLights, layer, layers, loading, missing, notice, open, openSample, phase, playing, progress,
  purposes, reload, sceneLights, selected, setCamera, setFrustums, setGrid, setPurpose, setSceneLights, setTime, shortPath, stage,
  stepOut, stop, target, targetFollows, time, toast, togglePlay, viewport, working,
} from '../app';
import { redo, runFile, setTargetFollows, undo } from '../edits';
import * as intake from '../files/intake';
import { drawer, toggleDrawer } from '../log';
import { save, unsaved } from '../saving';
import { remove, startRename } from '../prims';
import { AddDialogs } from './AddPrim';
import { Drawer } from './Drawer';
import { Help, help } from './Help';
import { Icon } from './icons';
import { Inspector } from './Inspector';
import { LayerRail } from './LayerRail';
import { LayerText } from './LayerText';
import { Dialog, Menu } from './Popups';
import { PrimTree } from './PrimTree';
import { LeaveDialog, SaveDialog } from './Save';
import { Tools, toolKey } from './Tools';

const Check = ({ label, value, set }: { label: string; value: boolean; set: (on: boolean) => void }) => (
  <label class="check"><input type="checkbox" checked={value}
    onChange={(e) => set(e.currentTarget.checked)} />{label}</label>
);

/** "Set radius" as the end of "Undo: set radius". */
const step = (label?: string) => label ? `: ${label[0].toLowerCase()}${label.slice(1)}` : '';

function TopBar() {
  const n = unsaved.value.length;
  const folder = target.value ? shortPath(target.value.root).slice(0, -fileName.value.length) : '';
  return (
    <header class="top">
      <div class="menus"><Menu label="File">
        <button onClick={() => void open(intake.askForFile)}>Open file… <kbd>Ctrl O</kbd></button>
        <button onClick={() => void open(intake.askForFolder)}>Open folder…</button>
        <button onClick={() => void openSample()}>Open the sample scene</button>
        <hr />
        <button disabled={!canReload.value || phase.value !== 'ready'} onClick={() => void reload()}
          title={target.value && !canReload.value ? 'This browser cannot read the files again. Open them once more instead.' : undefined}>
          {target.value?.source.kind === 'url' ? 'Reload' : 'Reload from disk'}</button>
        <button disabled={!n} onClick={() => void save()}>Save changed layers… <kbd>Ctrl S</kbd></button>
      </Menu>
      <Menu label="Edit">
        <button disabled={!layers.value?.undo} onClick={undo}>Undo{step(layers.value?.undo)} <kbd>Ctrl Z</kbd></button>
        <button disabled={!layers.value?.redo} onClick={redo}>Redo{step(layers.value?.redo)} <kbd>Ctrl Y</kbd></button>
      </Menu>
      <Menu label="View">
        <Check label="Grid" value={grid.value} set={setGrid} />
        <Check label="Cameras" value={frustums.value} set={setFrustums} />
        <Check label="Lights of the scene" value={sceneLights.value && hasLights.value} set={setSceneLights} />
        <hr />
        {(['render', 'proxy', 'guide'] as const).map((p) => (
          <Check key={p} label={`Purpose: ${p}`} value={purposes.value.has(p)}
            set={(on) => setPurpose(p, on)} />))}
        <hr />
        <button onClick={() => viewport.frame(selected.value)}>Frame selection <kbd>F</kbd></button>
        <button onClick={() => viewport.frame(null)}>Frame everything <kbd>A</kbd></button>
        <hr />
        <Check label="Console" value={drawer.value === 'console'} set={() => toggleDrawer('console')} />
        <Check label="History" value={drawer.value === 'history'} set={() => toggleDrawer('history')} />
      </Menu>
      <Menu label="Options">
        <Check label="Always send edits to the selected layer" value={targetFollows.value} set={setTargetFollows} />
      </Menu>
      <Menu label="Help">
        <button onClick={() => { help.value = 'controls'; }}>Controls… <kbd>?</kbd></button>
        <button onClick={() => { help.value = 'about'; }}>About…</button>
      </Menu></div>
      <p class="title" title={target.value ? shortPath(target.value.root) : undefined}>
        {fileName.value ? <><small>{folder}</small><strong class="file">{fileName.value}</strong></> : 'WebUSD'}
      </p>
      <div class="status">
      {n > 0 && <button class="primary save" title={unsaved.value.map(shortPath).join('\n')}
        onClick={() => void save()}>Save {n === 1 ? '1 layer' : `${n} layers`}</button>}
      <Progress />
      </div>
    </header>
  );
}

function Progress() {
  const rest = loading.value, geometry = arriving.value;
  if (progress.value) return <span class="progress" role="status">{progress.value}</span>;
  if (!rest && !geometry) return dressing.value ? <span class="progress" role="status">Preparing materials</span> : null;
  const count = (n: number) => n.toLocaleString();
  // The next payloads wait for the geometry of the ones before.
  const much = geometry && geometry.total > 200;
  return (
    <span class="progress" role="status">
      {rest && !much ? `Loading payloads, ${count(rest.done)} of ${count(rest.done + rest.left)}`
        : `Loading geometry, ${count(geometry!.done)} of ${count(geometry!.total)}`}
      {rest && <button title="Leave out what is not loaded yet" onClick={() => void stop()}>Stop</button>}
    </span>
  );
}

function Banner() {
  if (notice.value) return (
    <div class="banner" role="alert">
      <span>{notice.value}</span>
      <button class="icon-button" aria-label="Dismiss" onClick={() => { notice.value = null; }}><Icon name="close" /></button>
    </div>
  );
  const n = missing.value.length;
  if (phase.value !== 'ready' || !n) return null;
  const files = n === 1 ? 'file that' : 'files that';
  const { source, file } = target.value!;
  if (file && intake.canUseFolders) return (
    <div class="banner">
      <span>This scene uses {n} other {files} the browser cannot reach yet.
        Choose the folder that holds the whole project.</span>
      <button class="primary" onClick={() => void giveFolder()}>Choose folder…</button>
    </div>
  );
  const outside = missing.value.filter((m) => !m.startsWith(source.mount + '/')).length;
  return (
    <div class="banner">
      <span>{n} {files} this scene uses could not be found{outside > 0 && source.kind === 'folder'
        ? `, ${outside} of them outside of the folder you opened. Opening a folder further up may help`
        : ''}. They are listed under the layers.</span>
      {source.kind !== 'url' &&
        <button onClick={() => void open(intake.askForFolder)}>Open folder…</button>}
    </div>
  );
}

function Toast() {
  const now = toast.value;
  useEffect(() => {
    if (!now) return;
    const timer = setTimeout(() => { if (toast.value === now) toast.value = null; }, now.action ? 12000 : 5000);
    return () => clearTimeout(timer);
  }, [now]);
  if (!now) return null;
  return (
    <div class="toast" role="status">
      <span>{now.text}</span>
      {now.action && <button onClick={() => { toast.value = null; now.action!.run(); }}>{now.action.label}</button>}
      <button class="icon-button" aria-label="Dismiss" onClick={() => { toast.value = null; }}><Icon name="close" /></button>
    </div>
  );
}

function Welcome() {
  const list = useSignal<intake.Recent[]>([]);
  useEffect(() => { void intake.recents().then((r) => { list.value = r; }); }, []);
  if (phase.value !== 'empty') return null;
  return (
    <div class="welcome">
      <h1>Drop a USD file or folder here</h1>
      <p>A folder is best when a scene is spread over several files.
        Everything stays on your computer.</p>
      <div class="actions">
        <button class="primary" onClick={() => void open(intake.askForFolder)}>Open folder…</button>
        <button onClick={() => void open(intake.askForFile)}>Open file…</button>
        <button onClick={() => void openSample()}>Sample scene</button>
      </div>
      {list.value.length > 0 && <section>
        <h2>Recent</h2>
        {list.value.map((r, i) => (
          <button key={i} class="recent" onClick={() => void open(() => intake.openRecent(r))}>
            {r.name}<small>{r.folder ? `${r.folder.name}/${r.path}` : 'single file'}</small>
          </button>
        ))}
      </section>}
      {!intake.canUseFolders && <p class="note">This works better in Chrome or Edge. Here, folders
        are read as a whole and have to be opened again each time.</p>}
    </div>
  );
}

function SceneChoice() {
  const from = choice.value;
  if (!from) return null;
  const close = () => { choice.value = null; };
  return (
    <Dialog title="Which file is the scene?" close={close}>
      <div class="choices">
        {from.scenes.map((s) => {
          const at = s.lastIndexOf('/') + 1;
          return <button key={s} onClick={() => choose(s)}><small>{s.slice(0, at)}</small>{s.slice(at)}</button>;
        })}
      </div>
    </Dialog>
  );
}

function Timeline() {
  const info = stage.value;
  if (!info?.hasTime || info.end <= info.start) return null;
  return (
    <div class="timeline">
      <button class="icon-button" aria-label={playing.value ? 'Pause' : 'Play'} onClick={togglePlay}>
        <Icon name={playing.value ? 'pause' : 'play'} /></button>
      <span>{info.start}</span>
      <input type="range" aria-label="Time" min={info.start} max={info.end} step={1} value={time.value}
        onInput={(e) => { playing.value = false; void setTime(e.currentTarget.valueAsNumber); }} />
      <span>{info.end}</span>
      <input class="now" type="number" aria-label="Current time" step="any"
        value={Math.round(time.value * 100) / 100}
        onChange={(e) => { playing.value = false; void setTime(e.currentTarget.valueAsNumber || 0); }} />
    </div>
  );
}

/** A thin strip that drags the width of the column to its left. */
function Splitter({ name }: { name: string }) {
  return <div class="splitter" onPointerDown={(e) => {
    const el = e.currentTarget, app = el.parentElement!, from = e.clientX;
    const width = (el.previousElementSibling as HTMLElement).offsetWidth;
    el.setPointerCapture(e.pointerId);
    el.onpointermove = (m) => app.style.setProperty(name,
      `${Math.min(Math.max(width + m.clientX - from, 150), innerWidth * 0.8)}px`);
    el.onlostpointercapture = () => { el.onpointermove = null; };
  }} />;
}

export function App() {
  const host = useRef<HTMLDivElement>(null);
  const dragging = useSignal(false);
  const asText = useSignal(false);

  // Before the first paint, so that no click can come earlier.
  useLayoutEffect(() => createViewport(host.current!), []);

  useEffect(() => {
    const url = new URLSearchParams(location.search).get('url');
    if (url) void open(async () => intake.openUrl(url));

    let depth = 0;
    const isFile = (e: DragEvent) => e.dataTransfer?.types.includes('Files');
    addEventListener('dragenter', (e) => { if (isFile(e)) { ++depth; dragging.value = true; } });
    addEventListener('dragleave', (e) => { if (isFile(e) && --depth <= 0) { depth = 0; dragging.value = false; } });
    addEventListener('dragover', (e) => e.preventDefault());
    addEventListener('drop', (e) => {
      e.preventDefault();
      depth = 0;
      dragging.value = false;
      if (!e.dataTransfer || !isFile(e)) return;
      const [first] = e.dataTransfer.files;
      if (first?.name.endsWith('.py') && phase.value === 'ready') void runFile(first);
      else void open(() => intake.openDrop(e.dataTransfer!));
    });
    addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'o') {
        e.preventDefault();
        void open(intake.askForFile);
      }
      const field = document.querySelector<HTMLInputElement>('.search input');
      // The browser would only find the rows in view. Leave it the text of a layer.
      if ((e.ctrlKey || e.metaKey) && e.key === 'f' && field && !document.querySelector('.layer-text')) {
        e.preventDefault();
        field.select();
      }
      const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
      const key = e.key.toLowerCase();
      if (mod && key === 's') {
        e.preventDefault();
        if (!document.querySelector('dialog[open]')) void save();
      }
      // Fields and dialogs have their own undo.
      if (mod && (key === 'z' || key === 'y') && !(e.target as Element).closest('input, textarea, dialog')) {
        e.preventDefault();
        if (key === 'y' || e.shiftKey) redo();
        else undo();
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if ((e.target as Element).closest('input, select, textarea, dialog')) return;
      const popup = document.querySelector('dialog[open], .menu[open], .context');
      if (e.key === 'Escape' && viewport.cancelDrag()) return;
      if (e.key === 'Escape' && !popup) stepOut();
      else if (e.key === '?') help.value = 'controls';
      else if (e.key === 'f') viewport.frame(selected.value);
      else if (e.key === 'a') viewport.frame(null);
      // The key above Tab, whatever is printed on it.
      else if (e.code === 'Backquote') { e.preventDefault(); toggleDrawer('console'); }
      else if (e.key === 'F2') startRename();
      else if (e.key === 'Delete' && !popup) remove();
      else if (toolKey(e.key)) return;
      // On a button, the space bar presses it.
      else if (e.key === ' ' && !(e.target as Element).closest('button, summary')) { e.preventDefault(); togglePlay(); }
    });
  }, []);

  const ready = phase.value === 'ready';
  useEffect(() => { document.title = fileName.value ? `${fileName.value} – WebUSD` : 'WebUSD'; }, [fileName.value]);
  return (
    <div class={`app ${ready ? 'ready' : ''}`} aria-busy={working.value > 0}>
      <TopBar />
      {ready && <><LayerRail /><Splitter name="--rail" /><PrimTree /><Splitter name="--tree" />
        <Inspector /><Splitter name="--info" /></>}
      <main>
        <Banner />
        <div class="view">
          <div class="canvas" ref={host} />
          {ready && <div class="overlay">
            {layer.value && <div class="switch" role="group" aria-label="Show as">
              <button aria-pressed={!asText.value} onClick={() => { asText.value = false; }}>3D</button>
              <button aria-pressed={asText.value} onClick={() => { asText.value = true; }}>Text</button>
            </div>}
            {!(layer.value && asText.value) && <Tools />}
            <span class="space" />
            {cameras.value.length > 0 && !(layer.value && asText.value) &&
              <select aria-label="Camera" value={camera.value ?? ''}
                onChange={(e) => setCamera(e.currentTarget.value || null)}>
                <option value="">Free camera</option>
                {cameras.value.map((c) => <option key={c} value={c}>{c.split('/').at(-1)}</option>)}
              </select>}
          </div>}
          {ready && layer.value && asText.value && <LayerText id={layer.value} />}
          <Welcome />
          <Toast />
        </div>
        {ready && <Timeline />}
      </main>
      <Drawer />
      <SceneChoice />
      <AddDialogs />
      <Help />
      <SaveDialog />
      <LeaveDialog />
      {dragging.value && <div class="drop">Drop to open</div>}
    </div>
  );
}
