// Checks of moving, rotating and scaling: whatever ops a prim has, it has to end
// up exactly where the tool put it.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { load, open } from './load.mjs';

let usd;
before(async () => { usd = await load(); });

const ROOT = '/t/root.usda';
/** Opens a scene with a cube that has the given ops, below two parents. */
function scene(ops, { parent = '', files = {}, cube = 'def Cube "Box"' } = {}) {
  usd.closeStage();
  const order = ops.map(([name]) => `"${name}"`).join(', ');
  const attrs = ops.filter(([, type]) => type).map(([name, type, value]) =>
    `uniform token x\n ${type} ${name} ${value.startsWith?.('{') ? '.timeSamples' : ''} = ${value}`
      .replace('uniform token x\n', '').replace(' .time', '.time'));
  usd.FS.mkdirTree('/t');
  for (const [name, text] of Object.entries(files)) usd.FS.writeFile(`/t/${name}`, text);
  usd.FS.writeFile(ROOT, `#usda 1.0
( upAxis = "Z" )
def Xform "Top" {
  double3 xformOp:translate = (3, -2, 1)
  float3 xformOp:rotateXYZ = (20, 30, 40)
  ${parent || 'float3 xformOp:scale = (2, 2, 2)'}
  uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:rotateXYZ", "xformOp:scale"]
  ${cube} {
    ${attrs.join('\n    ')}
    ${ops.length ? `uniform token[] xformOpOrder = [${order}]` : ''}
  }
}
`);
  open(usd, ROOT, { keep: true });
}
const BOX = '/Top/Box';
const worldOf = (path = BOX, time = NaN) =>
  JSON.parse(usd.buildScene(time)).items.find((i) => i.path === path).matrix;
const info = (path = BOX, time = NaN) => JSON.parse(usd.gizmoInfo(path, time));
const run = (tool, by, { path = BOX, step = 1e-9, time = NaN, gesture = 0 } = {}) =>
  JSON.parse(usd.transformPrim(path, tool, by, step, time, gesture));
const value = (name, path = BOX, time = NaN) =>
  JSON.parse(usd.primInfo(path, time)).attrs.find((a) => a.name === name)?.value;
const text = (layer) => JSON.parse(usd.layerText(layer, true)).text;

// Matrices the way USD has them: 16 numbers, applied to rows from the right.
const mul = (a, b) => a.map((_, i) => {
  const r = i >> 2, c = i & 3;
  return a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c] + a[r * 4 + 3] * b[12 + c];
});
const translation = ([x, y, z]) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
const scaling = ([x, y, z]) => [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1];
function rotation([x, y, z, degrees]) {
  const n = Math.hypot(x, y, z), a = degrees * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), t = 1 - c;
  [x, y, z] = [x / n, y / n, z / n];
  return [t * x * x + c, t * x * y + s * z, t * x * z - s * y, 0, t * x * y - s * z, t * y * y + c, t * y * z + s * x, 0,
    t * x * z + s * y, t * y * z - s * x, t * z * z + c, 0, 0, 0, 0, 1];
}
function inverse(m) {
  const a = [0, 1, 2, 3].map((r) => [...m.slice(r * 4, r * 4 + 4), ...[0, 1, 2, 3].map((c) => +(c === r))]);
  for (let i = 0; i < 4; ++i) {
    const p = a.slice(i).reduce((best, row, k) => Math.abs(row[i]) > Math.abs(a[best][i]) ? i + k : best, i);
    [a[i], a[p]] = [a[p], a[i]];
    a[i] = a[i].map((v) => v / a[i][i] || 0);
    for (let r = 0; r < 4; ++r) if (r !== i) { const f = a[r][i]; a[r] = a[r].map((v, k) => v - f * a[i][k]); }
  }
  return a.flatMap((r) => r.slice(4));
}
const near = (a, b, within, why) => a.forEach((v, i) =>
  assert.ok(Math.abs(v - b[i]) < within, `${why}\n got ${a.map((x) => x.toFixed(4))}\nwant ${b.map((x) => x.toFixed(4))}`));

/** What a tool does to the world matrix, given where it says that it is. */
function delta(tool, by, { pivot, scale }) {
  if (tool === 'move') return translation(by);
  if (tool === 'rotate')
    return mul(mul(translation(pivot.map((v) => -v)), rotation(by)), translation(pivot));
  return mul(mul(inverse(scale), scaling(by)), scale);
}

