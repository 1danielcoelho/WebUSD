import { signal, useSignal } from '@preact/signals';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import {
  camera, cameras, canReload, choice, choose, createViewport, fileName, flying, frustums, giveFolder, grid,
  hasLights, interpolate, layer, layers, loadPayloads, materialPurpose, missing, notice, open, opening, openSample, phase, playing,
  purposes, reload, renderContext, renderContexts, sceneLights, selected, setAsText, setCamera, setFrustums, setGrid, setInterpolate, setLoaded,
  setLoadPayloads, setMaterialView, setPurpose, setSceneLights, setTime, shortPath, stage, stepOut, target, targetFollows, textShown, time, toast, togglePlay, viewport, working,
} from '../app';
import { reading } from '../core/client';
import { redo, runFile, setTargetFollows, undo } from '../edits';
import * as intake from '../files/intake';
import { drawer, toggleDrawer } from '../log';
import { exportScene, save, unsaved } from '../saving';
import { copy, cut, duplicate, paste, pasteFromMenu, remove, selectedPrim, startRename, toggleVisible } from '../prims';
import { AddDialogs } from './AddPrim';
import { AddDataDialogs } from './AddData';
import { LayerDialogs } from './AddLayer';
import { CheckDialog, checking } from './Check';
import { Drawer } from './Drawer';
import { Help, help } from './Help';
import { Icon } from './icons';
import { Inspector } from './Inspector';
import { LayerRail } from './LayerRail';
import { LayerText, TextButtons } from './LayerText';
import { Dialog, Entry, Menu, ShownMenu, SubMenu } from './Popups';
import { PrimTree } from './PrimTree';
import { LeaveDialog, SaveDialog } from './Save';
import { SchemaDialog } from './SchemaDialog';
import { SendDialog } from './Send';
import { counting, StatisticsDialog } from './Statistics';
import { ShownTip } from './Tip';
import { Tools, toolKey } from './Tools';

const Check = ({ label, value, set, title, off }: { label: string; value: boolean; set: (on: boolean) => void; title?: string; off?: boolean }) => (
  <label class={`check ${off ? 'off' : ''}`} title={title}><input type="checkbox" checked={value} disabled={off}
    onChange={(e) => set(e.currentTarget.checked)} />{label}</label>
);

/** One of several choices, of which exactly one is on. */
const Radio = ({ group, label, on, pick, title, off }: { group: string; label: string; on: boolean; pick: () => void; title?: string; off?: boolean }) => (
  <label class={`check ${off ? 'off' : ''}`} title={title}><input type="radio" name={group} checked={on} disabled={off} onChange={pick} />{label}</label>
);
const MATERIAL_PURPOSES: [string, string, string][] = [
  ['preview', 'Preview', 'Materials that are bound for previews, where there are any. This is what usdview shows.'],
  ['full', 'Full', 'Materials that are bound for final renders, where there are any'],
  ['', 'All purposes', 'Only materials that are bound for all purposes']];
const CONTEXTS: Record<string, string> = { '': 'Universal', mtlx: 'mtlx (MaterialX)', arnold: 'arnold', ri: 'ri (RenderMan)' };

/** "Set radius" as the end of "Undo: set radius". */
const step = (label?: string) => label ? `: ${label[0].toLowerCase()}${label.slice(1)}` : '';

