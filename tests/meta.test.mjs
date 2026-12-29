// Metadata of prims, properties and layers, and new properties.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { load, open } from './load.mjs';

const ROOT = '/sample/scene.usda', ANIMATION = '/sample/layers/animation.usda';
const usd = await load();
beforeEach(() => {
  usd.closeStage();
  open(usd, ROOT);
  usd.setTarget(ROOT);
});
const text = (layer = ROOT) => usd.layerText(layer);
const set = (prim, prop, key, type, value, layer = '') => JSON.parse(usd.setMetadata(layer, prim, prop, key, type, value, 0));
const remove = (prim, prop, key, layer = '') => JSON.parse(usd.removeMetadata(layer, prim, prop, key));
const find = (list, key) => list.find((m) => m.key === key);
const ofPrim = (prim, key) => find(JSON.parse(usd.primInfo(prim, 1)).metadata, key);
const ofProperty = (prim, prop, key) => find(JSON.parse(usd.propertyInfo(prim, prop, 1)).metadata, key);
const add = (prim, name, type, { uniform = false, value = '', layer = '' } = {}) =>
  JSON.parse(usd.addProperty(layer, prim, name, type, uniform, value));

test('sets entries of dictionaries, of any type, and takes them away', () => {
  const before = text();
  for (const [key, type, value] of [['customData:shotgun:id', 'int', '42'], ['customData:shotgun:name', 'string', 'a "b"'],
    ['customData:tint', 'color3f', '(1, 0.5, 0)'], ['customData:tags', 'string[]', '["x", "y"]'], ['customData:on', 'bool', 'true'],
    ['assetInfo:version', 'string', 'v2'], ['customData:file', 'asset', './a.png']]) {
    assert.deepEqual(set('/World/Ball', '', key, type, value), { ok: true }, key);
    const now = ofPrim('/World/Ball', key);
    assert.equal(now.value, value, key);
    assert.equal(now.layer, ROOT);
    assert.ok(now.own && now.type, key);
    // It can be set again as what it says it is.
    assert.ok(set('/World/Ball', '', key, now.type, now.value).ok, `${key} ${now.type}`);
    assert.equal(ofPrim('/World/Ball', key).value, value);
  }
  assert.match(text(), /dictionary shotgun = \{\s+int id = 42\s+string name = 'a "b"'/);
  assert.match(set('/World/Ball', '', 'customData:shotgun', 'int', '1').error, /entries of its own/);
  assert.match(set('/World/Ball', '', 'customData:a', 'nope', '1').error, /no type called nope/);
  assert.match(set('/World/Ball', '', 'customData:a', 'int', 'x').error, /not a valid int/);
  assert.match(set('/World/Ball', '', 'customData:', 'int', '1').error, /cannot be a name/);
  assert.match(set('/World/Ball', '', 'kind:a', 'int', '1').error, /no entries/);
  for (const key of ['shotgun:id', 'shotgun:name', 'tint', 'tags', 'on', 'file']) assert.ok(remove('/World/Ball', '', `customData:${key}`).ok);
  // Nothing empty stays behind.
  assert.doesNotMatch(text(), /customData = \{\s*\}|shotgun/);
  while (JSON.parse(usd.layers()).undo) usd.undo();
  assert.equal(text(), before);
});

test('shows only entries of customData that the scene has', () => {
  assert.ok(set('/World/Ball', '', 'customData:a', 'int', '1').ok);
  assert.ok(set('/World/Ball', 'radius', 'customData:a', 'int', '1').ok);
  const keys = (list) => list.map((m) => m.key).filter((k) => k.startsWith('customData'));
  assert.deepEqual(keys(JSON.parse(usd.primInfo('/World/Ball', 1)).metadata), ['customData:a']);
  assert.deepEqual(keys(JSON.parse(usd.propertyInfo('/World/Ball', 'radius', 1)).metadata), ['customData:a']);
});

test('tells which layer an entry of a dictionary is from', () => {
  assert.ok(set('/World/Ball', '', 'customData:a', 'int', '1').ok);
  usd.setTarget(ANIMATION);
  assert.ok(set('/World/Ball', '', 'customData:b', 'int', '2').ok);
  assert.deepEqual(['a', 'b'].map((k) => ofPrim('/World/Ball', `customData:${k}`)).map((m) => [m.value, m.layer, !!m.own]),
    [['1', ROOT, false], ['2', ANIMATION, true]]);
  assert.equal(set('/World/Ball', '', 'customData:a', 'int', '3').winner, ROOT);
});

test('keeps names that nobody has declared', () => {
  assert.ok(set('/World/Ball', '', 'studioTag', '', '"hero"').ok);
  assert.ok(set('/World/Ball', '', 'studioInfo', '', '{ string a = "b" }').ok);
  assert.deepEqual([ofPrim('/World/Ball', 'studioTag')].map((m) => [m.value, m.type]), [['"hero"', 'raw']]);
  assert.match(text(), /studioTag = "hero"/);
  assert.match(set('/World/Ball', '', 'studioTag', '', '"hero').error, /look like in a \.usda file/);
  assert.match(set('/World/Ball', '', 'studioTag', '', '1\n    kind = "x"').error, /look like/);
  assert.match(set('/World/Ball', '', 'no way', '', '1').error, /cannot be a name/);
  // USD can read again what it wrote.
  usd.FS.writeFile('/tmp/raw.usda', text());
  assert.ok(usd.canRead('/tmp/raw.usda'));
  assert.ok(remove('/World/Ball', '', 'studioTag').ok);
  assert.equal(ofPrim('/World/Ball', 'studioTag'), undefined);
});

test('sets metadata of properties, in the scene and in a layer', () => {
  assert.ok(set('/World/Ball', 'radius', 'documentation', '', 'How big').ok);
  assert.deepEqual((({ value, own, layer }) => [value, own, layer])(ofProperty('/World/Ball', 'radius', 'documentation')), ['How big', true, ROOT]);
  assert.ok(set('/World/Ball', 'primvars:displayColor', 'interpolation', '', 'constant').ok);
  assert.ok(set('/World/Ball', 'radius', 'customData:unit', 'string', 'm').ok);
  assert.match(text(), /string unit = "m"/);
  // A property that this layer said nothing about before.
  usd.setTarget(ANIMATION);
  assert.ok(set('/World/Ball', 'radius', 'displayName', '', 'Size').ok);
  assert.match(text(ANIMATION), /double radius = 0.3 \(\s+displayName = "Size"/);
  assert.ok(set('/World/Ball', 'proxyPrim', 'displayName', '', 'Look').ok);
  const spec = JSON.parse(usd.specInfo(ANIMATION, '/World/Ball', ''));
  assert.equal(find(spec.attrs.find((a) => a.name === 'radius').metadata, 'displayName').value, 'Size');
  assert.equal(find(spec.rels.find((r) => r.name === 'proxyPrim').metadata, 'displayName').value, 'Look');
  assert.ok(remove('/World/Ball', 'radius', 'displayName').ok);
  assert.match(set('/World/Ball', 'nope', 'displayName', '', 'x').error, /no such/);
  // What a prim can have, a property may not.
  assert.match(set('/World/Ball', 'radius', 'kind', '', 'x').error, /not something that a property/);
  assert.match(set('/World/Ball', '', 'interpolation', '', 'x').error, /not something that a prim/);
  // Its type is not for changing.
  assert.equal(ofProperty('/World/Ball', 'radius', 'typeName')?.type, undefined);
});

test('adds attributes and relationships', () => {
  const before = text();
  assert.deepEqual(add('/World/Ball', 'userProperties:weight', 'float', { value: '2.5' }), { ok: true });
  assert.deepEqual(add('/World/Ball', 'primvars:st', 'texCoord2f[]', { value: '[(0, 0), (1, 1)]' }), { ok: true });
  assert.deepEqual(add('/World/Ball', 'note', 'token', { uniform: true }), { ok: true });
  assert.deepEqual(add('/World/Ball', 'friends', 'relationship'), { ok: true });
  assert.match(text(), /custom float userProperties:weight = 2.5/);
  assert.match(text(), /\n\s+texCoord2f\[\] primvars:st = /);
  assert.match(text(), /custom uniform token note/);
  assert.match(text(), /custom rel friends/);
  assert.equal(JSON.parse(usd.layers()).undo, 'Add friends to Ball');
  assert.match(add('/World/Ball', 'note', 'token').error, /already has/);
  assert.match(add('/World/Ball', 'radius', 'double').error, /already has/);
  assert.match(add('/World/Ball', 'x y', 'int').error, /cannot be the name/);
  assert.match(add('/World/Ball', 'x', 'number').error, /no type called/);
  assert.match(add('/World/Ball', 'x', 'int', { value: 'a' }).error, /not a valid int/);
  assert.match(add('/', 'x', 'int').error, /Only prims/);
  while (JSON.parse(usd.layers()).undo) usd.undo();
  assert.equal(text(), before);
  assert.deepEqual(add('/World/Ball', 'x', 'int', { layer: ANIMATION, value: '3' }), { ok: true });
  assert.match(text(ANIMATION), /custom int x = 3/);
});

test('lists the types there are', () => {
  const { values, prims } = JSON.parse(usd.typeNames());
  for (const t of ['float', 'color3f', 'token', 'asset', 'matrix4d', 'timecode']) assert.ok(values.includes(t), t);
  assert.ok(!values.some((v) => v.includes('[')));
  for (const t of ['Xform', 'Mesh', 'PhysicsScene', 'Volume']) assert.ok(prims.includes(t), t);
  assert.ok(!prims.includes('Imageable'));
});

test('adds prims of types that USD does not know', () => {
  const made = JSON.parse(usd.addPrim('', '/World', 'Thing', 'StudioThing', ''));
  assert.equal(made.prim, '/World/Thing');
  assert.equal(JSON.parse(usd.primInfo('/World/Thing', 1)).type, 'StudioThing');
  assert.match(text(), /def StudioThing "Thing"/);
  for (const bad of ['a b', '1x', 'x"', 'x{']) assert.match(JSON.parse(usd.addPrim('', '/World', 'Thing', bad, '')).error, /cannot be a type/, bad);
});
