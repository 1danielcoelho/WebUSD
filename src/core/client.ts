// The page's side of the worker: `usd.primInfo(...)` returns a promise.
import { signal } from '@preact/signals';
import { logOnce } from '../log';
import type { Diagnostic } from './types';
import type { Api } from './worker';

type Remote = {
  [K in keyof Api]: (...args: Parameters<Api[K]>) => Promise<Awaited<ReturnType<Api[K]>>>;
};

const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
const waiting = new Map<number, PromiseWithResolvers<never>>();
let nextId = 0;

/** Puts what USD complained about into the console. */
export function report(list: Diagnostic[]) {
  for (const { level, text } of list) logOnce(level === 'warning' ? 'warning' : 'error', text, { from: 'USD' });
}

/** How many files were read so far of the scene that is being opened. */
export const reading = signal(0);

worker.onmessage = ({ data }) => {
  if (data.reading) {
    reading.value = data.reading;
    return;
  }
  if (data.log?.length) report(data.log);
  const call = waiting.get(data.id);
  waiting.delete(data.id);
  if ('error' in data) call?.reject(new Error(data.error));
  else call?.resolve(data.result as never);
};
worker.onerror = (e) => {
  for (const call of waiting.values()) call.reject(new Error(e.message || 'The USD worker failed'));
  waiting.clear();
};

export const usd = new Proxy({} as Remote, {
  get: (_, name: keyof Api) => (...args: unknown[]) => {
    const call = Promise.withResolvers<never>();
    waiting.set(++nextId, call);
    worker.postMessage({ id: nextId, name, args });
    return call.promise;
  },
});
