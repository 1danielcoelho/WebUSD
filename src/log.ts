// Everything the page has to say, collected for the console.
import { computed, signal } from '@preact/signals';

export type Level = 'info' | 'warning' | 'error';
export interface Entry {
  id: number;
  time: Date;
  level: Level;
  text: string;
  /** Who says it, such as "USD". */
  from?: string;
  /** Prims it is about, to go to. */
  prim?: string;
}

const LIMIT = 2000;
export const entries = signal<Entry[]>([]);
/** The panel at the bottom of the window. */
export const drawer = signal<'console' | 'history' | null>(null);
/** The last entry that the user could see. */
const seen = signal(0);
let nextId = 1;
/** What was already said about the open scene. */
const said = new Set<string>();

export function log(level: Level, text: string, about: { from?: string; prim?: string } = {}) {
  const entry = { id: nextId++, time: new Date(), level, text, ...about };
  entries.value = [...entries.value.slice(1 - LIMIT), entry];
  if (drawer.peek() === 'console') seen.value = entry.id;
}
/** Says something about the open scene, unless it was said before. */
export function logOnce(level: Level, text: string, about: { from?: string; prim?: string } = {}) {
  const key = `${about.from}|${about.prim}|${text}`;
  if (said.has(key)) return;
  said.add(key);
  log(level, text, about);
}
/** For when another scene is opened, or the same one is read again. */
export const startOver = () => said.clear();

/** Problems since the console was last open. */
export const unseen = computed(() =>
  entries.value.filter((e) => e.id > seen.value && e.level !== 'info'));

/** Opens a panel, or closes it if it is the open one. */
export function toggleDrawer(which: 'console' | 'history') {
  if (which === 'console' || drawer.value === 'console') seen.value = nextId - 1;
  drawer.value = drawer.value === which ? null : which;
}
export const clearLog = () => { entries.value = []; };

// What goes wrong in the page itself belongs here as well.
addEventListener('error', (e) => log('error', e.message, { from: 'Page' }));
addEventListener('unhandledrejection', (e) => log('error', String(e.reason?.message ?? e.reason), { from: 'Page' }));
