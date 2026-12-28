// Loads the core and opens scenes in it the way the page does.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import createWebUSD from '../native/dist/webusd.js';

const SAMPLE = join(dirname(fileURLToPath(import.meta.url)), '../public/sample');

export async function load() {
  const usd = await createWebUSD();
  usd.init();
  return usd;
}

/**
 * Opens a stage: fetches what was missing, then tries again.
 * @param keep uses the root layer that is already in the core's file system.
 */
export function open(usd, root, { keep = false } = {}) {
  const tried = new Set();
  const absent = [];
  const add = (path) => {
    tried.add(path);
    const file = join(SAMPLE, path.replace(/^\/sample\//, ''));
    if (!path.startsWith('/sample/') || !existsSync(file)) return absent.push(path), false;
    usd.FS.mkdirTree(dirname(path));
    usd.FS.writeFile(path, readFileSync(file));
    return true;
  };
  if (!keep) add(root);
  for (let rounds = 1; ; ++rounds) {
    const { ok, misses } = JSON.parse(usd.openStage(root));
    const added = misses.filter((m) => /\.usd[acz]?$/.test(m) && !tried.has(m)).map(add);
    if (!added.some(Boolean)) return { ok, absent, rounds };
  }
}
