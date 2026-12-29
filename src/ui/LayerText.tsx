// A layer as .usda text, to read and to change. Lies over the 3D view.
import { signal } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';
import { drafts, isLocked, log, progress, revision, setDraft, textError } from '../app';
import { usd } from '../core/client';
import { applyText } from '../edits';
import type { TextEditor } from './TextEditor';

/** The editor that is open. */
let editor: TextEditor | null = null;
/** Set if the layer was changed elsewhere while there is a text that was not applied. */
const stale = signal(false);
/** Set in place of a text that would be too large for a web page. */
const tooLarge = signal(0);

/** The buttons for a text that was changed. */
export function TextButtons({ id }: { id: string }) {
  if (!drafts.value.has(id)) return isLocked(id) ? <span class="tag" title="Layers inside of a .usdz cannot be edited">read-only</span> : null;
  return <>
    <button class="primary apply" title="Puts the text into the layer (Ctrl+Enter)" onClick={() => void applyText(id)}>Apply changes</button>
    <button class="apply plain" title="Goes back to what the layer says" onClick={() => { textError.value = null; editor?.revert(); }}>Discard</button>
    {stale.value && <span class="tag bad" title="Applying the text takes back what was changed elsewhere in the meantime.">The layer has changed since</span>}
  </>;
}

export function LayerText({ id }: { id: string }) {
  const host = useRef<HTMLDivElement>(null);
  const error = textError.value?.id === id ? textError.value : null;
  const now = useRef(id);
  now.current = id;
  useEffect(() => {
    const find = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'f' && !(e.target as Element).closest('.cm-editor, dialog')) { e.preventDefault(); editor?.find(); }
    };
    addEventListener('keydown', find);
    return () => {
      removeEventListener('keydown', find);
      editor?.destroy();
      editor = null;
    };
  }, []);
  useEffect(() => {
    let live = true;
    const slow = setTimeout(() => { progress.value = 'Writing the layer as text'; }, 300);
    void (async () => {
      const [{ TextEditor }, { text, size }] = await Promise.all([import('./TextEditor'), usd.layerText(id)]);
      if (!live) return;
      tooLarge.value = text === null ? size : 0;
      if (text === null) return;
      editor ??= new TextEditor(host.current!, setDraft, () => void applyText(now.current));
      editor.show(id, text, isLocked(id), drafts.peek().get(id) ?? null);
      stale.value = editor.isStale;
    })().catch((e) => log('error', `The text of this layer could not be shown. ${e.message}`))
      .finally(() => { clearTimeout(slow); if (progress.peek() === 'Writing the layer as text') progress.value = ''; });
    return () => { live = false; };
  }, [id, revision.value]);
  useEffect(() => { if (error?.line) editor?.goTo(error.line, error.column ?? 1); }, [error]);
  return (
    <div class="layer-text">
      <div class="text-host" ref={host} hidden={tooLarge.value > 0} />
      {tooLarge.value > 0 && <p class="hint">As text, this layer would have about {Math.round(tooLarge.value / 1e6).toLocaleString()} million
        characters, which is more than a web page can show.</p>}
      {error && <p class="text-error" role="alert">{error.text}</p>}
    </div>
  );
}
