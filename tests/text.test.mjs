// Layers as text, documentation, and how values between two keys are made up.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { beforeEach, test } from 'node:test';
import { explainUsdaError } from '../src/usdaError.ts';
import { load, open } from './load.mjs';

const ROOT = '/sample/scene.usda', LAYOUT = '/sample/layers/layout.usda', ANIMATION = '/sample/layers/animation.usda';
const usd = await load();
beforeEach(() => {
  usd.closeStage();
  usd.setInterpolation(true);
  open(usd, ROOT);
  usd.setTarget(ROOT);
});
const state = () => JSON.parse(usd.layers());
const write = (id, text) => JSON.parse(usd.setLayerText(id, text));
const attr = (prim, name, time = 1) => JSON.parse(usd.primInfo(prim, time)).attrs.find((p) => p.name === name);
const openText = (file, data) => {
  usd.closeStage();
  usd.FS.writeFile(file, data);
  assert.ok(JSON.parse(usd.openStage(file)).ok);
};

test('takes over a text as one step', () => {
  const before = usd.layerText(ROOT);
  const next = before.replace('over "Ball"\n    {', 'over "Ball"\n    {\n        double radius = 0.75') + '\ndef Cube "Typed"\n{\n}\n';
  assert.notEqual(next, before);
  const result = write(ROOT, next);
  assert.ok(result.ok, result.error);
  assert.equal(attr('/World/Ball', 'radius').value, '0.75');
  assert.equal(JSON.parse(usd.primInfo('/Typed', 1)).type, 'Cube');
  assert.deepEqual(state().unsaved, [ROOT]);
  assert.deepEqual(state().steps.map((s) => s.label), ['Edit the text of scene.usda']);
  const after = usd.layerText(ROOT);
  usd.undo();
  assert.equal(usd.layerText(ROOT), before);
  assert.deepEqual(state().unsaved, []);
  usd.redo();
  assert.equal(usd.layerText(ROOT), after);
});

test('a text without changes is no step', () => {
  for (const id of [ROOT, LAYOUT, ANIMATION]) assert.ok(write(id, usd.layerText(id)).ok);
  assert.deepEqual(state().steps, []);
  assert.deepEqual(state().unsaved, []);
});

test('can turn any layer into any other, and back', () => {
  const texts = [LAYOUT, ANIMATION, '/sample/assets/crate.usda', '/sample/assets/tentacle_geo.usda'].map((id) => usd.layerText(id));
  const before = usd.layerText(LAYOUT);
  for (const text of [...texts, '#usda 1.0\n', texts[0]]) {
    assert.ok(write(LAYOUT, text).ok);
    // The name of the file is not in there, so nothing else can differ.
    assert.equal(usd.layerText(LAYOUT).trim(), text.trim());
  }
  while (state().undo) usd.undo();
  assert.equal(usd.layerText(LAYOUT), before);
});

test('does the same to binary layers', () => {
  const file = '/sample/PXR.usd';
  openText(file, readFileSync(new URL('data/binary.usd', import.meta.url)));
  const before = usd.layerText(file);
  const next = before.replace(/double radius = \S+/, 'double radius = 9');
  assert.notEqual(next, before);
  assert.ok(write(file, next).ok);
  assert.equal(usd.layerText(file), next);
  assert.equal(attr('/S', 'radius').value, '9');
  // It stays the binary file that it is.
  assert.equal(new TextDecoder().decode(usd.FS.readFile(usd.exportLayer(file, '')).subarray(0, 8)), 'PXR-USDC');
  usd.undo();
  assert.equal(usd.layerText(file), before);
});

test('says where a text is wrong, and changes nothing', () => {
  const before = usd.layerText(ROOT);
  const wrong = write(ROOT, before.replace('def "Cameras"', 'def def "Cameras"'));
  assert.match(wrong.error, /:\d+:\d+/);
  assert.ok(write(ROOT, '').error);
  assert.ok(write(ROOT, 'hello').error);
  assert.ok(write('/sample/nope.usda', before).error);
  assert.equal(usd.layerText(ROOT), before);
  assert.deepEqual(state().steps, []);
});

test('leaves nothing out of long lists', () => {
  const numbers = Array.from({ length: 5000 }, (_, i) => i);
  openText('/sample/long.usda', `#usda 1.0\ndef "A"\n{\n    int[] all = [${numbers.join(', ')}]\n}\n`);
  const text = usd.layerText('/sample/long.usda');
  assert.ok(text.includes(`[${numbers.join(', ')}]`));
  const size = usd.textSize('/sample/long.usda');
  assert.ok(size > text.length / 4 && size < text.length * 4, `${size} for ${text.length}`);
});

