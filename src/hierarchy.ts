// The rows of the hierarchy panel: the prims of the composed stage, or the prim
// specs of one layer. One of these is filled completely before it is shown, so
// that the panel goes from one to the next without anything in between.
import { signal } from '@preact/signals';
import { usd } from './core/client';
import { ancestors } from './core/paths';
import type { PrimRow } from './core/types';

export interface Line { row: PrimRow; depth: number; open: boolean; match: boolean }

export class Hierarchy {
  /** Goes up whenever `lines` changes. */
  readonly version = signal(0);
  /** What the current search found. Null while there is no search. */
  matches: Set<string> | null = null;
  /** The search found more than it lists. */
  moreMatches = false;

  private kids = new Map<string, PrimRow[]>();
  /** Rows that are unfolded only for as long as the search lasts. */
  private openForSearch = new Set<string>();
  private cache: Line[] | null = null;
  private searches = 0;

  private constructor(readonly layer: string | null, private open: Set<string>) {}

  /**
   * Reads the hierarchy of a layer, or of the composed stage.
   * @param open the unfolded rows. Kept up to date, for the next time.
   * @param reveal a prim that has to be visible.
   */
  static async load(layer: string | null, open: Set<string> | undefined, query: string,
    reveal: string | null): Promise<Hierarchy> {
    const h = new Hierarchy(layer, open ?? new Set());
    await h.read(['/', ...h.open]);
    // The first time, unfold the first levels until they branch.
    if (!open) for (let p = '/', n = 0; n < 4; ++n) {
      const list = h.kids.get(p)!;
      if (list.length !== 1 || !list[0].kids) break;
      p = list[0].path;
      await h.read([p]);
      h.open.add(p);
    }
    if (reveal) await h.reveal(reveal);
    if (query) await h.search(query);
    return h;
  }

  get unfolded() { return this.open; }

  /** All rows that are not folded away, from top to bottom. */
  get lines(): Line[] {
    if (this.cache) return this.cache;
    const out: Line[] = [];
    const walk = (path: string, depth: number) => {
      for (const row of this.kids.get(path) ?? []) {
        const open = this.isOpen(row.path);
        out.push({ row, depth, open, match: !this.matches || this.matches.has(row.path) });
        if (open) walk(row.path, depth + 1);
      }
    };
    walk('/', 0);
    return (this.cache = out);
  }

  async toggle(path: string) {
    if (this.isOpen(path)) {
      this.open.delete(path);
      this.openForSearch.delete(path);
    } else {
      await this.read([path]);
      this.open.add(path);
    }
    this.changed();
  }

  /** Unfolds a prim and everything below it. "/" stands for the whole tree. */
  async expandAll(path: string) {
    for (const [p, rows] of await usd.subtree(this.layer, path)) {
      this.kids.set(p, rows);
      if (rows.length && p !== '/') this.open.add(p);
    }
    this.changed();
  }

  collapseAll(path: string) {
    for (const set of [this.open, this.openForSearch])
      for (const p of set)
        if (path === '/' || p === path || ancestors(p).includes(path)) set.delete(p);
    this.changed();
  }

  /** Unfolds everything above a prim. */
  async reveal(path: string) {
    const above = ancestors(path).filter((p) => !this.isOpen(p));
    if (!above.length) return;
    await this.read(above);
    for (const p of above) this.open.add(p);
    this.changed();
  }

  /** Marks the rows that contain the words, and unfolds until all are visible. */
  async search(query: string) {
    const turn = ++this.searches;
    if (!query.trim()) {
      if (!this.matches) return;
      this.matches = null;
      this.openForSearch.clear();
      this.changed();
      return;
    }
    const { paths, more, above } = await usd.search(this.layer, query);
    if (turn !== this.searches) return;
    for (const [p, rows] of above) this.kids.set(p, rows);
    this.openForSearch = new Set(above.map(([p]) => p));
    this.matches = new Set(paths);
    this.moreMatches = more;
    this.changed();
  }

  private isOpen(path: string) { return this.open.has(path) || this.openForSearch.has(path); }

  private async read(paths: string[]) {
    const wanted = paths.filter((p) => !this.kids.has(p));
    if (!wanted.length) return;
    for (const [p, rows] of await usd.children(this.layer, wanted)) this.kids.set(p, rows);
  }

  private changed() {
    this.cache = null;
    this.version.value++;
  }
}
