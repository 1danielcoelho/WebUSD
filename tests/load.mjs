// Loads the core and opens scenes in it the way the page does.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inParts } from '../src/core/split.ts';

const SAMPLE = join(dirname(fileURLToPath(import.meta.url)), '../public/sample');

// Node cannot suspend WebAssembly yet, so files are added in rounds, like in browsers that can't.
if (!WebAssembly.Suspending) Object.assign(WebAssembly, { Suspending: function (f) { return f; }, promising: (f) => f });
const { default: createWebUSD } = await import('../native/dist/webusd.js');

const part = (name) => new WebAssembly.Module(readFileSync(new URL(`../native/dist/${name}`, import.meta.url)));
/** What the first part of the core needed from the second, which should be nothing. */
export const early = [];

/** @param python also starts Python. */
export async function load({ python = false } = {}) {
  const parts = inParts(
    async (imports) => new WebAssembly.Instance(part('webusd.wasm'), imports),
    (what) => (early.push(what), part('webusd.python.wasm')),
  );
  const usd = await createWebUSD({ instantiateWasm: parts.instantiateWasm });
  if (python) {
    parts.add(part('webusd.python.wasm'));
    usd.FS.writeFile('/python.zip', readFileSync(new URL('../native/dist/python.zip', import.meta.url)));
  }
  usd.init();
  if (python && usd.startPython()) throw new Error('Python did not start');
  return usd;
}

/**
 * Opens a stage: fetches what was missing, then tries again. Payloads are loaded, too.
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
  const addAll = (misses) =>
    misses.filter((m) => /\.usd[acz]?$/.test(m) && !tried.has(m)).map(add).some(Boolean);
  for (let rounds = 1; ; ++rounds) {
    const { ok, misses } = JSON.parse(usd.openStage(root));
    if (addAll(misses)) continue;
    if (!ok) return { ok, absent, rounds };
    for (;;) {
      const { loaded, left } = JSON.parse(usd.loadMore(1e9));
      if (addAll(usd.takeMisses())) usd.retryPayloads(loaded);
      else if (!left) return { ok, absent, rounds };
    }
  }
}
