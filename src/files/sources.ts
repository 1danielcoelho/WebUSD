// Finds files by the paths USD uses, in whatever the user gave us:
// a folder, a loose set of files, or a URL. Runs in the worker.
import type { Source } from '../core/types';

/** Reads a file. Where the name has a TILE in it, that is the first tile that there is. */
export type ReadFile = (path: string) => Promise<Blob | null>;
/** Stands for the number of a tile, 1001 and up, in the name of a texture that has several. */
export const TILE = '<UDIM>';

/** The first of these names that is a tile of `name`. */
function firstTile(names: Iterable<string>, name: string): string | undefined {
  const [start, end] = name.toLowerCase().split(TILE.toLowerCase());
  return [...names].filter((n) => {
    const l = n.toLowerCase();
    return l.length === start.length + 4 + end.length && l.startsWith(start) && l.endsWith(end) && /^1\d{3}$/.test(l.slice(start.length, start.length + 4));
  }).sort()[0];
}

/** Path below the source's mount, or null when it points somewhere else. */
function below(source: Source, path: string): string[] | null {
  const mount = source.mount.toLowerCase();
  if (path.toLowerCase().startsWith(mount + '/')) return path.slice(mount.length + 1).split('/');
  // An absolute path from the machine that made the scene, such as
  // /F:/projects/Shot/tree.usd. If the open folder is called "Shot", that
  // is where the path leads.
  const parts = path.split('/');
  const at = parts.findLastIndex((p) => '/' + p.toLowerCase() === mount);
  return at > 0 ? parts.slice(at + 1) : null;
}

/**
 * The file in an opened folder that a path stands for.
 * @param create makes the file, and the folders above it, if they are not there.
 */
export async function fileHandle(source: Source, path: string, create = false): Promise<FileSystemFileHandle | null> {
  const parts = source.kind === 'folder' ? below(source, path) : null;
  if (source.kind !== 'folder' || !parts?.length) return null;
  let dir = source.handle;
  for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p, { create });
  return dir.getFileHandle(parts.at(-1)!, { create });
}

/** Whether a file that cannot be read is there all the same, because its path is too long for browsers on Windows. */
export async function isTooLong(source: Source, path: string): Promise<boolean> {
  const parts = source.kind === 'folder' && path.length > 100 ? below(source, path) : null;
  if (source.kind !== 'folder' || !parts?.length) return false;
  try {
    let dir = source.handle;
    for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p);
    const names = [];
    for await (const name of dir.keys()) names.push(name);
    const name = parts.at(-1)!;
    return names.includes(name) || (name.includes(TILE) && !!firstTile(names, name));
  } catch {
    return false;
  }
}

/** @param fresh asks the server again instead of using what the browser kept. */
export function reader(source: Source, fresh = false): ReadFile {
  const inside = (path: string) => below(source, path);

  switch (source.kind) {
    case 'folder': {
      const folders = new Map<string, Promise<FileSystemDirectoryHandle | null>>();
      const folder = (parts: string[]): Promise<FileSystemDirectoryHandle | null> => {
        if (!parts.length) return Promise.resolve(source.handle);
        const key = parts.join('/');
        let found = folders.get(key);
        if (!found) {
          found = folder(parts.slice(0, -1))
            .then((parent) => parent?.getDirectoryHandle(parts.at(-1)!) ?? null)
            .catch(() => null);
          folders.set(key, found);
        }
        return found;
      };
      const listed = new Map<FileSystemDirectoryHandle, Promise<string[]>>();
      const namesIn = (dir: FileSystemDirectoryHandle) => {
        const list = async () => {
          const names = [];
          for await (const name of dir.keys()) names.push(name);
          return names;
        };
        if (!listed.has(dir)) listed.set(dir, list());
        return listed.get(dir)!;
      };
      return async (path) => {
        const parts = inside(path);
        if (!parts?.length) return null;
        try {
          const parent = await folder(parts.slice(0, -1));
          let name: string | undefined = parts.at(-1)!;
          if (parent && name.includes(TILE)) name = firstTile(await namesIn(parent), name);
          return (name && await (await parent?.getFileHandle(name))?.getFile()) || null;
        } catch {
          return null;
        }
      };
    }
    case 'files': {
      const files = new Map(source.files.map(([p, f]) => [p.toLowerCase(), f]));
      return async (path) => {
        const name = inside(path)?.join('/').toLowerCase() ?? '';
        return files.get((name.includes(TILE.toLowerCase()) ? firstTile(files.keys(), name) : name) ?? '') ?? null;
      };
    }
    case 'url': {
      const get: ReadFile = async (path) => {
        const parts = inside(path);
        if (!parts) return null;
        if (path.includes(TILE)) {
          // There is no way to list what a server has.
          for (let i = 1001; i <= 1010; ++i) {
            const found = await get(path.replace(TILE, `${i}`));
            if (found) return found;
          }
          return null;
        }
        try {
          const res = await fetch(source.base + parts.map(encodeURIComponent).join('/'),
            { cache: fresh ? 'no-cache' : 'default' });
          // Some servers answer with their start page instead of a 404.
          if (!res.ok || res.headers.get('content-type')?.startsWith('text/html')) return null;
          return await res.blob();
        } catch {
          return null;
        }
      };
      return get;
    }
  }
}
