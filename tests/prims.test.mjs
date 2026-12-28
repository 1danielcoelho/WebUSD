// Checks of adding, renaming and deleting prims, and of references.
import assert from 'node:assert/strict';
import { before, beforeEach, test } from 'node:test';
import { load, open } from './load.mjs';

const ROOT = '/sample/scene.usda', LAYOUT = '/sample/layers/layout.usda',
  ANIMATION = '/sample/layers/animation.usda', CRATE = '/sample/assets/crate.usda',
  LIGHTING = '/sample/layers/lighting.usda', TENTACLE = '/sample/assets/tentacle.usda';
let usd;
before(async () => { usd = await load(); });
beforeEach(() => {
  usd.closeStage();
  open(usd, ROOT);
});
const text = (layer) => JSON.parse(usd.layerText(layer, true)).text;
const all = () => [ROOT, LAYOUT, ANIMATION, CRATE, LIGHTING, TENTACLE].map(text);
const prim = (path) => JSON.parse(usd.primInfo(path, 1));
const kids = (path) => JSON.parse(usd.primChildren(path)).map((r) => r.name);
const add = (...a) => JSON.parse(usd.addPrim(...a));
const rename = (...a) => JSON.parse(usd.renamePrim(...a));
const remove = (...a) => JSON.parse(usd.deletePrim(...a));
const refer = (...a) => JSON.parse(usd.addReference(...a));
const unrefer = (...a) => JSON.parse(usd.removeReference(...a));
const undoes = (before) => {
  usd.undo();
  assert.deepEqual(all(), before);
  assert.deepEqual(JSON.parse(usd.layers()).unsaved, []);
};

test('adds prims to the edit target, with a free name', () => {
  const before = all();
  assert.deepEqual(add('', '/World', 'Cube', 'Cube', ''), { ok: true, prim: '/World/Cube', spec: '/World/Cube' });
  assert.equal(add('', '/World', 'Cube', 'Cube', '').prim, '/World/Cube1');
  assert.equal(prim('/World/Cube1').type, 'Cube');
  assert.match(text(ROOT), /def Cube "Cube1"/);
  usd.undo();
  undoes(before);
  // One that another layer has is taken as well.
  assert.equal(add('', '/World', 'Ball', 'Xform', '').prim, '/World/Ball1');
  undoes(before);
  assert.equal(add('', '/', 'Other', '', '').prim, '/Other');
  undoes(before);
  assert.match(add('', '/World', '2 cubes', 'Cube', '').error, /cannot be the name/);
  assert.match(add('', '/World/Nothing', 'A', 'Cube', '').error, /no such prim/);
});

test('adds prims to a layer, and inside of variants', () => {
  const before = all();
  assert.equal(add(LAYOUT, '/World', 'Tree', 'Xform', '').spec, '/World/Tree');
  assert.match(text(LAYOUT), /def Xform "Tree"/);
  undoes(before);
  assert.equal(add(CRATE, '/Crate{finish=wood}', 'Nail', 'Cone', '').spec, '/Crate{finish=wood}Nail');
  assert.equal(prim('/World/CrateA/Nail').type, 'Cone');
  undoes(before);
});

test('adds prims through a reference', () => {
  const before = all();
  usd.setTarget(CRATE);
  const at = add('', '/World/CrateA', 'Lid', 'Cube', '');
  assert.deepEqual(at, { ok: true, prim: '/World/CrateA/Lid', spec: '/Crate/Lid' });
  assert.equal(prim('/World/CrateB/Lid').type, 'Cube');
  assert.match(add('', '/', 'A', 'Cube', '').error, /top would not show up/);
  usd.setTarget(ROOT);
  undoes(before);
});

test('adds a prim with a reference to a file', () => {
  const before = all();
  usd.setTarget(LAYOUT);
  assert.equal(add('', '/World', 'crate', 'Xform', CRATE).prim, '/World/crate');
  assert.match(text(LAYOUT), /def Xform "crate" \(\s*prepend references = @\.\.\/assets\/crate\.usda@\s*\)/);
  assert.ok(kids('/World/crate').length);
  usd.setTarget(ROOT);
  undoes(before);
});

