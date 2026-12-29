// Checks of adding, moving and removing sublayers.
import assert from 'node:assert/strict';
import { before, beforeEach, test } from 'node:test';
import { load, open } from './load.mjs';

const ROOT = '/sample/scene.usda', LAYOUT = '/sample/layers/layout.usda', ANIMATION = '/sample/layers/animation.usda',
  LIGHTING = '/sample/layers/lighting.usda', CRATE = '/sample/assets/crate.usda', FRESH = '/sample/layers/fresh.usda';
let usd;
before(async () => { usd = await load(); });
beforeEach(() => {
  usd.closeStage();
  open(usd, ROOT);
});
const state = () => JSON.parse(usd.layers());
const call = (name, ...a) => JSON.parse(usd[name](...a));
/** The layer stack as nested names. */
const tree = (node = state().stack[1]) => node.children.length ? { [node.name]: node.children.map((c) => tree(c)) } : node.name;
const START = { 'scene.usda': ['lighting.usda', 'animation.usda', 'layout.usda'] };
const undoes = (before) => {
  usd.undo();
  assert.equal(usd.layerText(ROOT), before);
  assert.deepEqual(tree(), START);
  assert.deepEqual(state().unsaved, []);
};

test('makes a new layer that has no file yet', () => {
  const before = usd.layerText(ROOT);
  const made = call('newSublayer', ROOT, 0, FRESH);
  assert.equal(made.value, FRESH);
  assert.match(usd.layerText(ROOT), /subLayers = \[\s*@\.\/layers\/fresh\.usda@/);
  assert.deepEqual(tree(), { 'scene.usda': ['fresh.usda', ...START['scene.usda']] });
  // The units and the speed are those of the scene.
  assert.match(usd.layerText(FRESH), /metersPerUnit = 1[^]*timeCodesPerSecond = 24[^]*upAxis = "Y"/);
  assert.deepEqual(state().unsaved.sort(), [FRESH, ROOT]);
  usd.setTarget(FRESH);
  call('setValue', '', '/World/Ball', 'radius', '2', NaN, 0);
  assert.match(usd.layerText(FRESH), /double radius = 2/);
  assert.match(call('newSublayer', ROOT, 0, FRESH).error, /already is a layer/);
  usd.undo();
  undoes(before);
  // Edits go somewhere else then.
  assert.equal(state().target, ROOT);
  // The name is free again.
  assert.ok(call('newSublayer', LAYOUT, 0, FRESH).ok);
  assert.doesNotMatch(usd.layerText(FRESH), /radius/);
  usd.markSaved(FRESH);
  assert.deepEqual(state().unsaved, [LAYOUT]);
});

test('a new layer that is gone again needs no file', () => {
  call('newSublayer', ROOT, 0, FRESH);
  call('removeSublayer', ROOT, 0);
  assert.deepEqual(state().unsaved, [ROOT]);
  usd.undo();
  assert.deepEqual(state().unsaved.sort(), [FRESH, ROOT]);
});

test('adds a file as a sublayer', () => {
  const before = usd.layerText(ROOT);
  assert.deepEqual(call('addSublayer', ROOT, 1, CRATE).layers, [ROOT]);
  assert.deepEqual(tree(), { 'scene.usda': ['lighting.usda', 'crate.usda', 'animation.usda', 'layout.usda'] });
  assert.match(call('addSublayer', ROOT, 0, CRATE).error, /already is a sublayer/);
  assert.match(call('addSublayer', LAYOUT, 0, ROOT).error, /sublayer of itself/);
  assert.match(call('addSublayer', ROOT, 0, ROOT).error, /sublayer of itself/);
  undoes(before);
});

test('removes a sublayer, and edits no longer go there', () => {
  const before = usd.layerText(ROOT);
  usd.setTarget(ANIMATION);
  assert.ok(call('removeSublayer', ROOT, 1).ok);
  assert.deepEqual(tree(), { 'scene.usda': ['lighting.usda', 'layout.usda'] });
  assert.equal(state().target, ROOT);
  assert.equal(state().undo, 'Remove sublayer animation.usda from scene.usda');
  assert.match(call('removeSublayer', ROOT, 2).error, /no such sublayer/);
  undoes(before);
});

test('moves a sublayer within its list and into others', () => {
  const before = usd.layerText(ROOT);
  // Places count the way the list was before.
  assert.ok(call('moveSublayer', ROOT, 0, ROOT, 3).ok);
  assert.deepEqual(tree(), { 'scene.usda': ['animation.usda', 'layout.usda', 'lighting.usda'] });
  undoes(before);
  assert.ok(call('moveSublayer', ROOT, 2, ROOT, 0).ok);
  assert.deepEqual(tree(), { 'scene.usda': ['layout.usda', 'lighting.usda', 'animation.usda'] });
  assert.equal(state().undo, 'Make layout.usda stronger');
  undoes(before);
  call('setSublayerOffset', ROOT, 0, 10, 2);
  assert.deepEqual(call('moveSublayer', ROOT, 0, LAYOUT, 0).layers.sort(), [LAYOUT, ROOT]);
  assert.deepEqual(tree(), { 'scene.usda': ['animation.usda', { 'layout.usda': ['lighting.usda'] }] });
  assert.match(usd.layerText(LAYOUT), /@\.\/lighting\.usda@ \(offset = 10; scale = 2\)/);
  assert.match(call('moveSublayer', ROOT, 1, LIGHTING, 0).error, /below itself/);
  usd.undo();
  undoes(before);
});

test('shifts the times of a sublayer', () => {
  const before = usd.layerText(ROOT);
  const height = (t) => JSON.parse(usd.primInfo('/World/Ball', t)).attrs.find((a) => a.name === 'xformOp:translate').value;
  const was = height(9);
  assert.ok(call('setSublayerOffset', ROOT, 1, 10, 2).ok);
  assert.equal(height(28), was);
  const node = state().stack[1].children[1];
  assert.deepEqual([node.ownOffset, node.ownScale], [10, 2]);
  assert.match(call('setSublayerOffset', ROOT, 1, 0, 0).error, /more than 0/);
  // A copy that goes into it is written so that it stays the same in the scene.
  usd.setTarget(ANIMATION);
  call('copyPrim', '', '/World/Ball');
  call('pastePrim', '', '/World');
  assert.equal(JSON.parse(usd.primInfo('/World/Ball1', 28)).attrs.find((a) => a.name === 'xformOp:translate').value, was);
  usd.undo();
  undoes(before);
});
