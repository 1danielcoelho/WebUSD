// A layer as .usda text, whatever format its file has.
import { useSignal } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { useEffect } from 'preact/hooks';
import { revision } from '../app';
import { usd } from '../core/client';

const TOKENS = /("""[\s\S]*?"""|"(?:[^"\\\n]|\\.)*")|(@[^@\n]*@)|(<[^>\n]*>)|(#.*)|\b(def|over|class|variantSet|variants|references|payload|inherits|specializes|subLayers|prepend|append|delete|add|custom|uniform|rel)\b/g;
const KINDS = ['', 'str', 'asset', 'ref', 'com', 'key'];

function colored(text: string): ComponentChildren[] {
  const out: ComponentChildren[] = [];
  let last = 0;
  for (const m of text.matchAll(TOKENS)) {
    out.push(text.slice(last, m.index));
    out.push(<span class={`t-${KINDS[m.findIndex((g, i) => i > 0 && g !== undefined)]}`}>{m[0]}</span>);
    last = m.index + m[0].length;
  }
  out.push(text.slice(last));
  return out;
}

export function LayerText({ id }: { id: string }) {
  const result = useSignal<{ text: string; elided: number } | null>(null);
  const full = useSignal(false);
  useEffect(() => {
    let live = true;
    result.value = null;
    void usd.layerText(id, full.value).then((r) => { if (live) result.value = r; });
    return () => { live = false; };
  }, [id, full.value, revision.value]);
  if (!result.value) return <div class="layer-text"><p class="hint">Reading layer</p></div>;
  const { text, elided } = result.value;
  return (
    <div class="layer-text">
      {elided > 0 && <p class="note">Long arrays and time samples are cut short.
        <button class="link" onClick={() => { full.value = true; }}>Show everything</button></p>}
      <pre>{text.length < 300_000 ? colored(text) : text}</pre>
    </div>
  );
}
