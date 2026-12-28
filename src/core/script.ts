// The language of the console: JavaScript with a few commands for the scene. It
// runs in the worker, right next to USD, so that nothing needs an `await`.
import type { EditResult } from './types';

/** What the commands need of the core. An empty layer means the composed scene. */
export interface ScriptCore {
  setTarget(layer: string): void;
  layers(): string;
  setValue(layer: string, prim: string, name: string, text: string, time: number, gesture: number): string;
  setMetadata(layer: string, prim: string, key: string, text: string, gesture: number): string;
  setVariant(layer: string, prim: string, set: string, name: string): string;
  setTargets(layer: string, prim: string, name: string, targets: string[]): string;
  bindMaterial(prim: string, material: string): string;
  addPrim(layer: string, parent: string, name: string, type: string, asset: string): string;
  renamePrim(layer: string, prim: string, name: string): string;
  reparentPrim(layer: string, prim: string, parent: string, time: number): string;
  deletePrim(prim: string): string;
  addReference(layer: string, prim: string, list: string, asset: string, path: string): string;
  transformPrim(prim: string, tool: string, by: number[], step: number, time: number, gesture: number): string;
  attributeType(layer: string, prim: string, name: string): string;
  valueText(layer: string, prim: string, name: string, time: number): string;
  findRows(layer: string, query: string, limit: number): string;
  primChildren(path: string): string;
  primInfo(path: string, time: number): string;
  beginGroup(label: string): void;
  endGroup(keep: boolean): void;
}
export interface ScriptResult {
  error?: string;
  /** What it printed, and at last what it came to. */
  output: string[];
  /** Whether it changed something. */
  edited: boolean;
  /** Set if the script selected something. */
  selected?: string;
  renamed: [from: string, to: string][];
}

type Value = string | number | boolean | Value[];

const HELP = `Everything here is JavaScript. One run is one step to undo, and changes nothing if it fails.
Changes go to the layer with the pencil.

prims(words, type)         paths of the prims with these words in their name or type. The type is
                           exact. Both are optional
children(path)             paths of the prims below one
get('/World/Ball.radius')  the value of an attribute
set('/World/Ball.radius', 0.5)
move(path, [x, y, z])      moves by this much, along the axes of the scene
rotate(path, [x, y, z], degrees)   around this axis of the scene
scale(path, 2)             or [x, y, z]
add('Cube', '/World', 'Name')      gives the path of the new prim. Only the type is needed
rename(path, 'Name')       reparent(path, '/World/Other')      remove(path)
reference(path, 'assets/tree.usda', '/Prim')   the last one is optional
bind(path, material)       variant(path, 'set', 'name')        metadata(path, 'kind', 'component')
target(path + '.name', [paths])    sets a relationship
layer('layout.usda')       makes edits go to another layer
select(path)               print(anything)
selected, time             the selected prim, and the time that is shown

for (const p of prims('', 'Sphere')) set(p + '.radius', get(p + '.radius') * 2)`;

const isText = (type: string) => /^(string|token|asset)$/.test(type);

/** The text of a value as USD has it, as something to calculate with. */
export function fromText(text: string, type: string): Value {
  if (isText(type)) return text;
  if (type === 'bool') return text === 'true';
  try {
    return JSON.parse(text.replaceAll('(', '[').replaceAll(')', ']').replace(/(?<![\w.])-?inf|nan/g, 'null'));
  } catch {
    return text;
  }
}
/** The other way round. Strings are taken to be USD's own text already. */
export function toText(value: Value, type: string): string {
  if (!Array.isArray(value)) return String(value);
  const plain = type.replace('[]', '');
  const tuple = (v: Value): string => Array.isArray(v) ? `(${v.map(tuple).join(', ')})`
    : plain === 'asset' ? `@${v}@` : isText(plain) ? JSON.stringify(v) : String(v);
  return type.endsWith('[]') ? `[${value.map(tuple).join(', ')}]` : tuple(value);
}

const show = (v: unknown): string => typeof v === 'string' ? v
  : Array.isArray(v) && v.length && v.every((x) => typeof x === 'string') ? v.length > 200
    ? `${v.slice(0, 200).join('\n')}\n… and ${v.length - 200} more` : v.join('\n')
  : typeof v === 'function' ? `${v.name}() is a command. help() lists them all.`
  : JSON.stringify(v) ?? String(v);