test('renames in every layer, along with what points there', () => {
  const before = all();
  const result = rename('', '/World/Ball', 'Sun');
  assert.ok(result.ok, result.error);
  assert.equal(result.prim, '/World/Sun');
  assert.deepEqual(result.layers.sort(), [ROOT, ANIMATION].sort());
  assert.ok(kids('/World').includes('Sun') && !kids('/World').includes('Ball'));
  assert.match(text(ROOT), /over "Sun"/);
  assert.match(text(ANIMATION), /def Sphere "Sun"/);
  undoes(before);
  // Materials keep their hold, and the root prim stays the default.
  const binding = () => JSON.stringify(prim('/World/Floor')?.rels ?? '');
  const had = binding();
  assert.ok(rename('', '/World', 'Stage').ok);
  assert.equal(JSON.parse(usd.stageInfo()).defaultPrim, '/Stage');
  assert.deepEqual(kids('/').filter((k) => k === 'World'), []);
  assert.equal(JSON.stringify(prim('/Stage/Floor').rels), had.replaceAll('/World/', '/Stage/'));
  undoes(before);
  assert.match(rename('', '/World/Ball', 'Floor').error, /already is a prim called Floor/);
  assert.match(rename('', '/World/Ball', 'a b').error, /cannot be the name/);
});

test('renames what comes through a reference in the layer it comes from', () => {
  const before = all();
  const child = 'Rig';
  assert.match(rename('', `/World/Tentacle/${child}`, 'Body').error, /comes from tentacle_geo\.usda/);
  assert.match(remove(`/World/Tentacle/${child}`).error, /deleted in there/);
  // An "over" in the scene has to follow.
  usd.setValue('', `/World/Tentacle/${child}`, 'visibility', 'invisible', NaN, 0);
  usd.setTarget(TENTACLE);
  const result = rename('', `/World/Tentacle/${child}`, 'Body');
  assert.ok(result.ok, result.error);
  assert.ok(result.layers.includes(TENTACLE) && result.layers.includes(ROOT), String(result.layers));
  assert.ok(kids('/World/Tentacle').includes('Body'));
  assert.match(text(ROOT), /over "Body"/);
  usd.undo();
  usd.undo();
  assert.deepEqual(all(), before);
  usd.setTarget(CRATE);
  assert.match(rename('', '/World/CrateA/Box', 'Body').error, /a variant or a reference above/);
  // The prim that has the reference is still the scene's own.
  assert.deepEqual(rename('', '/World/CrateA', 'Box').layers, [LAYOUT]);
  undoes(before);
});

test('deletes a prim from every layer', () => {
  const before = all();
  const result = remove('/World/Ball');
  assert.deepEqual(result.layers.sort(), [ROOT, ANIMATION].sort());
  assert.ok(!kids('/World').includes('Ball'));
  undoes(before);
  assert.ok(JSON.parse(usd.removePrim(ROOT, '/World/Ball')).ok);
  assert.ok(kids('/World').includes('Ball'));
  assert.doesNotMatch(text(ROOT), /Ball/);
  undoes(before);
});

