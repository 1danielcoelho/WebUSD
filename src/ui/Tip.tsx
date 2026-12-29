// Explains what the pointer rests on: the whole name, and what USD says about it.
import { signal } from '@preact/signals';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';

interface Tip { x: number; top: number; bottom: number; name: string; kind?: string; text: string }
const tip = signal<Tip | null>(null);
let timer = 0;
/** Tells what the pointer is on now from what it was on before. */
let turn = 0;
/** What is being explained. */
let subject: Element | null = null;
function hide() {
  clearTimeout(timer);
  ++turn;
  tip.value = null;
}
addEventListener('pointerdown', hide, true);
addEventListener('wheel', hide, { capture: true, passive: true });
addEventListener('keydown', hide, true);

/** Properties for an element that has something to explain. */
export const explained = (name: string, kind?: string, read?: () => Promise<string> | string) => ({
  onPointerEnter: (e: PointerEvent) => {
    const el = e.currentTarget as Element;
    if (e.buttons) return;
    hide();
    const mine = turn;
    timer = window.setTimeout(async () => {
      const text = plain(await Promise.resolve(read?.()).catch(() => '') ?? '');
      if (mine !== turn || !el.isConnected) return;
      const { left, top, bottom } = el.getBoundingClientRect();
      subject = el;
      tip.value = { x: left, top, bottom, name, kind, text };
    }, 350);
  },
  onPointerLeave: hide,
});

/** Documentation without the markup and the line breaks that it has in USD's sources. */
export function plain(text: string): string {
  return text.replace(/\\(?:ref|link|see|em|c|b|a|p)\s+(?:\S+\s+"([^"]*)")?/g, '$1')
    .replace(/\\li\s+/g, '\n\n• ').replace(/\\(?:end)?(?:code|note|sa|section \S+|subsection \S+|anchor \S+)\b/g, '')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .split(/\n\s*\n/).map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n\n')
    .replace(/; see \./g, '.');
}

export function ShownTip() {
  const ref = useRef<HTMLDivElement>(null);
  const now = tip.value;
  // Nothing tells when what the pointer is on goes away.
  useEffect(() => {
    if (!now) return;
    const watch = setInterval(() => { if (!subject?.isConnected) hide(); }, 50);
    return () => clearInterval(watch);
  }, [now]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !now) return;
    const below = now.bottom + 4;
    el.style.left = `${Math.max(4, Math.min(now.x, innerWidth - el.offsetWidth - 8))}px`;
    el.style.top = `${below + el.offsetHeight < innerHeight - 4 ? below : Math.max(4, now.top - el.offsetHeight - 4)}px`;
  }, [now]);
  if (!now) return null;
  return (
    <div class="tip" role="tooltip" ref={ref}>
      <strong>{now.name}</strong>{now.kind && <small> {now.kind}</small>}
      {now.text && <p>{now.text}</p>}
    </div>
  );
}
