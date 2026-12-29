// Checks of moving opinions from one layer to another.
import assert from 'node:assert/strict';
import { before, beforeEach, test } from 'node:test';
import { load, open } from './load.mjs';

const ROOT = '/sample/scene.usda', LAYOUT = '/sample/layers/layout.usda', ANIMATION = '/sample/layers/animation.usda',
  LIGHTING = '/sample/layers/lighting.usda', CRATE = '/sample/assets/crate.usda';
let usd;
before(async () => { usd = await load(); });
beforeEach(() => {
  usd.closeStage();
  open(usd, ROOT);
});
const call = (name, ...a) => JSON.parse(usd[name](...a));
const sites = (prim) => call('sitesOf', prim).sites;
const itemsIn = (prim, layer, path = prim) => sites(prim).find((s) => s.layer === layer && s.path === path)?.items ?? [];
const attr = (path, name, time = 1) => JSON.parse(usd.primInfo(path, time)).attrs.find((a) => a.name === name);
/** @param paths where the prim is in the two layers, if that is not the same as in the scene. */
const send = (prim, from, to, items, { below = false, keep = false, paths = [prim, prim] } = {}) =>
  call('sendOpinions', prim, from, paths[0], to, paths[1], items, below, keep);
const texts = () => [ROOT, LAYOUT, ANIMATION, LIGHTING, CRATE].map((l) => usd.layerText(l)).join('');
/** Opens a scene made up of these files. Braces get lines of their own, as USD wants it. */
const scene = (files) => {
  usd.closeStage();
  for (const [path, text] of Object.entries(files)) {
    usd.FS.mkdirTree(path.slice(0, path.lastIndexOf('/')));
    usd.FS.writeFile(path, `#usda 1.0\n${text.replace(/\{ /g, '{\n').replace(/ \}/g, '\n}')}`);
  }
  assert.ok(JSON.parse(usd.openStage(Object.keys(files)[0])).ok);
};

test('moves a property to another layer, and takes that back', () => {
  const before = texts();
  const { ok, layers } = send('/World/Ball', ANIMATION, LAYOUT, ['.radius']);
  assert.ok(ok);
  assert.deepEqual(layers.toSorted(), [ANIMATION, LAYOUT]);
  assert.ok(!itemsIn('/World/Ball', ANIMATION).includes('.radius'));
  assert.deepEqual(itemsIn('/World/Ball', LAYOUT), ['.radius']);
  assert.equal(attr('/World/Ball', 'radius').value, '0.3');
  assert.equal(JSON.parse(usd.layers()).undo, 'Move radius of Ball to layout.usda');
  usd.undo();
  assert.equal(texts(), before);
});

test('replaces what is there, along with its keys', () => {
  scene({
    '/t/top.usda': '( subLayers = [@./a.usda@ (offset = 10; scale = 2), @./b.usda@] )\n',
    '/t/a.usda': 'over "P" { double x = 5\n double y.timeSamples = { 0: 1, 5: 2 }\n double z = 1 }\n',
    '/t/b.usda': 'def "P" { double x = 1\n double x.timeSamples = { 1: 7 }\n double y = 3 }\n',
  });
  assert.ok(send('/P', '/t/a.usda', '/t/b.usda', ['.x', '.y']).ok);
  const b = usd.layerText('/t/b.usda');
  assert.match(b, /double x = 5\n/);
  assert.doesNotMatch(b, /x\.timeSamples/);
  // The keys of the other layer are at 10 and 20 for the scene.
  assert.match(b, /y\.timeSamples = \{\s*10: 1,\s*20: 2,?\s*\}/);
  assert.match(usd.layerText('/t/a.usda'), /double z = 1/);
  assert.ok(send('/P', '/t/a.usda', '/t/b.usda', ['.z']).ok);
  // What says nothing any more is gone.
  assert.doesNotMatch(usd.layerText('/t/a.usda'), /"P"/);
});

test('copies, and moves everything below a prim', () => {
  assert.ok(send('/World/Ball', ANIMATION, ROOT, ['.radius'], { keep: true }).ok);
  assert.ok(itemsIn('/World/Ball', ANIMATION).includes('.radius') && itemsIn('/World/Ball', ROOT).includes('.radius'));
  usd.undo();
  const kids = usd.primChildren('/World'), all = itemsIn('/World/Ball', ANIMATION);
  assert.ok(send('/World', ANIMATION, LIGHTING, [], { below: true }).ok);
  assert.doesNotMatch(usd.layerText(ANIMATION), /"World"/);
  assert.deepEqual(itemsIn('/World/Ball', LIGHTING).toSorted(), all.toSorted());
  assert.equal(attr('/World/Ball', 'radius').value, '0.3');
  assert.deepEqual(JSON.parse(kids).map((r) => r.name).toSorted(), JSON.parse(usd.primChildren('/World')).map((r) => r.name).toSorted());
});