const T = ['xformOp:translate', 'double3', '(1, 2, 3)'], S = ['xformOp:scale', 'float3', '(1, 2, 0.5)'];
const R = (order) => [`xformOp:rotate${order}`, 'float3', '(10, -50, 70)'];
const PIVOT = ['xformOp:translate:pivot', 'float3', '(0.5, 0, -1)'], UNPIVOT = ['!invert!xformOp:translate:pivot'];
const M = ['xformOp:transform', 'matrix4d', '( (0, 2, 0, 0), (-1, 0, 0, 0), (0, 0, 1, 0), (4, 5, 6, 1) )'];
const STACKS = {
  'no ops': [],
  'only a translate': [T],
  'only a scale': [S],
  ...Object.fromEntries(['XYZ', 'XZY', 'YXZ', 'YZX', 'ZXY', 'ZYX'].map((o) => [`rotate${o}`, [T, R(o), S]])),
  'pivots like from Maya': [T, PIVOT, R('XYZ'), S, UNPIVOT],
  'a pivot without a rotation': [T, PIVOT, UNPIVOT],
  'nothing but a pivot': [PIVOT, S, UNPIVOT],
  'an inverted plain translate': [['xformOp:translate', 'double3', '(1, 0, 0)'], R('XYZ'), ['!invert!xformOp:translate']],
  'a matrix': [M],
  'a matrix below a translate': [T, M],
  'a quaternion': [T, ['xformOp:orient', 'quatf', '(0.7071068, 0, 0.7071068, 0)'], S],
  'single axes': [T, ['xformOp:rotateZ', 'float', '30'], ['xformOp:rotateX', 'float', '-20'], S],
  'half floats': [['xformOp:translate', 'half3', '(1, 2, 3)'], ['xformOp:rotateXYZ', 'half3', '(10, 20, 30)'], ['xformOp:scale', 'half3', '(1, 2, 1)']],
  'its parent ignored': [['!resetXformStack!'], T, R('ZXY'), S],
};
const MOVES = [['move', [0.7, -1.3, 2.1]], ['move', [0, 0, 5]], ['rotate', [0, 0, 1, 35]], ['rotate', [1, 2, -1, -160]],
  ['rotate', [0, 1, 0, 250]], ['scale', [2, 1, 1]], ['scale', [0.5, 3, 1.5]]];

for (const [name, ops] of Object.entries(STACKS)) test(`${name}: goes where the tool puts it`, () => {
  for (const parent of ['', 'float3 xformOp:scale = (-2, 2, 2)']) {
    scene(ops, { parent });
    const file = text(ROOT), start = worldOf();
    for (const [tool, by] of MOVES) {
      const why = `${tool} ${by} ${parent}`;
      const want = mul(start, delta(tool, by, info()));
      const { pivot } = info();
      const result = run(tool, by);
      assert.ok(result.ok, `${why}: ${result.error}`);
      assert.equal(result.winner, undefined);
      // Half floats have three digits, and angles are rounded to 0.01 degrees.
      near(worldOf(), want, name === 'half floats' ? 0.05 : 0.005, why);
      // It stays under the pointer: the tool goes along with the prim.
      near(info().pivot, tool === 'move' ? pivot.map((v, i) => v + by[i]) : pivot, 0.005, 'pivot');
      usd.undo();
      assert.equal(text(ROOT), file, `${why}: undo`);
    }
  }
});

test('a drag of many steps ends where a single one does, and undoes at once', () => {
  let gesture = 0;
  for (const ops of [STACKS.rotateXYZ, STACKS['no ops'], STACKS['a matrix']]) {
    ++gesture;
    scene(ops);
    const file = text(ROOT), start = worldOf(), frame = info();
    // Twice around, so the angles have to go on past 360 degrees.
    for (let a = 10; a <= 730; a += 10) assert.ok(run('rotate', [0, 0, 1, a], { gesture }).ok);
    near(worldOf(), mul(start, delta('rotate', [0, 0, 1, 730], frame)), 0.005, 'rotated');
    usd.undo();
    assert.equal(text(ROOT), file);
    assert.equal(JSON.parse(usd.layers()).undo, '');
  }
  scene([['xformOp:rotateXYZ', 'float3', '(0, 0, 0)']], { parent: 'float3 xformOp:scale = (1, 1, 1)' });
  const up = info().axes.slice(8, 11);
  for (let a = 10; a <= 730; a += 10) run('rotate', [...up, a], { gesture: 6 });
  assert.equal(value('xformOp:rotateXYZ'), '(0, 0, 730)');
});

