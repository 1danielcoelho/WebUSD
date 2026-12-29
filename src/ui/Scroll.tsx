// Something to scroll whose bar lies over the content, so that rows go all the way
// to the edge. Like all bars here, it is there whenever there is something to scroll.
import type { ComponentChildren, HTMLAttributes, RefObject } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';

/** @param box gets the element that scrolls, which all other properties are for as well. */
export function Scroll({ box, children, ...rest }: HTMLAttributes<HTMLDivElement> & {
  box?: RefObject<HTMLDivElement | null>; children: ComponentChildren;
}) {
  const own = useRef<HTMLDivElement>(null);
  const ref = box ?? own;
  const content = useRef<HTMLDivElement>(null), bar = useRef<HTMLDivElement>(null);
  const place = () => {
    const el = ref.current, b = bar.current;
    if (!el || !b) return;
    const { clientHeight: seen, scrollHeight: all, scrollTop } = el;
    const height = Math.max(seen * seen / all, 36);
    b.style.display = all > seen + 1 ? '' : 'none';
    b.style.height = `${height}px`;
    b.style.translate = `0 ${(seen - height) * scrollTop / Math.max(all - seen, 1)}px`;
  };
  useLayoutEffect(() => {
    const watch = new ResizeObserver(place);
    watch.observe(ref.current!);
    watch.observe(content.current!);
    ref.current!.addEventListener('scroll', place, { passive: true });
    return () => watch.disconnect();
  }, []);
  const drag = (e: PointerEvent & { currentTarget: HTMLDivElement }) => {
    e.preventDefault();
    const b = e.currentTarget, el = ref.current!;
    const from = el.scrollTop, y = e.clientY;
    const scale = (el.scrollHeight - el.clientHeight) / Math.max(el.clientHeight - b.offsetHeight, 1);
    b.setPointerCapture(e.pointerId);
    b.onpointermove = (m) => { el.scrollTop = from + (m.clientY - y) * scale; };
    b.onlostpointercapture = () => { b.onpointermove = null; };
  };
  return (
    <div class="scroll">
      <div {...rest} ref={ref}><div class="scrolled" ref={content}>{children}</div></div>
      <div class="scrollbar" ref={bar} aria-hidden="true" onPointerDown={drag} onClick={(e) => e.stopPropagation()}
        onWheel={(e) => { ref.current!.scrollTop += e.deltaY; }} />
    </div>
  );
}
