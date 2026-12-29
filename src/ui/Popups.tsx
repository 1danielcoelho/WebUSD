// Things that open above the page: menus, context menus and dialogs.
import { signal, useSignal } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { Icon } from './icons';

/** Calls `close` on a click outside of the element and its owner, and on Escape. */
function useDismiss(ref: { current: HTMLElement | null }, close: () => void, owner?: HTMLElement | null) {
  useEffect(() => {
    const listen = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node) &&
        !owner?.contains(e.target as Node)) close();
    };
    addEventListener('pointerdown', listen);
    addEventListener('keydown', listen);
    return () => { removeEventListener('pointerdown', listen); removeEventListener('keydown', listen); };
  });
}

/** A button with a panel below it. */
export function Menu({ label, children }: { label: ComponentChildren; children: ComponentChildren }) {
  const ref = useRef<HTMLDetailsElement>(null);
  const close = () => ref.current?.removeAttribute('open');
  useDismiss(ref, close);
  return (
    <details class="menu" ref={ref}>
      <summary>{label}</summary>
      <div class="menu-panel" onClick={(e) => {
        if ((e.target as Element).closest('button:not([aria-haspopup], [aria-disabled=true])')) close();
      }}>{children}</div>
    </details>
  );
}

/** An entry of a menu that opens another menu next to it. @param now what is chosen in there. */
export function SubMenu({ label, now, children }: { label: string; now?: string; children: ComponentChildren }) {
  const open = useSignal(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, () => { open.value = false; });
  return (
    <div class="submenu" ref={ref} onPointerEnter={() => { open.value = true; }} onPointerLeave={() => { open.value = false; }}
      onFocusOut={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) open.value = false; }}
      onKeyDown={(e) => { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { if ((e.target as Element).matches('button')) open.value = e.key === 'ArrowRight'; } }}>
      <button type="button" aria-haspopup="menu" aria-expanded={open.value} onClick={() => { open.value = true; }}>
        {label}<small>{now}</small><Icon name="chevron" /></button>
      {open.value && <div class="menu-panel">{children}</div>}
    </div>
  );
}

/**
 * A menu at the pointer. Its owner stops drawing it on `close`.
 * @param owner a button that opens and closes it by itself.
 */
export function ContextMenu({ x, y, close, owner, children }: {
  x: number; y: number; close: () => void; owner?: HTMLElement | null; children: ComponentChildren;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, close, owner);
  useEffect(() => {
    addEventListener('blur', close);
    addEventListener('wheel', close, { passive: true });
    return () => { removeEventListener('blur', close); removeEventListener('wheel', close); };
  });
  useLayoutEffect(() => {
    const el = ref.current!;
    el.style.left = `${Math.max(4, Math.min(x, innerWidth - el.offsetWidth - 4))}px`;
    el.style.top = `${Math.max(4, Math.min(y, innerHeight - el.offsetHeight - 4))}px`;
  }, [x, y]);
  return (
    <div class="menu-panel context" ref={ref} onContextMenu={(e) => e.preventDefault()}
      onClick={(e) => { if ((e.target as Element).closest('button:not([aria-disabled=true])')) close(); }}>{children}</div>
  );
}

/**
 * An entry of a menu. Menus always have the same ones, so that each is found where it was the last time.
 * @param not why it cannot be used now, if that is so. It is gray then, and says so when the pointer rests on it.
 */
export function Entry({ run, not, title, keys, children }: {
  run: () => void; not?: string | false | null; title?: string; keys?: string; children: ComponentChildren;
}) {
  // Not really disabled, as not all browsers explain those.
  return <button type="button" aria-disabled={!!not} title={not || title} onClick={() => { if (!not) run(); }}>{children}{keys && <> <kbd>{keys}</kbd></>}</button>;
}

/** The menu that a click with the right button opened. */
const shown = signal<{ x: number; y: number; children: ComponentChildren } | null>(null);
/** Opens a menu at the pointer, in place of the browser's own. Fields keep theirs, to paste. */
export function showMenu(e: MouseEvent, children: ComponentChildren) {
  if ((e.target as Element).closest('input, textarea')) return;
  e.preventDefault();
  e.stopPropagation();
  shown.value = { x: e.clientX, y: e.clientY, children };
}
export const ShownMenu = () => shown.value &&
  <ContextMenu key={`${shown.value.x},${shown.value.y}`} {...shown.value} close={() => { shown.value = null; }} />;

/** A button that opens a menu of its own, also where a panel would cut that off. */
export function MenuButton({ label, children }: { label: string; children: ComponentChildren }) {
  const at = useSignal<{ x: number; y: number } | null>(null);
  const ref = useRef<HTMLButtonElement>(null);
  return <>
    <button class="button" ref={ref} aria-expanded={!!at.value} onClick={() => {
      const box = ref.current!.getBoundingClientRect();
      at.value = at.value ? null : { x: box.left, y: box.bottom + 4 };
    }}>{label}</button>
    {at.value && <ContextMenu {...at.value} owner={ref.current} close={() => { at.value = null; }}>{children}</ContextMenu>}
  </>;
}

/** @param wide leaves room for long texts. */
export function Dialog({ title, close, wide, children }: {
  title: string; close: () => void; wide?: boolean; children: ComponentChildren;
}) {
  return (
    <dialog class={`dialog ${wide ? 'wide' : ''}`} aria-label={title} ref={(d) => { if (d && !d.open) d.showModal(); }}
      onClose={close} onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div class="dialog-body">
        <h2>{title}</h2>
        {children}
      </div>
    </dialog>
  );
}