/** @param mount what paths of files start with, for those relative to the scene. */
export function runScript(core: ScriptCore, code: string, now: { selected: string | null; time: number; folder: string }): ScriptResult {
  const out: ScriptResult = { output: [], edited: false, renamed: [] };
  const done = (json: string): EditResult => {
    const result: EditResult = JSON.parse(json);
    if (!result.ok) throw new Error(result.error);
    out.edited = true;
    return result;
  };
  const path = (p: unknown): string => {
    if (typeof p !== 'string' || !p.startsWith('/')) throw new Error(`${show(p)} is not a path. Paths look like '/World/Ball'.`);
    return p;
  };
  const property = (p: unknown): [prim: string, name: string] => {
    const at = path(p).lastIndexOf('.');
    if (at < 0) throw new Error(`${p} has no property. It has to look like '/World/Ball.radius'.`);
    return [(p as string).slice(0, at), (p as string).slice(at + 1)];
  };
  const typeOf = (p: unknown) => {
    const [prim, name] = property(p);
    const type = core.attributeType('', prim, name);
    if (!type) throw new Error(`There is no attribute ${p}.`);
    return { prim, name, type };
  };
  const by = (tool: string, p: unknown, v: number[]) => {
    if (v.some((x) => typeof x !== 'number' || !Number.isFinite(x))) throw new Error(`${tool}() needs numbers, not ${show(v)}.`);
    done(core.transformPrim(path(p), tool, v, 1e-6, now.time, 0));
  };
  const before: string = JSON.parse(core.layers()).target;

  const commands = {
    help: () => HELP,
    print: (...values: unknown[]) => { out.output.push(values.map(show).join(' ')); },
    prims: (words = '', type = ''): string[] => {
      const paths: string[] = JSON.parse(core.findRows('', `${words} ${type}`.trim(), 1e6)).paths;
      return type ? paths.filter((p) => JSON.parse(core.primInfo(p, now.time)).type === type) : paths;
    },
    children: (p: string): string[] => JSON.parse(core.primChildren(path(p))).map((r: { path: string }) => r.path),
    get(p: string, time = now.time): Value | null {
      const { prim, name, type } = typeOf(p);
      const text: string | null = JSON.parse(core.valueText('', prim, name, time));
      if (text === null) throw new Error(`${p} is too long to read here.`);
      return text === '' && !isText(type) ? null : fromText(text, type);
    },
    set(p: string, value: Value, time = now.time) {
      const { prim, name, type } = typeOf(p);
      done(core.setValue('', prim, name, toText(value, type), time, 0));
    },
    move: (p: string, v: number[]) => by('move', p, [...v]),
    rotate: (p: string, axis: number[], degrees: number) => by('rotate', p, [...axis, degrees]),
    scale: (p: string, v: number | number[]) => by('scale', p, Array.isArray(v) ? v : [v, v, v]),
    add: (type: string, parent = '/', name = type || 'Prim') => done(core.addPrim('', path(parent), name, type, '')).prim,
    rename(p: string, name: string) {
      const to = done(core.renamePrim('', path(p), name)).prim!;
      out.renamed.push([p, to]);
      return to;
    },
    reparent(p: string, parent: string) {
      const to = done(core.reparentPrim('', path(p), path(parent), now.time)).prim!;
      out.renamed.push([p, to]);
      return to;
    },
    remove: (p: string) => { done(core.deletePrim(path(p))); },
    reference(p: string, file: string, prim = '') {
      done(core.addReference('', path(p), 'references', /^(\/|\.|\w+:)/.test(file) || !file ? file : `${now.folder}/${file}`, prim));
    },
    bind: (p: string, material: string) => { done(core.bindMaterial(path(p), material && path(material))); },
    variant: (p: string, set: string, name: string) => { done(core.setVariant('', path(p), set, name)); },
    metadata: (p: string, key: string, value: Value) => { done(core.setMetadata('', path(p), key, String(value), 0)); },
    target: (p: string, targets: string | string[]) => { done(core.setTargets('', ...property(p), [targets].flat())); },
    layer(name: string) {
      const all = JSON.parse(core.layers());
      const ids: string[] = [];
      const visit = (l: { id: string; children?: never[] }) => { ids.push(l.id); l.children?.forEach(visit); };
      [...all.stack, ...all.others].forEach(visit);
      const hit = ids.find((id) => id === name) ?? ids.find((id) => id.endsWith(`/${name}`));
      if (!hit) throw new Error(`There is no layer called ${name}.`);
      core.setTarget(hit);
      if (JSON.parse(core.layers()).target !== hit) throw new Error(`${name} cannot be edited.`);
      out.edited = true;
    },
    select: (p: string) => { out.selected = path(p); },
  };

  const names = [...Object.keys(commands), 'selected', 'time'];
  const values = [...Object.values(commands), now.selected, now.time];
  core.beginGroup(`Run ${code.trim().split('\n')[0].slice(0, 60)}`);
  let ok = false;
  try {
    let run: (...a: unknown[]) => unknown;
    try {
      run = new Function(...names, `"use strict"; return (\n${code}\n);`) as typeof run;
    } catch {
      run = new Function(...names, `"use strict";\n${code}`) as typeof run;
    }
    const result = run(...values);
    if (result !== undefined) out.output.push(show(result));
    ok = true;
  } catch (e) {
    out.error = (e as Error)?.message ?? String(e);
  } finally {
    core.endGroup(ok);
    if (!ok) {
      core.setTarget(before);
      out.renamed = [];
      delete out.selected;
    }
  }
  return out;
}
