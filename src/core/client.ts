// The page's side of the worker: `usd.primInfo(...)` returns a promise.
import type { Api } from './worker';

type Remote = {
  [K in keyof Api]: (...args: Parameters<Api[K]>) => Promise<Awaited<ReturnType<Api[K]>>>;
};

const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
const waiting = new Map<number, PromiseWithResolvers<never>>();
let nextId = 0;

worker.onmessage = ({ data }) => {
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