test('adds and removes references', () => {
  const before = all();
  assert.deepEqual(refer('', '/World/Ball', 'references', CRATE, ''), { ok: true, value: '@./assets/crate.usda@' });
  assert.ok(kids('/World/Ball').length);
  const mine = () => prim('/World/Ball').references.filter((r) => r.own);
  assert.equal(mine()[0].list[0].items[0].layer, CRATE);
  assert.ok(refer('', '/World/Ball', 'payload', TENTACLE, '/Tentacle').ok);
  assert.equal(mine().length, 2);
  assert.equal(mine()[1].list[0].items[0].path, '/Tentacle');
  assert.match(unrefer('', '/World/Ball', 'references', 'prepend', 3).error, /no such reference/);
  assert.ok(unrefer('', '/World/Ball', 'references', 'prepend', 0).ok);
  assert.ok(unrefer('', '/World/Ball', 'payload', 'prepend', 0).ok);
  assert.equal(mine().length, 0);
  assert.equal(text(ROOT), before[0]);
  usd.undo();
  assert.equal(mine().length, 1);
  usd.undo(); usd.undo();
  undoes(before);
  // In a layer: what is there goes, and typed paths stay as they are.
  assert.ok(prim('/World/CrateA').references.some((r) => r.in === LAYOUT && !r.own));
  const spec = () => JSON.parse(usd.specInfo(LAYOUT, '/World/CrateA', '')).references;
  usd.setTarget(LAYOUT);
  assert.equal(spec()[0].own, true);
  assert.ok(refer(LAYOUT, '/World/CrateA', 'references', 'https://a.example/b.usd', '/X').ok);
  assert.match(text(LAYOUT), /@https:\/\/a\.example\/b\.usd@<\/X>/);
  usd.setTarget(ROOT);
  undoes(before);
  assert.match(refer('', '/World/Ball', 'references', '', '/World').error, /itself/);
  assert.match(refer('', '/World/Ball', 'references', ROOT, '').error, /itself/);
  assert.match(refer('', '/World/Ball', 'references', '', 'World').error, /has to look like/);
  assert.match(refer('', '/World/Ball', 'references', '', '').error, /Choose/);
  assert.ok(refer('', '/World/Ball', 'references', '', '/World/CrateB').ok);
  undoes(before);
});

test('random changes to prims can all be undone and redone', () => {
  const before = all();
  let seed = 7;
  const random = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const paths = () => {
    const out = [];
    const visit = (p) => { for (const k of kids(p)) { const q = p === '/' ? `/${k}` : `${p}/${k}`; out.push(q); if (out.length < 60) visit(q); } };
    visit('/');
    return out;
  };
  let done = 0;
  const states = [before];
  for (let i = 0; i < 120; ++i) {
    usd.setTarget([ROOT, LAYOUT, CRATE, ANIMATION][random(4)]);
    const list = paths(), path = list[random(list.length)];
    const result = [
      () => add('', path, ['A', 'B', 'Ball'][random(3)], ['Cube', 'Xform', ''][random(3)], random(4) ? '' : CRATE),
      () => rename('', path, `N${random(30)}`),
      () => random(3) ? { ok: false } : remove(path),
      () => refer('', path, random(2) ? 'payload' : 'references', CRATE, ''),
    ][random(4)]();
    if (!result.ok) continue;
    states.push(all());
    ++done;
  }
  assert.ok(done > 40, `only ${done} went through`);
  for (let i = done; i--;) {
    usd.undo();
    assert.deepEqual(all(), states[i], `undo of step ${i + 1}`);
  }
  for (let i = 1; i <= done; ++i) {
    usd.redo();
    assert.deepEqual(all(), states[i], `redo of step ${i}`);
  }
});

const reparent = (...a) => JSON.parse(usd.reparentPrim(...a));
const worldOf = (path, time = 1) => JSON.parse(usd.buildScene(time)).items.find((i) => i.path === path).matrix;
const near = (a, b, why) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-4, `${why}\n got ${a}\nwant ${b}`));

