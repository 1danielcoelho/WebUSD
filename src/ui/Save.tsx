// The dialogs that stand between unsaved changes and the user's files.
import { layerColors, leaving, shortPath, target } from '../app';
import { canUseFolders } from '../files/intake';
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
  const { source } = target.value!;
  return (
    <Dialog title={canWrite.value ? 'Change the USD files on disk?' : 'Download the changed layers?'} close={close}>
      {now.error && <p class="error" role="alert">{now.error}</p>}
      <p>{canWrite.value ? 'Saving overwrites the original files on disk, and cannot be undone.'
        : source.kind === 'url' ? 'This scene comes from the web, so there are no files on disk to change. Do you want to download the modified layers instead?'
        : canUseFolders ? 'These files were not opened from a folder, so the browser can’t change them on disk. Do you want to download the modified layers instead?'
        : 'This browser doesn’t allow direct access to files on disk like Chrome or Edge. Do you want to download the modified layers instead?'}</p>
      <ul class="save-list">
        {now.layers.map((l) => <li key={l.id}>
          <LayerName id={l.id} />
          {l.isNew && <small>A new file</small>}
          {l.changedOnDisk && <small class="error">{l.modified === undefined ? 'By now, another program made a file with this name.'
            : 'This file was changed by another program since you opened it.'} Saving would lose that.</small>}
        </li>)}
      </ul>
      <div class="buttons">
        <button onClick={close}>Cancel</button>
        {canWrite.value && <button onClick={() => void download()}>Download copies</button>}
        <button class="primary" onClick={() => void (canWrite.value ? saveToDisk() : download())}>
          {canWrite.value ? 'Overwrite' : 'Download'}</button>
      </div>
    </Dialog>
  );
}

export function LeaveDialog() {
  if (!leaving.value) return null;
  const { decide, reloading } = leaving.value;
  return (
    <Dialog title="Discard your changes?" close={() => decide(false)}>
      <p>{reloading ? 'Reading the files again' : 'Opening another scene'} loses what you changed in:</p>
      <ul class="save-list">{unsaved.value.map((id) => <li key={id}><LayerName id={id} /></li>)}</ul>
      <div class="buttons">
        <button onClick={() => decide(false)}>Keep editing</button>
        <button class="primary" onClick={() => decide(true)}>Discard and {reloading ? 'reload' : 'open'}</button>
      </div>
    </Dialog>
  );
}

/** A dot for layers with unsaved changes. */
export const Unsaved = ({ id }: { id: string }) =>
  unsaved.value.includes(id) ? <span class="unsaved" title="Has unsaved changes"><Icon name="dot" /></span> : null;
