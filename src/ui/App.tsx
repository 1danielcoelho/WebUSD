import { useSignal } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import {
  camera, cameras, choice, choose, createViewport, diagnostics, fileName, giveFolder, grid,
  hasLights, layer, layerNames, missing, missingTextures, notice, open, openSample, phase, plainMaterials, playing, progress,
  purposes, sceneLights, selected, setCamera, setGrid, setPurpose, setSceneLights, setTime, shortPath, stage,
  target, time, togglePlay, unsupported, viewport,
} from '../app';
import * as intake from '../files/intake';
import { Icon } from './icons';
import { Inspector } from './Inspector';
import { LayerRail } from './LayerRail';
import { LayerText } from './LayerText';
import { PrimTree } from './PrimTree';

/** A button with a panel below it. Closes on a click outside or on Escape. */
function Menu({ label, children }: { label: ComponentChildren; children: ComponentChildren }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node))
        ref.current?.removeAttribute('open');
    };
    addEventListener('pointerdown', close);
    addEventListener('keydown', close);
    return () => { removeEventListener('pointerdown', close); removeEventListener('keydown', close); };
  }, []);
  return (
    <details class="menu" ref={ref}>
      <summary>{label}</summary>
      <div class="menu-panel" onClick={(e) => {
        if ((e.target as Element).closest('button')) ref.current?.removeAttribute('open');
      }}>{children}</div>
    </details>
  );
}

const Check = ({ label, value, set }: { label: string; value: boolean; set: (on: boolean) => void }) => (
  <label class="check"><input type="checkbox" checked={value}
    onChange={(e) => set(e.currentTarget.checked)} />{label}</label>
);

function TopBar() {
  const issues = diagnostics.value.length + unsupported.value.length +
    missingTextures.value.length + plainMaterials.value.length;
  return (
    <header class="top">
      <Menu label="File">
        <button onClick={() => void open(intake.askForFile)}>Open file… <kbd>Ctrl O</kbd></button>
        <button onClick={() => void open(intake.askForFolder)}>Open folder…</button>
        <button onClick={() => void openSample()}>Open the sample scene</button>
      </Menu>
      <Menu label="View">
        <Check label="Grid" value={grid.value} set={setGrid} />
        <Check label="Lights of the scene" value={sceneLights.value && hasLights.value} set={setSceneLights} />
        <hr />
        {(['render', 'proxy', 'guide'] as const).map((p) => (
          <Check key={p} label={`Purpose: ${p}`} value={purposes.value.has(p)}
            set={(on) => setPurpose(p, on)} />))}
        <hr />
        <button onClick={() => viewport.frame(selected.value)}>Frame selection <kbd>F</kbd></button>
        <button onClick={() => viewport.frame(null)}>Frame everything <kbd>A</kbd></button>
      </Menu>
      <strong class="file" title={target.value?.root}>{fileName.value || 'WebUSD'}</strong>
      {progress.value && <span class="progress" role="status">{progress.value}</span>}
      <span class="space" />
      {issues > 0 && <Menu label={<><Icon name="warning" /> {issues} {issues === 1 ? 'note' : 'notes'}</>}>
        <ul class="issues">
          {missingTextures.value.map((f) => <li key={f}><b>Texture not found</b>{shortPath(f)}</li>)}
          {plainMaterials.value.map((m) => <li key={m}><b>Drawn in grey: no UsdPreviewSurface</b>{m}</li>)}
          {unsupported.value.map((u) => <li key={u.path}><b>Not drawn: {u.type}</b>{u.path}</li>)}
          {diagnostics.value.map((d, i) => <li key={i}><b>USD {d.level}</b>{d.text}</li>)}
        </ul>
      </Menu>}
    </header>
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
    <dialog class="choice" ref={(d) => { if (d && !d.open) d.showModal(); }} onClose={close}
      onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <h2>Which file is the scene?</h2>
      <div class="choices">
        {from.scenes.map((s) => {
          const at = s.lastIndexOf('/') + 1;
          return <button key={s} onClick={() => choose(s)}><small>{s.slice(0, at)}</small>{s.slice(at)}</button>;
        })}
      </div>
    </dialog>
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

/** A thin strip between two columns that drags the width of one of them. */
function Splitter({ name, sign }: { name: string; sign: 1 | -1 }) {
  return <div class="splitter" onPointerDown={(e) => {
    const el = e.currentTarget, app = el.parentElement!, from = e.clientX;
    const width = parseFloat(getComputedStyle(app).getPropertyValue(name));
    el.setPointerCapture(e.pointerId);
    el.onpointermove = (m) => app.style.setProperty(name,
      `${Math.min(Math.max(width + sign * (m.clientX - from), 150), 640)}px`);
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
      if (e.dataTransfer && isFile(e)) void open(() => intake.openDrop(e.dataTransfer!));
    });
    addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'o') {
        e.preventDefault();
        void open(intake.askForFile);
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if ((e.target as Element).closest('input, select, textarea, button, summary, dialog')) return;
      if (e.key === 'f') viewport.frame(selected.value);
      else if (e.key === 'a') viewport.frame(null);
      else if (e.key === ' ') { e.preventDefault(); togglePlay(); }
    });
  }, []);

  const ready = phase.value === 'ready';
  return (
    <div class={`app ${ready ? 'ready' : ''}`}>
      <TopBar />
      {ready && <><LayerRail /><Splitter name="--rail" sign={1} />
        <PrimTree /><Splitter name="--tree" sign={1} /></>}
      <main>
        <Banner />
        <div class="view">
          <div class="canvas" ref={host} />
          {ready && <div class="overlay">
            {layer.value && <div class="switch" role="group" aria-label="Show as">
              <button aria-pressed={!asText.value} onClick={() => { asText.value = false; }}>3D</button>
              <button aria-pressed={asText.value} onClick={() => { asText.value = true; }}>Text</button>
            </div>}
            {layer.value && !asText.value && <span class="badge">
              Faded: not touched by {layerNames.value.get(layer.value)}</span>}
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
        </div>
        {ready && <Timeline />}
      </main>
      {ready && <><Splitter name="--info" sign={-1} /><Inspector /></>}
      <SceneChoice />
      {dragging.value && <div class="drop">Drop to open</div>}
    </div>
  );
}
