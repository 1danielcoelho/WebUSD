// The window that applies API schemas to a prim, and takes them away.
import { useSignal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import { layerNames, revision } from '../app';
import { usd } from '../core/client';
import type { Schemas } from '../core/types';
import { edit, editedLayer } from '../edits';
import { applying } from '../prims';
import { Icon } from './icons';
import { Dialog } from './Popups';
import { explained } from './Tip';

const NAME = /^[\p{L}_][\p{L}\p{N}_]*(:[\p{L}_][\p{L}\p{N}_]*)*$/u;

export function SchemaDialog() {
  return applying.value && <Schemas key={applying.value.on.prim} />;
}

function Schemas() {
  const { on, name } = applying.value!;
  const now = useSignal<Schemas | null>(null);
  const text = useSignal('');
  const error = useSignal('');
  useEffect(() => { void usd.schemas(on.layer, on.prim).then((s) => { now.value = s; }); }, [revision.value]);
  const close = () => { applying.value = null; };
  const set = async (schema: string, isOn: boolean) => {
    const result = await edit({ kind: 'schema', ...on, name: schema, on: isOn });
    error.value = result.ok ? '' : result.error ?? 'USD did not accept this.';
    if (result.ok && isOn) text.value = '';
  };
  const { applied, builtIn, known } = now.value ?? { applied: [], builtIn: [], known: [] };
  const typed = text.value.trim();
  const words = typed.toLowerCase().replace(/:.*/, '').split(/\s+/);
  const shown = known.filter((k) => !applied.includes(k.name) && words.every((w) => k.name.toLowerCase().includes(w)))
    // Those that say nothing about the type of this prim come last.
    .sort((a, b) => +!!a.only - +!!b.only);
  const many = known.find((k) => k.many && k.name === typed.replace(/:.*/, ''));
  const ready = NAME.test(typed) && !applied.includes(typed) && !(many && !typed.includes(':'));
  const about = (s: string) => explained(s, 'API schema', () => usd.schemaDocumentation(s.replace(/:.*/, '')));
  return (
    <Dialog title={`Schemas of ${name}`} close={close}>
      <form class="schemas" onSubmit={(e) => { e.preventDefault(); if (ready) void set(typed, true); }}>
        <h3>Applied</h3>
        <ul class="applied">
          {applied.map((s) => <li key={s}><span class="value" {...about(s)}>{s}</span>
            <button type="button" class="icon-button" title={`Remove ${s}`} aria-label={`Remove ${s}`} onClick={() => void set(s, false)}><Icon name="remove" /></button></li>)}
          {builtIn.map((s) => <li key={s} class="faded"><span class="value" {...about(s)}>{s}</span><small>comes with its type</small></li>)}
          {now.value && !applied.length && !builtIn.length && <li class="none">None so far</li>}
        </ul>
        <h3>Add</h3>
        <input class="field" type="search" aria-label="Schema" autofocus spellcheck={false} value={text.value}
          placeholder="Find a schema, or type the name of your own" onInput={(e) => { text.value = e.currentTarget.value; error.value = ''; }} />
        <div class="choices files">
          {shown.map((k) => <button type="button" key={k.name} aria-pressed={k.name === typed.replace(/:.*/, '')} {...about(k.name)}
            onDblClick={() => { if (!k.many) void set(k.name, true); }}
            onClick={(e) => {
              text.value = k.many ? `${k.name}:` : k.name;
              error.value = '';
              if (k.many) e.currentTarget.closest('form')!.querySelector('input')!.focus();
            }}>{k.name}{k.many ? <small> can be applied many times, each with a name</small> : null}
            {k.only && <small> only for {k.only.join(', ')}</small>}</button>)}
          {now.value && !shown.length && <p class="hint">USD has no schema with this name. You can still apply it, for programs that know it.</p>}
        </div>
        <p class="error" role="alert">{error.value || <span class="none">{many && !ready ? `Type a name after ${many.name}: to tell it from others.` : ''}</span>}</p>
        <div class="buttons">
          <button type="button" onClick={close}>Close</button>
          <button class="primary" disabled={!ready}>Add to {layerNames.value.get(editedLayer.value ?? '')}</button>
        </div>
      </form>
    </Dialog>
  );
}
