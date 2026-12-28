// The dialogs that stand between unsaved changes and the user's files.
import { layerColors, leaving, shortPath } from '../app';
import { canWrite, download, plan, saveToDisk, unsaved } from '../saving';
import { Icon } from './icons';
import { Dialog } from './Popups';

const LayerName = ({ id }: { id: string }) => (
  <span class="layer-chip" style={{ '--layer': layerColors.value.get(id) }}><span class="chip" />{shortPath(id)}</span>
);

export function SaveDialog() {
  const now = plan.value;
  if (!now) return null;
  const close = () => { plan.value = null; };
  const n = now.layers.length;
  const files = n === 1 ? 'this file' : `these ${n} files`;
  const comments = now.layers.some((l) => l.comments);
  return (
    <Dialog title={canWrite.value ? 'Change the USD files on your disk?' : 'Download the changed layers?'} close={close}>
      {now.error && <p class="error" role="alert">{now.error}</p>}
      <p>{canWrite.value ? `Saving overwrites ${files}. There is no undo for that, so keep a copy if you need the old version.`
        : `This scene was not opened from a folder that the browser can write to, so you get ${files} as downloads.`}</p>
      <ul class="save-list">
        {now.layers.map((l) => <li key={l.id}>
          <LayerName id={l.id} />
          {l.changedOnDisk && <small class="error">Something else changed this file after you opened it. Saving would lose that.</small>}
          {l.comments && <small>Has # comments, which will be lost.</small>}
        </li>)}
      </ul>
      {now.layers.some((l) => l.text) && <p class="note">USD writes text layers in its own layout
        {comments ? ' and drops # comments' : ''}, so hand-made formatting changes.</p>}
      <div class="buttons">
        <button onClick={close}>Cancel</button>
        {canWrite.value && <button onClick={() => void download()}>Download copies instead</button>}
        <button class="primary" onClick={() => void (canWrite.value ? saveToDisk() : download())}>
          {canWrite.value ? `Overwrite ${n === 1 ? 'file' : `${n} files`}` : 'Download'}</button>
      </div>
      {canWrite.value && <p class="note">The browser will ask as well. After that, saving this scene works without questions.</p>}
    </Dialog>
  );
}

export function LeaveDialog() {
  const decide = leaving.value;
  if (!decide) return null;
  return (
    <Dialog title="Discard your changes?" close={() => decide(false)}>
      <p>Opening another scene loses what you changed in:</p>
      <ul class="save-list">{unsaved.value.map((id) => <li key={id}><LayerName id={id} /></li>)}</ul>
      <div class="buttons">
        <button onClick={() => decide(false)}>Keep editing</button>
        <button class="primary" onClick={() => decide(true)}>Discard and open</button>
      </div>
    </Dialog>
  );
}

/** A dot for layers with unsaved changes. */
export const Unsaved = ({ id }: { id: string }) =>
  unsaved.value.includes(id) ? <span class="unsaved" title="Has unsaved changes"><Icon name="dot" /></span> : null;