test('moves prims to another parent, in place and with what points there', () => {
  const before = all();
  // A crate that is moved and turned, and a ball with keys.
  const ball = worldOf('/World/Ball', 30);
  const result = reparent('', '/World/Ball', '/World/CrateA', 30);
  assert.ok(result.ok, result.error);
  assert.equal(result.prim, '/World/CrateA/Ball');
  near(worldOf('/World/CrateA/Ball', 30), ball, 'with keys');
  assert.match(text(ANIMATION), /xformOpOrder = \["xformOp:transform:parent", "xformOp:translate"\]/);
  // Further on, the extra op is used again.
  assert.ok(reparent('', '/World/CrateA/Ball', '/World/CrateB', 30).ok);
  near(worldOf('/World/CrateB/Ball', 30), ball, 'a second time');
  assert.equal(text(ANIMATION).match(/transform:parent = /g).length, 1);
  usd.undo();
  undoes(before);
  // Usual ops stay the only ones.
  const box = worldOf('/World/CrateB/Box');
  assert.ok(reparent('', '/World/CrateB', '/World/CrateA', 1).ok);
  near(worldOf('/World/CrateA/CrateB/Box'), box, 'usual ops');
  assert.doesNotMatch(text(LAYOUT), /transform:parent/);
  undoes(before);
  assert.ok(reparent('', '/World/Looks', '/World/Lights', 1).ok);
  assert.match(text(LAYOUT) + text(ROOT), /<\/World\/Lights\/Looks\//);
  undoes(before);
  assert.equal(reparent('', '/World/Ball', '/', 1).prim, '/Ball');
  undoes(before);
  assert.match(reparent('', '/World/CrateA', '/World/CrateA/Box', 1).error, /below itself/);
  assert.match(reparent('', '/World/Ball', '/World', 1).error, /already is there/);
  assert.match(reparent('', '/World/CrateA/Box', '/World', 1).error, /only be moved in there/);
  assert.equal(reparent(LAYOUT, '/World/CrateA', '/', 1).spec, '/CrateA');
  undoes(before);
});

test('keeps things in place whatever ops they have', () => {
  const ops = {
    none: '',
    translate: 'double3 xformOp:translate = (1, 2, 3)\n uniform token[] xformOpOrder = ["xformOp:translate"]',
    mirrored: 'float3 xformOp:scale = (-1, 1, 2)\n uniform token[] xformOpOrder = ["xformOp:scale"]',
    zyx: 'float3 xformOp:rotateZYX = (10, 20, 30)\n float3 xformOp:scale = (1, 2, 3)\n uniform token[] xformOpOrder = ["xformOp:rotateZYX", "xformOp:scale"]',
    matrix: 'matrix4d xformOp:transform = ((1,0,0,0),(0,0,1,0),(0,-1,0,0),(3,4,5,1))\n uniform token[] xformOpOrder = ["xformOp:transform"]',
    pivot: 'float3 xformOp:translate:pivot = (1, 1, 1)\n float3 xformOp:rotateXYZ = (10, 20, 30)\n uniform token[] xformOpOrder = ["xformOp:translate:pivot", "xformOp:rotateXYZ", "!invert!xformOp:translate:pivot"]',
  };
  const parents = { plain: 'double3 xformOp:translate = (5, 6, 7)\n float3 xformOp:rotateXYZ = (30, -50, 70)\n float3 xformOp:scale = (2, 2, 2)',
    skewed: 'double3 xformOp:translate = (5, 6, 7)\n float3 xformOp:rotateXYZ = (30, -50, 70)\n float3 xformOp:scale = (1, 2, -3)' };
  for (const [kind, parent] of Object.entries(parents)) for (const [name, op] of Object.entries(ops)) {
    usd.closeStage();
    usd.FS.mkdirTree('/t');
    usd.FS.writeFile('/t/keep.usda', `#usda 1.0\ndef Cube "Box" {\n ${op}\n}\ndef Xform "P" {\n ${parent}\n uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:rotateXYZ", "xformOp:scale"]\n}\n`);
    open(usd, '/t/keep.usda', { keep: true });
    const was = worldOf('/Box'), file = text('/t/keep.usda');
    assert.ok(reparent('', '/Box', '/P', NaN).ok);
    near(worldOf('/P/Box'), was, `${name} below ${kind}`);
    assert.ok(reparent('', '/P/Box', '/', NaN).ok);
    near(worldOf('/Box'), was, `${name} back from ${kind}`);
    usd.undo();
    usd.undo();
    assert.equal(text('/t/keep.usda'), file);
  }
});

test('changes where relationships and connections lead', () => {
  const before = all();
  const targets = (path, name, list, layer = '') => JSON.parse(usd.setTargets(layer, path, name, list));
  const rel = () => prim('/World/Floor').rels.find((r) => r.name === 'material:binding');
  const had = rel().targets;
  assert.ok(targets('/World/Floor', 'material:binding', ['/World/Ball']).ok);
  assert.deepEqual(rel().targets, ['/World/Ball']);
  assert.equal(rel().own, true);
  undoes(before);
  assert.deepEqual(rel().targets, had);
  assert.match(targets('/World/Floor', 'material:binding', ['Ball']).error, /is not a path/);
  assert.match(targets('/World/Floor', 'nothing', ['/World']).error, /no such property/);
  // A layer below the one that sets it has no say.
  usd.setTargets('', '/World/Floor', 'material:binding', ['/World/Ball']);
  usd.setTarget(LAYOUT);
  assert.equal(targets('/World/Floor', 'material:binding', ['/World']).winner, ROOT);
  usd.undo();
  usd.setTarget(ROOT);
  undoes(before);
  assert.ok(targets('/Crate/Looks/Wood', 'outputs:surface', [], CRATE).ok);
  assert.match(text(CRATE), /outputs:surface.connect = None/);
  undoes(before);
});

test('binds materials', () => {
  const before = all();
  const all_ = JSON.parse(usd.materials());
  assert.ok(all_.length > 1, String(all_));
  const bind = (path, to) => JSON.parse(usd.bindMaterial(path, to));
  assert.deepEqual(prim('/World/Ball').material, {});
  assert.ok(bind('/World/Ball', all_[0]).ok);
  assert.deepEqual(prim('/World/Ball').material, { path: all_[0], from: '/World/Ball' });
  assert.match(text(ROOT), /prepend apiSchemas = \["MaterialBindingAPI"\]/);
  assert.ok(bind('/World/Ball', '').ok);
  assert.deepEqual(prim('/World/Ball').material, {});
  usd.undo();
  undoes(before);
  // Taking away what a weaker layer says needs an opinion against it.
  assert.ok(prim('/World/Floor').material.path);
  assert.ok(bind('/World/Floor', '').ok);
  assert.deepEqual(prim('/World/Floor').material, {});
  undoes(before);
  assert.match(bind('/World/Ball', '/World').error, /not a material/);
});

test('lists the steps, jumps between them, and groups them', () => {
  const steps = () => JSON.parse(usd.layers()).steps;
  const before = all();
  const states = [before];
  for (const name of ['A', 'B', 'C']) { add('', '/World', name, 'Cube', ''); states.push(all()); }
  usd.markSaved(ROOT);
  add('', '/World', 'D', 'Cube', '');
  states.push(all());
  assert.deepEqual(steps().map((s) => s.label), ['Add A', 'Add B', 'Add C', 'Add D']);
  assert.deepEqual(steps()[2].saved, [ROOT]);
  const ids = steps().map((s) => s.id);
  for (const to of [1, 3, 0, 4, 2]) {
    assert.ok(JSON.parse(usd.jumpTo(to ? ids[to - 1] : 0)).ok);
    assert.deepEqual(all(), states[to], `step ${to}`);
    assert.deepEqual(steps().map((s) => s.id), ids);
    assert.deepEqual(steps().map((s) => !!s.undone), ids.map((_, i) => i >= to));
  }
  assert.match(JSON.parse(usd.jumpTo(999)).error, /gone/);
  usd.jumpTo(0);
  usd.beginGroup('A script');
  add('', '/World', 'A', 'Cube', '');
  rename('', '/World/A', 'B');
  usd.endGroup(true);
  usd.beginGroup('One that fails');
  add('', '/World', 'C', 'Cube', '');
  rename('', '/World/C', 'D');
  usd.endGroup(false);
  assert.deepEqual(steps().map((s) => [s.label, !!s.undone]), [['A script', false]]);
  assert.ok(kids('/World').includes('B') && !kids('/World').includes('D'));
  usd.undo();
  assert.deepEqual(all(), before);
});
