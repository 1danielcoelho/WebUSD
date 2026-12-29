// Turns drops and file dialogs into something the app can open, and remembers
// folders so that their scenes open with one click the next time.
import type { Source } from '../core/types';

export interface Target {
  source: Source;
  /** Path of the root layer, starting with the source's mount. */
  root: string;
  /** Set when a lone file was opened, so that its folder can be asked for. */
  file?: FileSystemFileHandle;
}
/** A folder with several scenes, of which the user has to pick one. */
export interface Choice { source: Source; scenes: string[] }

export const canUseFolders = 'showDirectoryPicker' in window;
/** Whether the browser lets the user choose where a file goes. */
export const canSaveAs = 'showSaveFilePicker' in window;
const USD = /\.(usd|usda|usdc|usdz)$/i;

// ---------------------------------------------------------------- memory

export interface Recent {
  name: string;
  folder?: FileSystemDirectoryHandle;
  path?: string;
  file?: FileSystemFileHandle;
}

function store<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('webusd', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('state');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const req = run(open.result.transaction('state', mode).objectStore('state'));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      req.transaction!.oncomplete = () => open.result.close();
    };
  });
}

export async function recents(): Promise<Recent[]> {
  try {
    return (await store('readonly', (s) => s.get('recents'))) ?? [];
  } catch {
    return [];
  }
}

async function remember(entry: Recent) {
  try {
    const same = async (r: Recent) => r.name === entry.name && r.path === entry.path &&
      (r.folder && entry.folder ? await r.folder.isSameEntry(entry.folder) : !r.folder && !entry.folder);
    const old = await recents();
    const kept: Recent[] = [];
    for (const r of old) if (!(await same(r))) kept.push(r);
    await store('readwrite', (s) => s.put([entry, ...kept].slice(0, 8), 'recents'));
  } catch {
    // Private windows may refuse to store anything. Nothing depends on it.
  }
}

