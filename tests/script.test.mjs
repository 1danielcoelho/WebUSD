// Checks of the commands that the console runs.
import assert from 'node:assert/strict';
import { before, beforeEach, test } from 'node:test';
import { fromText, runScript, toText } from '../src/core/script.ts';
import { load, open } from './load.mjs';

const ROOT = '/sample/scene.usda', LAYOUT = '/sample/layers/layout.usda';
let usd;
before(async () => { usd = await load(); });
beforeEach(() => {
  usd.closeStage();
  open(usd, ROOT);
});
const run = (code, selected = null) => runScript(usd, code, { selected, time: 1, folder: '/sample' });
const text = (layer) => JSON.parse(usd.layerText(layer, true)).text;
const steps = () => JSON.parse(usd.layers()).steps;

test('reads and writes values as numbers and lists', () => {
  assert.deepEqual(fromText('(1, 2.5, -3e-2)', 'float3'), [1, 2.5, -0.03]);
  assert.deepEqual(fromText('[(1, 2), (3, 4)]', 'float2[]'), [[1, 2], [3, 4]]);
  assert.equal(fromText('(a)', 'string'), '(a)');
  assert.equal(toText([[1, 2], [3, 4]], 'float2[]'), '[(1, 2), (3, 4)]');
  assert.equal(toText(['a', 'b"'], 'token[]'), '["a", "b\\""]');
  assert.equal(toText([1, 2, 3], 'double3'), '(1, 2, 3)');
});

test('a run is one step, however much it does', () => {
  const was = text(ROOT);
  const r = run(`
    for (let i = 0; i < 3; i++) {
      const p = add('Sphere', '/World', 'Dot');
      move(p, [i, 0, 0]);
      set(p + '.radius', get(p + '.radius') / 4);
    }
    print(prims('Dot').length, 'dots');`);
  assert.equal(r.error, undefined);
  assert.deepEqual(r.output, ['3 dots']);
  assert.ok(r.edited);
  assert.equal(steps().length, 1);
  assert.deepEqual(run("get('/World/Dot2.xformOp:translate')").output, ['[2,0,0]']);
  assert.deepEqual(run("get('/World/Dot2.radius')").output, ['0.25']);
  assert.equal(steps().length, 1, 'reading is no step');
  usd.undo();
  assert.equal(text(ROOT), was);
});

test('the example of help() works', () => {
  const help = run('help()').output[0];
  assert.equal(run('prims()').output[0].split('\n')[0], '/World');
  assert.deepEqual(run("prims('Lamp')").output, ['/World/Lights/Lamp']);
  assert.ok(!run("prims('', 'Sphere')").output[0].includes('Lamp'));
  assert.equal(run(help.trim().split('\n').at(-1)).error, undefined);
  assert.deepEqual(run("get('/World/Ball.radius')").output, ['0.6']);
});

test('a run that fails leaves nothing behind', () => {
  const was = text(ROOT);
  for (const [code, why] of [
    ["add('Cube', '/World'); boom()", /boom is not defined/],
    ["layer('layout.usda'); add('Cube', '/World'); set('/World.nope', 1)", /no attribute \/World\.nope/],
    ["add('Cube', '/World'); move('/World/Cube', 'far')", /needs numbers/],
    ["rename('World', 'X')", /is not a path/],
    ['for (', /./],
  ]) {
    assert.match(run(code).error, why, code);
    assert.equal(text(ROOT), was, code);
    assert.equal(steps().length, 0, code);
    assert.equal(JSON.parse(usd.layers()).target, ROOT, code);
  }
});

test('commands for the structure of the scene', () => {
  const r = run(`
    const p = add('Cube', '/World', 'A');
    const q = reparent(rename(p, 'B'), '/World/Lights');
    metadata(q, 'comment', 'hi');
    bind(q, prims('material ')[0]);
    reference(add('Xform', '/World', 'C'), 'assets/crate.usda');
    select(q);
    children('/World/C').length > 0`);
  assert.equal(r.error, undefined);
  assert.equal(r.selected, '/World/Lights/B');
  assert.deepEqual(r.renamed, [['/World/A', '/World/B'], ['/World/B', '/World/Lights/B']]);
  assert.ok(JSON.parse(usd.primInfo('/World/Lights/B', 1)).material.path);
  assert.deepEqual(run("children('/World/C').length > 0").output, ['true']);
  assert.equal(run("remove('/World/Lights/B')").error, undefined);
  assert.equal(run("layer('layout.usda'); add('Cube', '/World', 'InLayout')").error, undefined);
  assert.match(text(LAYOUT), /InLayout/);
});
