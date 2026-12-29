// Checks of copying and pasting prims.
import assert from 'node:assert/strict';
import { before, beforeEach, test } from 'node:test';
import { load, open } from './load.mjs';

const ROOT = '/sample/scene.usda', LAYOUT = '/sample/layers/layout.usda', CRATE = '/sample/assets/crate.usda',
  TENTACLE = '/sample/assets/tentacle.usda';
let usd;
before(async () => { usd = await load(); });
beforeEach(() => {
  usd.closeStage();
  open(usd, ROOT);
});
const call = (name, ...a) => JSON.parse(usd[name](...a));
const prim = (path) => JSON.parse(usd.primInfo(path, 1));
const kids = (path) => JSON.parse(usd.primChildren(path)).map((r) => r.name);
const value = (path, name) => prim(path).attrs.find((a) => a.name === name)?.value;
/** The text of a prim in a layer, from its name to where it ends. */
const part = (layer, name) => {
  const text = usd.layerText(layer), at = text.search(new RegExp(`\\w+( \\w+)? "${name}"`));
  const indent = text.slice(text.lastIndexOf('\n', at) + 1, at);
  return text.slice(at, text.indexOf(`\n${indent}}\n`, at));
};

test('copies what all layers say about a prim', () => {
  const before = usd.layerText(ROOT);
  assert.deepEqual(call('copyPrim', '', '/World/Ball'), { ok: true, value: 'Ball' });
  assert.deepEqual(call('pastePrim', '', '/World'), { ok: true, prim: '/World/Ball1', spec: '/World/Ball1' });
  const ball = part(ROOT, 'Ball1');
  assert.match(ball, /^def Sphere/);
  assert.match(ball, /displayColor = \[\(0\.86, 0\.3, 0\.42\)\]/); // the stronger one
  assert.match(ball, /double radius = 0\.3/);
  assert.match(ball, /timeSamples = \{\s*1: \(2, 0\.3, 0\.4\)/);
  call('pastePrim', '', '/World');
  assert.ok(kids('/World').includes('Ball2'));
  usd.undo();
  usd.undo();
  assert.equal(usd.layerText(ROOT), before);
  assert.equal(usd.redo() && kids('/World').at(-1), 'Ball1');
});

test('keeps references, and writes their files relative to the layer', () => {
  call('copyPrim', '', '/World/CrateA');
  call('pastePrim', '', '/World');
  // The number goes up from the end of the name.
  assert.match(part(ROOT, 'CrateA1'), /references = @\.\/assets\/crate\.usda@/);
  assert.deepEqual(kids('/World/CrateA1'), kids('/World/CrateA'));
  usd.setTarget(LAYOUT);
  call('pastePrim', '', '/World/Looks');
  assert.match(part(LAYOUT, 'Looks'), /def Xform "CrateA"[^]*references = @\.\.\/assets\/crate\.usda@/);
});

test('takes a prim out of a reference, along with where it leads', () => {
  call('copyPrim', '', '/World/CrateA/Box');
  assert.equal(call('pastePrim', '', '/').prim, '/Box');
  assert.match(part(ROOT, 'Box'), /^def Mesh/);
  // What is bound there is found from outside as well.
  assert.equal(prim('/Box').material.path, prim('/World/CrateA/Box').material.path);
  call('copyPrim', '', '/World/CrateA/Looks');
  call('pastePrim', '', '/World');
  const looks = part(ROOT, 'Looks1') || part(ROOT, 'Looks');
  assert.match(looks, /<\/World\/Looks1\/Wood\/Surface\.outputs:surface>/);
  assert.match(looks, /@\.\/assets\/textures\/crate\.png@/);
  assert.equal(JSON.parse(usd.materialInfo('/World/Looks1/Wood', 1)).inputs.diffuseColor.texture.file, '/sample/assets/textures/crate.png');
});

test('copies from one layer only, and into another', () => {
  assert.ok(call('copyPrim', ROOT, '/World/Ball').ok);
  call('pastePrim', LAYOUT, '/');
  assert.doesNotMatch(part(LAYOUT, 'Ball'), /radius/);
  assert.match(call('copyPrim', ROOT, '/World/Nothing').error, /no such prim/);
  assert.match(call('pastePrim', LAYOUT, '/Nothing').error, /no such prim/);
  // Inside of a variant.
  assert.equal(call('pastePrim', CRATE, '/Crate{finish=wood}').spec, '/Crate{finish=wood}Ball');
});

test('duplicates next to the prim, and leaves the copy alone', () => {
  call('copyPrim', '', '/World/Ball');
  assert.equal(call('duplicatePrim', '', '/World/Tentacle').prim, '/World/Tentacle1');
  assert.equal(JSON.parse(usd.layers()).undo, 'Duplicate Tentacle');
  assert.equal(call('pastePrim', '', '/World').prim, '/World/Ball1');
  assert.equal(call('duplicatePrim', LAYOUT, '/World/Floor').spec, '/World/Floor1');
});

test('turns a copy into text and back', () => {
  call('copyPrim', '', '/World/Ball');
  const text = usd.copyText(1e6);
  assert.match(text, /^#usda 1\.0[^]*def Sphere "Ball"/);
  assert.equal(usd.copyText(10), '');
  assert.equal(call('copyFromText', '#usda 1.0\ndef Cube "A" {\n rel to = </A/B>\n def "B" {\n}\n}\ndef "C" {}').value, 'A, C');
  call('pastePrim', '', '/World/Looks');
  assert.deepEqual(kids('/World/Looks').slice(-2), ['A', 'C']);
  assert.deepEqual(prim('/World/Looks/A').rels.find((r) => r.name === 'to').targets, ['/World/Looks/A/B']);
  assert.match(call('copyFromText', 'hello').error, /./);
  // A bad text does not replace the copy.
  assert.ok(call('pastePrim', '', '/World').ok);
});

test('says why something cannot be pasted', () => {
  assert.match(call('pastePrim', '', '/World').error, /nothing to paste/);
  call('copyPrim', '', '/World/Ball');
  usd.setTarget(CRATE);
  assert.match(call('pastePrim', '', '/').error, /would not show up/);
  assert.match(call('copyPrim', '', '/').error, /no such prim/);
});

test('skinned prims and layers behind a reference come along', () => {
  call('copyPrim', '', '/World/Tentacle/Rig');
  call('pastePrim', '', '/World');
  const rig = part(ROOT, 'Rig');
  assert.match(rig, /SkelAnimation "Sway"/);           // from tentacle.usda
  assert.deepEqual(kids('/World/Rig'), kids('/World/Tentacle/Rig')); // also from its sublayer
  assert.ok(usd.layerText(TENTACLE).length);
});