function TopBar() {
  const n = unsaved.value.length;
  const none = phase.value !== 'ready' && 'Open a scene first', noPrim = none || (!selectedPrim() && 'Select a prim first');
  const folder = target.value ? shortPath(target.value.root).slice(0, -fileName.value.length) : '';
  return (
    <header class="top">
      <div class="menus"><Menu label="File">
        <Entry run={() => void open(intake.newScene)}>New scene…</Entry>
        <Entry run={() => void open(intake.askForFile)} keys="Ctrl O">Open file…</Entry>
        <Entry run={() => void open(intake.askForFolder)}>Open folder…</Entry>
        <Entry run={() => void openSample()}>Open the sample scene</Entry>
        <hr />
        <Entry not={none || (!canReload.value && 'This browser cannot read the files again. Open them once more instead.')} run={() => void reload()}>
          {target.value?.source.kind === 'url' ? 'Reload' : 'Reload from disk'}</Entry>
        <Entry not={none || (!n && 'Nothing has changed since it was saved')} run={() => void save()} keys="Ctrl S">Save changed layers…</Entry>
        <Entry not={none} run={() => void exportScene()}
          title="Writes everything into one new file, without layers, references and variants">Export flattened…</Entry>
      </Menu>
      <Menu label="Edit">
        <Entry not={!layers.value?.undo && 'There is nothing to undo'} run={undo} keys="Ctrl Z">Undo{step(layers.value?.undo)}</Entry>
        <Entry not={!layers.value?.redo && 'There is nothing to redo'} run={redo} keys="Ctrl Y">Redo{step(layers.value?.redo)}</Entry>
        <hr />
        <Entry not={noPrim} run={() => void cut()} keys="Ctrl X">Cut</Entry>
        <Entry not={noPrim} run={() => void copy()} keys="Ctrl C">Copy</Entry>
        <Entry not={none} run={() => void pasteFromMenu()} keys="Ctrl V">Paste</Entry>
        <Entry not={noPrim} run={duplicate} keys="Ctrl D">Duplicate</Entry>
        <Entry not={noPrim} run={remove} keys="Del">Delete</Entry>
      </Menu>
      <Menu label="View">
        <Check label="Grid" value={grid.value} set={setGrid} />
        <Check label="Camera frustums" value={frustums.value} set={setFrustums} />
        <Check label="Lights of the scene" value={sceneLights.value && hasLights.value} set={setSceneLights}
          off={!hasLights.value} title={hasLights.value ? undefined : 'This scene has no lights'} />
        <hr />
        <SubMenu label="Geometry purpose" now={[...new Set(['default', ...purposes.value])].join(', ')}>
          <label class="check" title="What has no purpose is always shown"><input type="checkbox" checked disabled />Default</label>
          {(['render', 'proxy', 'guide'] as const).map((p) => (
            <Check key={p} label={p[0].toUpperCase() + p.slice(1)} value={purposes.value.has(p)} set={(on) => setPurpose(p, on)} />))}
        </SubMenu>
        <SubMenu label="Material purpose" now={MATERIAL_PURPOSES.find(([p]) => p === materialPurpose.value)?.[1].toLowerCase()}>
          {MATERIAL_PURPOSES.map(([p, label, title]) => <Radio key={p} group="material-purpose" label={label} title={title}
            on={materialPurpose.value === p} pick={() => setMaterialView(p, renderContext.value)} />)}
        </SubMenu>
        <SubMenu label="Render context" now={renderContext.value || 'universal'}>
          {[...new Set([...Object.keys(CONTEXTS), ...renderContexts.value])].map((c) => {
            const off = !!c && !renderContexts.value.includes(c);
            return <Radio key={c} group="render-context" label={CONTEXTS[c] ?? c} off={off}
              title={off ? 'No material in this scene has a surface for it' : c ? undefined : 'The surface that materials have for all renderers, or any other if there is none'}
              on={renderContext.value === c} pick={() => setMaterialView(materialPurpose.value, c)} />;
          })}
        </SubMenu>
        <hr />
        <Entry not={none || (!selected.value && 'Select a prim first')} run={() => viewport.frame(selected.value)} keys="F">Frame selection</Entry>
        <Entry not={none} run={() => viewport.frame(null)} keys="Ctrl A">Frame everything</Entry>
        <hr />
        <Entry not={none} run={() => void setLoaded('/', true)}>Load all payloads</Entry>
        <Entry not={none} run={() => void setLoaded('/', false)}>Unload all payloads</Entry>
        <hr />
        <Entry not={none} run={() => { counting.value = true; }}>Stage statistics…</Entry>
        <Entry not={none} run={() => { checking.value = true; }} title="Looks for mistakes, like usdchecker does">Check the stage…</Entry>
        <hr />
        <Check label="Console" value={drawer.value === 'console'} set={() => toggleDrawer('console')} />
        <Check label="History" value={drawer.value === 'history'} set={() => toggleDrawer('history')} />
      </Menu>
      <Menu label="Options">
        <Check label="Always send edits to the selected layer" value={targetFollows.value} set={setTargetFollows} />
        <hr />
        <Check label="Load payloads when opening a scene" value={loadPayloads.value} set={setLoadPayloads}
          title="Without them, large scenes open quickly, and you load what you need" />
        <Check label="Interpolate between keys" value={interpolate.value} set={(on) => void setInterpolate(on)}
          title="Values change linearly from one key to the next. Without this, each is held until the next key." />
      </Menu>
      <Menu label="Help">
        <Entry run={() => { help.value = 'controls'; }} keys="?">Controls…</Entry>
        <Entry run={() => { help.value = 'about'; }}>About…</Entry>
      </Menu></div>
      <p class="title" title={target.value ? shortPath(target.value.root) : undefined}>
        {fileName.value ? <><small>{folder}</small><strong class="file">{fileName.value}</strong></> : 'WebUSD'}
      </p>
      <div class="status">
      {n > 0 && <button class="primary save" title={unsaved.value.map(shortPath).join('\n')}
        onClick={() => void save()}>Save {n === 1 ? '1 layer' : `${n} layers`}</button>}
      </div>
    </header>
  );
}

