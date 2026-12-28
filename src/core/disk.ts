// The files that the core reads from. They stay where they are: the core asks
// for one stretch of bytes at a time, and only recent ones are kept.
//
// Each file is also a node of the core's own file system, so that everything
// that goes by paths finds it, with Python's open() among them.

// Only workers have it, which the types of the page do not know about.
declare const FileReaderSync: new () => { readAsArrayBuffer(blob: Blob): ArrayBuffer };

/** What is used of a node in Emscripten's file system. */
interface Node {
  usedBytes: number;
  mtime: number;
  contents: unknown;
  stream_ops: Record<string, (...args: never[]) => unknown>;
  file?: DiskFile;
}
export interface FileSystem {
  mkdirTree(path: string): void;
  writeFile(path: string, data: Uint8Array): void;
  unlink(path: string): void;
  readFile(path: string): Uint8Array<ArrayBuffer>;
  lookupPath(path: string): { node: Node };
}
interface DiskFile { id: number; blob: Blob; path: string }

const BLOCK = 1 << 18;
const KEEP = 256 << 20;

export class Disk {
  /** Files that could not be read any more, because something else changed them. */
  readonly broken = new Set<string>();
  private files = 0;
  private handles = new Map<number, DiskFile>();
  private opened = 0;
  private blocks = new Map<string, Uint8Array>();
  private kept = 0;
  private reader = new FileReaderSync();

  /**
   * @param known whether there is no point in looking for a file (any more).
   * @param fetch looks for a file, and adds it if it is there.
   */
  constructor(private fs: () => FileSystem, readonly knows: (path: string) => boolean,
    readonly fetch: (path: string) => Promise<boolean>) {}

  /** Puts a file where the core finds it. */
  add(path: string, blob: Blob) {
    const fs = this.fs();
    fs.mkdirTree(path.slice(0, path.lastIndexOf('/')) || '/');
    this.remove(path);
    fs.writeFile(path, new Uint8Array());
    const node = fs.lookupPath(path).node;
    const file = node.file = { id: ++this.files, blob, path };
    node.usedBytes = blob.size;
    if (blob instanceof File) node.mtime = blob.lastModified;
    const plain = node.stream_ops;
    node.stream_ops = {
      ...plain,
      read: (stream: { node: Node }, to: Uint8Array, at: number, count: number, from: number) =>
        stream.node.file === file && stream.node.usedBytes === blob.size
          ? this.copy(file, to, at, count, from) : (plain.read as (...a: unknown[]) => unknown)(stream, to, at, count, from),
      // Whoever writes to it gets a file of its own, which nobody else sees.
      write: (stream: { node: Node }, ...rest: unknown[]) => {
        if (stream.node.file && stream.node.usedBytes) {
          const all = new Uint8Array(blob.size);
          this.copy(file, all, 0, blob.size, 0);
          stream.node.contents = all;
        }
        delete stream.node.file;
        return (plain.write as (...a: unknown[]) => unknown)(stream, ...rest);
      },
    } as Node['stream_ops'];
  }
  remove(path: string) {
    try { this.fs().unlink(path); } catch { /* was not there */ }
  }

  /**
   * Keeps a copy of a file that is about to change. USD reads large values only
   * once they are needed, and may still have to get some out of the old one.
   */
  async hold(path: string) {
    const step = 64 << 20;
    for (const file of this.handles.values()) {
      if (file.path !== path || !(file.blob instanceof File)) continue;
      const { blob } = file, parts: ArrayBuffer[] = [];
      for (let at = 0; at < blob.size; at += step) parts.push(await blob.slice(at, at + step).arrayBuffer());
      const copy = new Blob(parts);
      for (const other of this.handles.values()) if (other.blob === blob) other.blob = copy;
    }
  }

  // The rest is called by native/src/resolver.cpp.

  open(path: string): number {
    let file: DiskFile | undefined;
    try { file = this.fs().lookupPath(path).node.file; } catch { /* no such file */ }
    if (!file) return -1;
    this.handles.set(++this.opened, file);
    return this.opened;
  }
  size(handle: number) { return this.handles.get(handle)!.blob.size; }
  close(handle: number) { this.handles.delete(handle); }
  read(handle: number, to: Uint8Array, at: number, count: number, from: number) {
    return this.copy(this.handles.get(handle)!, to, at, count, from);
  }

  private copy(file: DiskFile, to: Uint8Array, at: number, count: number, from: number): number {
    count = Math.max(0, Math.min(count, file.blob.size - from));
    try {
      if (count >= BLOCK) {
        // Not all at once, because that would need the same amount of memory again.
        for (let done = 0; done < count; done += 32 << 20)
          to.set(this.slice(file, from + done, from + Math.min(count, done + (32 << 20))), at + done);
        return count;
      }
      for (let done = 0; done < count;) {
        const n = Math.floor((from + done) / BLOCK), start = from + done - n * BLOCK;
        const part = this.block(file, n).subarray(start, start + count - done);
        to.set(part, at + done);
        done += part.length;
      }
      return count;
    } catch (e) {
      if (!(e instanceof DOMException)) throw e;
      this.broken.add(file.path);
      return 0;
    }
  }
  private slice(file: DiskFile, from: number, to: number) {
    return new Uint8Array(this.reader.readAsArrayBuffer(file.blob.slice(from, to)));
  }
  private block(file: DiskFile, n: number): Uint8Array {
    const key = `${file.id}:${n}`;
    let data = this.blocks.get(key);
    if (data) this.blocks.delete(key); // comes back as the most recent one
    else {
      data = this.slice(file, n * BLOCK, (n + 1) * BLOCK);
      this.kept += data.length;
    }
    this.blocks.set(key, data);
    for (const [old, { length }] of this.blocks) {
      if (this.kept <= KEEP) break;
      this.blocks.delete(old);
      this.kept -= length;
    }
    return data;
  }
}
