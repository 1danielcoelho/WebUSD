// Finds files by the paths USD uses, in whatever the user gave us:
// a folder, a loose set of files, or a URL. Runs in the worker.
import type { Source } from '../core/types';

export type ReadFile = (path: string) => Promise<Blob | null>;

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
      return async (path) => {
        const parts = inside(path);
        if (!parts?.length) return null;
        try {
          const parent = await folder(parts.slice(0, -1));
          return (await (await parent?.getFileHandle(parts.at(-1)!))?.getFile()) ?? null;
        } catch {
          return null;
        }
      };
    }
    case 'files': {
      const files = new Map(source.files.map(([p, f]) => [p.toLowerCase(), f]));
      return async (path) => files.get(inside(path)?.join('/').toLowerCase() ?? '') ?? null;
    }
    case 'url':
      return async (path) => {
        const parts = inside(path);
        if (!parts) return null;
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
  }
}