/** Asks the browser for access, unless it was already given. */
export async function allowed(handle: FileSystemHandle, mode: 'read' | 'readwrite' = 'read'): Promise<boolean> {
  const h = handle as FileSystemHandle & {
    queryPermission(o: object): Promise<PermissionState>;
    requestPermission(o: object): Promise<PermissionState>;
  };
  try {
    if ((await h.queryPermission({ mode })) === 'granted') return true;
    return (await h.requestPermission({ mode })) === 'granted';
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- opening

function inFolder(folder: FileSystemDirectoryHandle, path: string): Target {
  void remember({ name: path.split('/').at(-1)!, folder, path });
  const mount = '/' + folder.name;
  return { source: { kind: 'folder', mount, handle: folder }, root: `${mount}/${path}` };
}

/** Opens one file. If it lies in a folder we already know, opens it from there. */
export async function openFile(file: FileSystemFileHandle): Promise<Target> {
  for (const { folder } of await recents()) {
    const path = await folder?.resolve(file).catch(() => null);
    if (folder && path && (await allowed(folder))) return inFolder(folder, path.join('/'));
  }
  void remember({ name: file.name, file });
  const data = await file.getFile();
  return {
    source: { kind: 'files', mount: '/file', files: [[file.name, data]] },
    root: `/file/${file.name}`,
    file,
  };
}

export async function openRecent(r: Recent): Promise<Target | null> {
  if (r.folder && r.path) return (await allowed(r.folder)) ? inFolder(r.folder, r.path) : null;
  return r.file && (await allowed(r.file)) ? openFile(r.file) : null;
}

/** Asks for the folder that holds `file` and everything it refers to. */
export async function pickFolderFor(file: FileSystemFileHandle): Promise<Target | 'outside' | null> {
  const folder = await pickFolder(file);
  if (!folder) return null;
  const path = await folder.resolve(file);
  return path ? inFolder(folder, path.join('/')) : 'outside';
}

async function pickFolder(startIn?: FileSystemHandle): Promise<FileSystemDirectoryHandle | null> {
  try {
    return await (window as unknown as {
      showDirectoryPicker(o: object): Promise<FileSystemDirectoryHandle>;
    }).showDirectoryPicker({ mode: 'read', ...(startIn ? { startIn } : { id: 'webusd' }) });
  } catch (e) {
    if ((e as Error).name === 'AbortError') return null; // closed the dialog
    throw e;
  }
}

/** Scenes in a folder, nearest to the top first. */
/** @param patience how many ms to look for more once there are some. The ones at the top come first. */
async function listScenes(folder: FileSystemDirectoryHandle, patience = Infinity): Promise<string[]> {
  const found: string[] = [];
  const end = performance.now() + patience;
  const isEnough = () => found.length > 1 && performance.now() > end;
  let level: [string, FileSystemDirectoryHandle][] = [['', folder]];
  for (let depth = 0; depth < 6 && level.length && found.length < 500 && !isEnough(); ++depth) {
    const next: typeof level = [];
    for (const [prefix, dir] of level) {
      if (isEnough()) break;
      for await (const [name, handle] of dir.entries()) {
        if (handle.kind === 'directory') {
          if (!name.startsWith('.') && name !== 'node_modules')
            next.push([`${prefix}${name}/`, handle as FileSystemDirectoryHandle]);
        } else if (USD.test(name)) {
          found.push(prefix + name);
        }
      }
    }
    level = next;
  }
  return found;
}

/** All USD files next to a scene, as far as they are known, below the mount. */
export async function usdFiles(source: Source, loaded: string[]): Promise<string[]> {
  const files = source.kind === 'folder' ? await listScenes(source.handle)
    : source.kind === 'files' ? source.files.map(([p]) => p).filter((p) => USD.test(p))
    : loaded.filter((id) => id.startsWith(source.mount + '/')).map((id) => id.slice(source.mount.length + 1));
  return files.sort((a, b) => a.localeCompare(b));
}

/** One scene at the top of a folder is the one to open. Otherwise, ask. */
function choose(source: Source, scenes: string[], pick: (path: string) => Target) {
  const top = scenes.filter((s) => !s.includes('/'));
  if (scenes.length === 1) return pick(scenes[0]);
  if (top.length === 1) return pick(top[0]);
  const depth = (s: string) => s.split('/').length;
  return { source, scenes: scenes.sort((a, b) => depth(a) - depth(b) || a.localeCompare(b)) };
}

export async function openFolder(folder: FileSystemDirectoryHandle): Promise<Target | Choice> {
  const source: Source = { kind: 'folder', mount: '/' + folder.name, handle: folder };
  return choose(source, await listScenes(folder, 1500), (p) => inFolder(folder, p));
}

/** The scene the user picked from a Choice. */
export function openChoice({ source }: Choice, path: string): Target {
  if (source.kind === 'folder') return inFolder(source.handle, path);
  return { source, root: `${source.mount}/${path}` };
}

function openLoose(files: [string, File][]): Target | Choice {
  // Files from a folder upload share its name as their first path segment.
  const first = files[0]?.[0].split('/')[0];
  const wrapped = files.length > 0 && files.every(([p]) => p.startsWith(first + '/'));
  const mount = wrapped ? '/' + first : '/files';
  const inner = files.map(([p, f]): [string, File] => [wrapped ? p.slice(first.length + 1) : p, f]);
  const source: Source = { kind: 'files', mount, files: inner };
  return choose(source, inner.map(([p]) => p).filter((p) => USD.test(p)),
    (p) => ({ source, root: `${mount}/${p}` }));
}

// ---------------------------------------------------------------- dialogs and drops

/** Lets the user pick files with a file input. None if they change their mind. */
export function pickFiles(options: { accept?: string; multiple?: boolean; webkitdirectory?: boolean }): Promise<File[]> {
  return new Promise((resolve) => {
    // Firefox forgets about inputs that are not in the page before the user is done.
    const input = Object.assign(document.createElement('input'), { type: 'file', hidden: true, ...options });
    const done = () => {
      resolve([...(input.files ?? [])]);
      input.remove();
    };
    input.onchange = input.oncancel = done;
    document.body.append(input);
    input.click();
  });
}
/** For browsers that cannot give out handles. */
async function upload(folder: boolean): Promise<Target | Choice | null> {
  const files = await pickFiles({ multiple: true, webkitdirectory: folder });
  return files.length ? openLoose(files.map((f) => [f.webkitRelativePath || f.name, f])) : null;
}

export async function askForFile(): Promise<Target | Choice | null> {
  if (!('showOpenFilePicker' in window)) return upload(false);
  try {
    const [file] = await (window as unknown as {
      showOpenFilePicker(o: object): Promise<FileSystemFileHandle[]>;
    }).showOpenFilePicker({
      id: 'webusd',
      types: [{
        description: 'USD scenes',
        accept: { 'model/vnd.usd': ['.usd', '.usda', '.usdc', '.usdz'] },
      }],
    });
    return await openFile(file);
  } catch (e) {
    if ((e as Error).name === 'AbortError') return null;
    throw e;
  }
}

/** Asks where to put a new file. Null if the user changes their mind. */
export async function saveAs(name: string): Promise<FileSystemFileHandle | null> {
  try {
    return await (window as unknown as {
      showSaveFilePicker(o: object): Promise<FileSystemFileHandle>;
    }).showSaveFilePicker({ id: 'webusd', suggestedName: name,
      types: [{ description: 'USD scene', accept: { 'model/vnd.usd': [name.endsWith('.usdc') ? '.usdc' : '.usda', '.usda'].filter((x, i, a) => a.indexOf(x) === i) } }] });
  } catch (e) {
    if ((e as Error).name === 'AbortError') return null;
    throw e;
  }
}
export async function writeTo(handle: FileSystemFileHandle, data: Uint8Array<ArrayBuffer> | string) {
  // The browser writes to a second file and only swaps it in on close.
  const out = await handle.createWritable();
  try {
    await out.write(data);
    await out.close();
  } catch (e) {
    await out.abort().catch(() => {});
    throw e;
  }
}

const EMPTY = `#usda 1.0
(
    defaultPrim = "World"
    metersPerUnit = 0.01
    upAxis = "Y"
)

def Xform "World"
{
}
`;
/** Starts a scene with nothing in it but a root prim. Where the browser can, in a file of the user's choice. */
export async function newScene(): Promise<Target | Choice | null> {
  if (!canSaveAs) return openLoose([['untitled.usda', new File([EMPTY], 'untitled.usda')]]);
  const file = await saveAs('untitled.usda');
  if (!file) return null;
  await writeTo(file, EMPTY);
  return openFile(file);
}

export async function askForFolder(): Promise<Target | Choice | null> {
  if (!canUseFolders) return upload(true);
  const folder = await pickFolder();
  return folder && openFolder(folder);
}

async function walkEntry(entry: FileSystemEntry, out: [string, File][]) {
  if (entry.isFile) {
    const file = await new Promise<File>((ok, no) => (entry as FileSystemFileEntry).file(ok, no));
    out.push([entry.fullPath.replace(/^\//, ''), file]);
    return;
  }
  const dir = (entry as FileSystemDirectoryEntry).createReader();
  for (;;) { // hands out at most 100 entries at a time
    const some = await new Promise<FileSystemEntry[]>((ok, no) => dir.readEntries(ok, no));
    if (!some.length) return;
    await Promise.all(some.map((e) => walkEntry(e, out)));
  }
}

export async function openDrop(data: DataTransfer): Promise<Target | Choice | null> {
  // The drop is emptied as soon as this event ends, so ask for all items now.
  const items = [...data.items].filter((i) => i.kind === 'file');
  type WithHandle = DataTransferItem & {
    getAsFileSystemHandle?(): Promise<FileSystemHandle | null>;
  };
  if (items.length && 'getAsFileSystemHandle' in DataTransferItem.prototype) {
    const handles = (await Promise.all(items.map((i) => (i as WithHandle).getAsFileSystemHandle!())))
      .filter((h) => h !== null);
    const folder = handles.find((h) => h.kind === 'directory');
    if (folder) return openFolder(folder as FileSystemDirectoryHandle);
    const files = handles as FileSystemFileHandle[];
    const scenes = files.filter((f) => USD.test(f.name));
    if (files.length === 1 && scenes.length) return openFile(scenes[0]);
    return openLoose(await Promise.all(
      files.map(async (f): Promise<[string, File]> => [f.name, await f.getFile()])));
  }
  const entries = items.map((i) => i.webkitGetAsEntry()).filter((e) => e !== null);
  const files: [string, File][] = [];
  await Promise.all(entries.map((e) => walkEntry(e, files)));
  return files.length ? openLoose(files) : null;
}

export function openUrl(url: string): Target {
  const full = new URL(url, location.href);
  // Mount the whole server, so that "../" works.
  const mount = '/' + full.hostname;
  return {
    source: { kind: 'url', mount, base: full.origin + '/' },
    root: mount + decodeURIComponent(full.pathname),
  };
}
