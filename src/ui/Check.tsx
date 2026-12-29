// The window that lists what USD's own rules find wrong with the scene.
import { signal, useSignal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import { fileName, focusLayer, layer, layerNames, selectRow, shortPath, viewport } from '../app';
import { usd } from '../core/client';
import type { FindingGroup, Findings } from '../core/types';
import { edit, editedLayer } from '../edits';
import { Dialog } from './Popups';

export const checking = signal(false);
export const CheckDialog = () => checking.value ? <Check /> : null;

const LEVELS = ['error', 'warning', 'info'];
const TITLES: Record<string, string> = {
  MissingFile: 'Files that are not there', LongPath: 'Files with paths that are too long for the browser', MissingDefaultPrim: 'No defaultPrim',
  MissingMetersPerUnitMetadata: 'No metersPerUnit', MissingUpAxisMetadata: 'No upAxis',
  MissingMaterialBindingAPI: 'Bound to a material without MaterialBindingAPI', MissingSkelBindingAPI: 'Bound to a skeleton without SkelBindingAPI',
};
/** What can be repaired, and how. */
const FIXES: Record<string, string> = {
  MissingDefaultPrim: 'Makes the first prim at the top the default one',
  MissingMaterialBindingAPI: 'Applies the schema to all of them', MissingSkelBindingAPI: 'Applies the schema to all of them',
};
const count = (n: number) => n.toLocaleString('en');
/** "MissingFamilyName" as "Missing family name". */
const titleOf = ({ name }: FindingGroup) => TITLES[name] ??
  name.replace(/(?<=[a-z])(?=[A-Z])/g, ' ').replace(/(?<=. )[A-Z](?=[a-z])/g, (c) => c.toLowerCase()).replace(/^./, (c) => c.toUpperCase());
/** What it says, without repeating the path that is next to it. */
const textOf = ({ path, text }: FindingGroup['first'][number]) => {
  const plain = path ? text.replaceAll(`<${path}>`, 'it').replaceAll(path, 'it')
    .replace(/\b(prim|gprim|attribute|relationship|property) it\b/gi, '$1') : text;
  return plain[0].toUpperCase() + plain.slice(1);
};

const asText = (groups: FindingGroup[]) => [`${fileName.value}: ${total(groups)}`, ...groups.map((g) =>
  `${g.level.toUpperCase()}  ${titleOf(g)} (${g.count})\n${g.docs}\n${g.first.map((f) => `  ${f.path || (f.layer && shortPath(f.layer)) || '/'}\n    ${f.text}`).join('\n')}` +
  (g.count > g.first.length ? `\n  … and ${g.count - g.first.length} more` : ''))].join('\n\n');
const total = (groups: FindingGroup[]) => LEVELS.slice(0, 2).map((level) => {
  const n = groups.filter((g) => g.level === level).reduce((sum, g) => sum + g.count, 0);
  return `${count(n)} ${level}${n === 1 ? '' : 's'}`;
}).join(', ');

function Check() {
  const now = useSignal<Findings | null>(null);
  const error = useSignal('');
  /** The groups of which all is shown that there is. */
  const whole = useSignal<ReadonlySet<string>>(new Set());
  const run = useSignal(0);
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        for (let found = await usd.check(true, 100); live; found = await usd.check(false, 250)) {
          now.value = found;
          if (found.groups) return;
        }
      } catch (e) {
        error.value = (e as Error).message;
      }
    })();
    return () => { live = false; };
  }, [run.value]);
  const close = () => { checking.value = false; };
  const groups = now.value?.groups?.toSorted((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level) || b.count - a.count);
  const show = async ({ path, layer: id }: FindingGroup['first'][number]) => {
    close();
    const prim = path.replace(/\.[^/]*$/, '');
    if (!path && id) return focusLayer(id);
    if (layer.value) await focusLayer(null);
    await selectRow(prim || null);
    if (prim) viewport.frame(prim);
  };
  const fix = async (g: FindingGroup) => {
    const result = await edit({ kind: 'fix', name: g.name });
    error.value = result.ok ? '' : result.error ?? 'USD could not fix this.';
    if (result.ok) run.value++;
  };
  const { done = 0, total: all = 0 } = now.value ?? {};
  return (
    <Dialog title="Check the stage" close={close} wide>
      <p class="check-line" role="status">{groups ? <><b>{total(groups)}</b> in {count(all)} prims, by the rules of usdchecker</>
        : <>Checking{all > 0 && ` ${count(done)} of ${count(all)} prims`}…</>}</p>
      <div class="check-progress"><i style={{ width: `${groups ? 100 : all ? done / all * 100 : 0}%` }} /></div>
      <div class="findings">
        {groups?.map((g) => {
          const id = g.rule + g.name, texts = g.first.map(textOf);
          // Where all say the same, once is enough.
          const same = g.first.length > 1 && texts.every((t) => t === texts[0]);
          const some = whole.value.has(id) ? g.first : g.first.slice(0, 5);
          return <section key={id}>
            <h3><span class={`level ${g.level}`}>{g.level}</span>{titleOf(g)} <small>{count(g.count)}</small><span class="space" />
              {FIXES[g.name] && <button class="button" title={`${FIXES[g.name]}, in ${g.name === 'MissingDefaultPrim' ? 'the root layer' : layerNames.value.get(editedLayer.value ?? '')}`}
                onClick={() => void fix(g)}>Fix</button>}</h3>
            <p>{g.docs}{same && <><br />{texts[0]}</>}</p>
            <div class="top-list">{some.map((f, i) => <button key={i} title={`${f.text}\nClick to go there`} onClick={() => void show(f)}>
              <span><span class="one-line keep-end"><bdi>{f.path || (f.layer ? shortPath(f.layer) : 'The whole scene')}</bdi></span>{!same && <small>{texts[i]}</small>}</span></button>)}</div>
            {g.count > some.length && (some.length < g.first.length
              ? <button class="link" onClick={() => { whole.value = new Set([...whole.value, id]); }}>Show {g.first.length < g.count ? `the first ${count(g.first.length)}` : `all ${count(g.count)}`}</button>
              : <small>… and {count(g.count - g.first.length)} more</small>)}
          </section>;
        })}
      </div>
      <p class="error" role="alert">{error.value}</p>
      <div class="buttons">
        <button disabled={!groups?.length} onClick={() => void navigator.clipboard.writeText(asText(groups!))}>Copy as text</button>
        <button class="primary" onClick={close}>Close</button>
      </div>
    </Dialog>
  );
}