test('explains properties, types and prims', () => {
  assert.match(usd.documentation('', '/World/Ball', 'radius'), /radius/i);
  assert.match(usd.documentation(ANIMATION, '/World/Ball', 'radius'), /^$|radius/i);
  assert.match(usd.schemaDocumentation('Sphere'), /spher/i);
  assert.equal(usd.schemaDocumentation('NoSuchThing'), '');
  assert.equal(usd.documentation('', '/World/Ball', 'no:such'), '');
  // What a scene says itself comes first.
  openText('/sample/doc.usda', '#usda 1.0\ndef Sphere "S" (doc = "Mine")\n{\n    double radius = 1 (doc = "As wide as my hand")\n}\n');
  assert.equal(usd.documentation('', '/S', 'radius'), 'As wide as my hand');
  assert.equal(usd.documentation('/sample/doc.usda', '/S', 'radius'), 'As wide as my hand');
  assert.equal(usd.documentation('', '/S', ''), 'Mine');
});

test('holds values until the next key, or changes them evenly', () => {
  openText('/sample/keys.usda', `#usda 1.0
def Sphere "S"
{
    double radius.timeSamples = { 0: 1, 10: 2 }
    double3 xformOp:translate.timeSamples = { 0: (0, 0, 0), 10: (10, 0, 0) }
    uniform token[] xformOpOrder = ["xformOp:translate"]
}
`);
  const now = () => [attr('/S', 'radius', 5).value, JSON.parse(usd.buildScene(5)).items[0].matrix[12]];
  assert.deepEqual(now(), ['1.5', 5]);
  usd.setInterpolation(false);
  assert.deepEqual(now(), ['1', 0]);
  // Also for what is opened later.
  usd.closeStage();
  assert.ok(JSON.parse(usd.openStage('/sample/keys.usda')).ok);
  assert.deepEqual(now(), ['1', 0]);
  usd.setInterpolation(true);
  assert.deepEqual(now(), ['1.5', 5]);
});

test('offers a material binding wherever there can be one', () => {
  const binding = (prim) => JSON.parse(usd.primInfo(prim, 1)).rels.find((r) => r.name === 'material:binding');
  assert.deepEqual(binding('/World/Ball').targets, []);
  assert.equal(binding('/World/Floor').targets.length, 1);
  assert.equal(binding('/World/Cameras/Main'), undefined);
});

test('a value cannot have entries', () => {
  const set = (key, type, value) => JSON.parse(usd.setMetadata('', '/World/Ball', '', key, type, value, 0));
  assert.ok(set('customData:a:b', 'int', '1').ok);
  assert.match(set('customData:a:b:c', 'int', '1').error, /a:b is a value/);
});

test('explains what is wrong with a text', () => {
  const explain = (text) => {
    const { error } = write(ROOT, text);
    assert.ok(error, text);
    return explainUsdaError(error, () => text);
  };
  for (const [text, line, column, says] of [
    ['', 1, 1, /^Line 1: something is missing/],
    ['hello', 1, 1, /^Line 1: USD did not expect “hello” here\.$/],
    ['#usda 1.0# x\n', 1, 1, /Unable to parse layer version/],
    ['#usda 1.0\ndef "A" {', 2, 10, /Expected }/],
    ['#usda 1.0\ndef "A" {\n    int a = "x"\n}', 3, 13, /^Line 3: Error parsing simple value: Failed to parse value, at “"x"”\.$/],
    ['#usda 1.0\ndef "A" {}\ndef "B" {}\ndef "A" { }', 4, 5, /Duplicate prim 'A'/],
    ['#usda 1.0\ndef "A" {}\ndef "A" {}', undefined, undefined, /^In \/A: Duplicate prim/],
  ]) {
    const e = explain(text);
    assert.deepEqual([e.line, e.column], [line, column], `${text}: ${e.text}`);
    assert.match(e.text, says);
  }
  assert.deepEqual(explainUsdaError('Something else', () => ''), { text: 'Something else' });
});

test('works on a muted layer, too', () => {
  usd.setLayerMuted(ANIMATION, true);
  assert.ok(write(ANIMATION, '#usda 1.0\nover "World"\n{\n    def Sphere "Ball"\n    {\n        double radius = 0.9\n    }\n}\n').ok);
  assert.notEqual(attr('/World/Ball', 'radius')?.value, '0.9');
  usd.setLayerMuted(ANIMATION, false);
  assert.equal(attr('/World/Ball', 'radius')?.value, '0.9');
  usd.undo();
  assert.notEqual(attr('/World/Ball', 'radius')?.value, '0.9');
});
