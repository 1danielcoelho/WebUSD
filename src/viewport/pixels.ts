// Unpacks images in workers, so that large ones do not hold up the page.
import type { Job } from './pixels.worker';

type Request = Omit<Job, 'longest'> & { longest: () => number; done: (image: ImageBitmap | null) => void };

const waiting: Request[] = [];
const idle: Worker[] = [];
let started = 0;

/**
 * @param job.longest is asked when it is its turn.
 * @returns null if it is not an image that the browser knows.
 */
export function unpack(job: Omit<Request, 'done'>): Promise<ImageBitmap | null> {
  return new Promise((done) => {
    waiting.push({ ...job, done });
    next();
  });
}

function next() {
  if (!waiting.length) return;
  if (!idle.length && started < 3) {
    ++started;
    idle.push(new Worker(new URL('./pixels.worker.ts', import.meta.url), { type: 'module' }));
  }
  const worker = idle.pop();
  if (!worker) return;
  const { done, longest, ...job } = waiting.shift()!;
  worker.onmessage = ({ data }: MessageEvent<ImageBitmap | null>) => {
    done(data);
    idle.push(worker);
    setTimeout(next);
  };
  worker.postMessage({ ...job, longest: longest() } satisfies Job);
}