test('sends into a referenced layer and back, with paths that lead to the same prims', () => {
  const box = '/World/CrateA/Box', theirs = { paths: [box, '/Crate/Box'] };
  usd.setTarget(ROOT);
  assert.ok(call('setTargets', '', box, 'proxyPrim', ['/World/CrateA/Looks']).ok || call('addProperty', '', box, 'friend', 'relationship', false, '').ok);
  call('setTargets', '', box, 'friend', ['/World/CrateA/Looks/Wood']);
  const items = itemsIn(box, ROOT);
  assert.ok(items.length);
  assert.ok(send(box, ROOT, CRATE, items, theirs).ok);
  assert.match(usd.layerText(CRATE), /<\/Crate\/Looks/);
  assert.equal(itemsIn(box, ROOT).length, 0);
  // Out of a variant, to the scene.
  const out = send(box, CRATE, ROOT, ['.material:binding'], { keep: true, paths: ['/Crate{finish=wood}Box', box] });
  assert.ok(out.ok, out.error);
  assert.match(usd.layerText(ROOT), /material:binding = <\/World\/CrateA\/Looks\/Wood>/);
  // Nothing in the file of the crate can lead to the floor.
  call('setTargets', '', box, 'material:binding', ['/World/Looks/Floor']);
  const before = texts();
  assert.match(send(box, ROOT, CRATE, ['.material:binding'], theirs).error, /leads to \/World\/Looks\/Floor, which crate\.usda/);
  assert.equal(texts(), before);
});

test('keeps files the same from another folder', () => {
  scene({
    '/t/top.usda': '( subLayers = [@./sub/a.usda@, @./sub/b.usda@] )\n',
    '/t/sub/a.usda': 'over "P" (kind = "component") { asset f = @./tex/x.png@\n asset g = @tex/y.png@ }\n',
    '/t/sub/b.usda': 'def "P" {}\n',
  });
  assert.ok(send('/P', '/t/sub/a.usda', '/t/sub/b.usda', ['.g'], { keep: true }).ok);
  assert.match(usd.layerText('/t/sub/b.usda'), /asset g = @tex\/y\.png@/);
  assert.ok(send('/P', '/t/sub/a.usda', '/t/top.usda', ['.f', '.g', 'kind']).ok);
  const top = usd.layerText('/t/top.usda');
  assert.match(top, /asset f = @\.\/sub\/tex\/x\.png@/);
  assert.match(top, /asset g = @\.\/sub\/tex\/y\.png@/);
  assert.match(top, /kind = "component"/);
});

test('tells when another layer takes over, and what cannot be sent', () => {
  // The root layer has a color, and so has the one with the animation, which is in between.
  assert.equal(send('/World/Ball', ROOT, LAYOUT, ['.primvars:displayColor']).winner, ANIMATION);
  assert.match(call('sitesOf', '/').why, /root layer/);
  assert.match(call('sitesOf', '/Nothing').why, /not part of/);
  assert.ok(send('/World/Ball', ANIMATION, ANIMATION, ['.radius']).error);
  assert.ok(send('/World/Ball', LAYOUT, ANIMATION, []).error);
});

test('puts another layer in the place of a sublayer', () => {
  scene({
    '/t/top.usda': '( subLayers = [@./a.usda@ (offset = 10), @./b.usda@] )\n',
    '/t/a.usda': 'over "P" { double x = 5 }\n', '/t/b.usda': 'def "P" { double x = 1 }\n', '/t/c.usda': 'over "P" { double x = 6 }\n',
  });
  assert.ok(call('swapSublayer', '/t/top.usda', 0, '/t/c.usda').ok);
  assert.match(usd.layerText('/t/top.usda'), /@\.\/c\.usda@ \(offset = 10\),\s*@\.\/b\.usda@/);
  assert.equal(attr('/P', 'x').value, '6');
  assert.match(call('swapSublayer', '/t/top.usda', 0, '/t/b.usda').error, /already/);
});

test('writes a copy of a layer for another folder', () => {
  const read = (as) => new TextDecoder().decode(usd.FS.readFile(usd.exportLayer(LAYOUT, as)));
  assert.match(read('/sample/other/copy.usda'), /@\.\.\/assets\/crate\.usda@/);
  assert.match(read('/sample/copy.usda'), /@\.\/assets\/crate\.usda@/);
  assert.match(read('copy.usda'), /@\.\.\/assets\/crate\.usda@/);
  assert.match(read('copy.usdc'), /^PXR-USDC/);
});