/** What opening a scene is up to, in the middle of the empty view. */
function Opening() {
  if (!opening.value) return null;
  const files = reading.value;
  return (
    <div class="opening" role="status">
      <strong>{phase.value === 'empty' ? 'One moment' : `Opening ${fileName.value}`}</strong>
      <div class="bar" />
      <span>{opening.value}{phase.value === 'loading' && files > 0 && `, ${files.toLocaleString()} ${files === 1 ? 'file' : 'files'} so far`}</span>
    </div>
  );
}

/** Shown while the right mouse button is held. */
const Flying = () => flying.value === null ? null : (
  <div class="flying">
    <span><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> fly</span><span><kbd>Q</kbd><kbd>E</kbd> down, up</span>
    <span><kbd>Wheel</kbd> speed ×{+flying.value.toPrecision(2)}</span><span><kbd>Shift</kbd> faster</span></div>
);

/** The list of missing files that the user has seen enough of. */
const dismissed = signal<string[] | null>(null);

/** Lies over the view, so that nothing moves when it comes and goes. */
function Banner() {
  if (notice.value) return (
    <div class="banner" role="alert">
      <span>{notice.value}</span>
      <button class="icon-button" aria-label="Dismiss" onClick={() => { notice.value = null; }}><Icon name="close" /></button>
    </div>
  );
  const n = missing.value.length;
  if (phase.value !== 'ready' || !n || dismissed.value === missing.value) return null;
  const close = <button class="icon-button" aria-label="Dismiss" onClick={() => { dismissed.value = missing.value; }}><Icon name="close" /></button>;
  const files = n === 1 ? 'file that' : 'files that';
  const { source, file } = target.value!;
  if (file && intake.canUseFolders) return (
    <div class="banner">
      <span>This scene uses {n} other {files} the browser cannot reach yet.
        Choose the folder that holds the whole project.</span>
      <button class="primary" onClick={() => void giveFolder()}>Choose folder…</button>{close}
    </div>
  );
  const outside = missing.value.filter((m) => !m.startsWith(source.mount + '/')).length;
  return (
    <div class="banner">
      <span>{n} {files} this scene uses could not be found{outside > 0 && source.kind === 'folder'
        ? `, ${outside} of them outside of the folder you opened. Opening a folder further up may help`
        : ''}. They are listed under the layers.</span>
      {source.kind !== 'url' &&
        <button onClick={() => void open(intake.askForFolder)}>Open folder…</button>}{close}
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

/** Always there, also for scenes in which nothing moves. */
function Timeline() {
  if (!stage.value) return <div class="timeline" />;
  const info = stage.value?.hasTime && stage.value.end > stage.value.start ? stage.value : null;
  if (!info) return (
    <div class="timeline still" title="Nothing in this scene is animated">
      <button class="icon-button" aria-label="Play" disabled><Icon name="play" /></button>
      <span>–</span><input type="range" aria-label="Time" min={0} max={1} value={0} disabled /><span>–</span>
      <input class="now" type="number" aria-label="Current time" disabled />
    </div>
  );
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
    /** Whether keys and the clipboard are about the scene, and not about some text. */
    const isScene = (e: Event) => phase.value === 'ready' && !textShown.value && !String(getSelection()) &&
      !(e.target as Element).closest?.('input, select, textarea, dialog, .cm-editor, .console');
    let pasting = 0;
    addEventListener('paste', (e) => {
      if (!isScene(e)) return;
      clearTimeout(pasting);
      e.preventDefault();
      void paste(e.clipboardData?.getData('text/plain'));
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
      // Texts can be selected as a whole.
      if (mod && key === 'a' && !(e.target as Element).closest('input, textarea, dialog, .console') && !textShown.value) {
        e.preventDefault();
        viewport.frame(null);
      }
      // Fields and dialogs have their own undo.
      if (mod && (key === 'z' || key === 'y') && !(e.target as Element).closest('input, textarea, dialog, .cm-editor')) {
        e.preventDefault();
        if (key === 'y' || e.shiftKey) redo();
        else undo();
      }
      if (mod && !e.shiftKey && 'cxvd'.includes(key) && isScene(e)) {
        // Not every browser tells about a paste without a field. The event with the clipboard comes at once, if it does.
        if (key === 'v') pasting = window.setTimeout(() => void paste(), 150);
        else {
          e.preventDefault();
          if (e.repeat) return;
          if (key === 'c') void copy();
          else if (key === 'x') void cut();
          else duplicate();
        }
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if ((e.target as Element).closest('input, select, textarea, dialog, .cm-editor')) return;
      const popup = document.querySelector('dialog[open], .menu[open], .context');
      if (e.key === 'Escape' && viewport.cancelDrag()) return;
      if (e.key === 'Escape' && !popup) stepOut();
      else if (e.key === '?') help.value = 'controls';
      // The rest is about the 3D view.
      else if (textShown.value && e.key !== 'F2' && e.key !== 'Delete' && e.code !== 'Backquote') return;
      else if (e.key === 'f') viewport.frame(selected.value);
      else if (e.key === 'h') void toggleVisible();
      // The key above Tab, whatever is printed on it.
      else if (e.code === 'Backquote') { e.preventDefault(); toggleDrawer('console'); }
      else if (e.key === 'F2') startRename();
      else if (e.key === 'Delete' && !popup) remove();
      else if (toolKey(e.key)) return;
      // On a button, the space bar presses it.
      else if (e.key === ' ' && !(e.target as Element).closest('button, summary')) { e.preventDefault(); togglePlay(); }
    });
  }, []);

  const ready = phase.value === 'ready', empty = phase.value === 'empty';
  useEffect(() => { document.title = fileName.value ? `${fileName.value} – WebUSD` : 'WebUSD'; }, [fileName.value]);
  return (
    <div class={`app ${ready ? 'ready' : ''}`} aria-busy={working.value > 0} onContextMenu={(e) => {
      // The browser's menu is only of use where there is text.
      if (!(e.target as Element).closest('input, textarea, dialog, .cm-editor, .console')) e.preventDefault();
    }}>
      <TopBar />
      <LayerRail /><Splitter name="--rail" /><PrimTree /><Splitter name="--tree" />
      <Inspector /><Splitter name="--info" />
      <main>
        <div class="view">
          <div class="canvas" ref={host} />
          {!empty && <div class="overlay">
            <div class="switch" role="group" aria-label="Show as">
              <button aria-pressed={!textShown.value} onClick={() => setAsText(false)}>3D</button>
              <button aria-pressed={textShown.value} disabled={!layer.value} onClick={() => setAsText(true)}
                title={layer.value ? undefined : 'Only single layers have a text. Pick one on the left.'}>Text</button>
            </div>
            {textShown.value ? <TextButtons id={layer.value!} /> : <div class="tool-row"><Tools /></div>}
            <span class="space" />
            {cameras.value.length > 0 && !textShown.value &&
              <select aria-label="Camera" value={camera.value ?? ''}
                onChange={(e) => setCamera(e.currentTarget.value || null)}>
                <option value="">Free camera</option>
                {cameras.value.map((c) => <option key={c} value={c}>{c.split('/').at(-1)}</option>)}
              </select>}
          </div>}
          <Welcome />
          <Banner />
          <Opening />
          <Flying />
          <Toast />
        </div>
        <Timeline />
        {ready && textShown.value && <LayerText id={layer.value!} />}
      </main>
      <Drawer />
      <SceneChoice />
      <AddDialogs />
      <AddDataDialogs />
      <SchemaDialog />
      <LayerDialogs />
      <StatisticsDialog />
      <CheckDialog />
      <SendDialog />
      <ShownMenu />
      <ShownTip />
      <Help />
      <SaveDialog />
      <LeaveDialog />
      {dragging.value && <div class="drop">Drop to open</div>}
    </div>
  );
}