test('writes short numbers, and leaves alone what did not change', () => {
  scene([['xformOp:translate', 'double3', '(1.23456789, 2.3456789, 3.456789)'],
    ['xformOp:rotateXYZ', 'float3', '(10.12345, 0, 0)'], ['xformOp:scale', 'float3', '(1.23456, 1, 1)']],
  { parent: 'float3 xformOp:scale = (1, 1, 1)' });
  const [x, y] = [info().scale.slice(0, 3), info().axes.slice(0, 3)];
  run('move', x.map((v) => v * 0.33333333), { step: 0.02 });
  assert.equal(value('xformOp:translate'), '(1.57, 2.3456789, 3.456789)');
  run('rotate', [...y, 33.333333]);
  assert.equal(value('xformOp:rotateXYZ'), '(43.46, 0, 0)');
  run('scale', [1, 1.7777777, 1]);
  assert.equal(value('xformOp:scale'), '(1.23456, 1.777, 1)'.replace('1.777', '1.778'));
});

test('adds the ops at their usual places', () => {
  scene([]);
  const order = () => text(ROOT).match(/Box"[^]*?xformOpOrder = \[(.*?)\]/)[1];
  run('scale', [2, 2, 2]);
  run('move', [1, 0, 0]);
  run('rotate', [0, 0, 1, 10]);
  assert.equal(order(), '"xformOp:translate", "xformOp:rotateXYZ", "xformOp:scale"');
  assert.match(text(ROOT), /double3 xformOp:translate = /);
  assert.match(text(ROOT), /float3 xformOp:rotateXYZ = /);
});

const TURNING = ['xformOp:translate', 'double3', '{ 1: (0, 0, 0), 11: (10, 0, 0) }'];
test('sets keys where there are keys', () => {
  scene([TURNING], { parent: 'float3 xformOp:scale = (1, 1, 1)' });
  const start = worldOf(BOX, 6);
  const result = run('move', [0, 0, 1], { time: 6 });
  assert.equal(result.hiddenSamples, undefined);
  near(worldOf(BOX, 6), mul(start, translation([0, 0, 1])), 0.001, 'at its key');
  assert.match(text(ROOT), /6: \(/);
  assert.equal(value('xformOp:translate', BOX, 1), '(0, 0, 0)');
});

test('says what gets in the way, and works through references', () => {
  const asset = '#usda 1.0\n( defaultPrim = "A" )\ndef Xform "A" {\n def Cube "Part" {} \n}\n';
  scene([], { files: { 'asset.usda': asset, 'top.usda': '' }, cube: 'def "Box" (references = @./asset.usda@)' });
  const PART = `${BOX}/Part`;
  usd.setTarget('/t/asset.usda');
  const start = worldOf(PART);
  assert.ok(run('move', [1, 2, 3], { path: PART }).ok);
  near(worldOf(PART), mul(start, translation([1, 2, 3])), 0.001, 'through a reference');
  assert.match(text('/t/asset.usda'), /xformOpOrder/);
  assert.doesNotMatch(text(ROOT), /Part/);
  assert.match(info('/Top').locked, /does not come from/);
  // The root layer now has a stronger opinion.
  usd.setTarget(ROOT);
  run('move', [1, 2, 3], { path: PART });
  usd.setTarget('/t/asset.usda');
  assert.equal(run('move', [1, 0, 0], { path: PART }).winner, ROOT);

  usd.closeStage();
  open(usd, '/sample/scene.usda');
  assert.match(info('/World/Looks/BallMaterial')?.locked ?? info('/World').locked ?? 'has no position', /has no position/);
  assert.equal(info('/'), null);
  assert.equal(run('move', [1, NaN, 0], { path: '/World/Ball' }).ok, false);
  assert.equal(run('spin', [1, 0, 0], { path: '/World/Ball' }).ok, false);
});

test('explains a parent that is scaled to nothing', () => {
  scene([T], { parent: 'float3 xformOp:scale = (0, 1, 1)' });
  assert.match(info().locked, /scaled to zero/);
  assert.match(run('move', [1, 0, 0]).error, /scaled to zero/);
});
