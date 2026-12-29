// Checks of editing, undo and saving in the core.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { before, beforeEach, test } from 'node:test';
import { load, open } from './load.mjs';

const ROOT = '/sample/scene.usda', LAYOUT = '/sample/layers/layout.usda',
  ANIMATION = '/sample/layers/animation.usda', CRATE = '/sample/assets/crate.usda', LIGHTING = '/sample/layers/lighting.usda';
let usd;
before(async () => { usd = await load(); });
beforeEach(() => {
  usd.closeStage();
  open(usd, ROOT);
});

const text = (layer) => JSON.parse(usd.layerText(layer, true)).text;
const state = () => JSON.parse(usd.layers());
const attr = (prim, name) => JSON.parse(usd.primInfo(prim, 1))?.attrs.find((a) => a.name === name);
const set = (layer, prim, name, value, time = NaN, gesture = 0) =>
  JSON.parse(usd.setValue(layer, prim, name, value, time, gesture));

test('writes to the edit target, and undo leaves no trace', () => {
  assert.equal(state().target, ROOT);
  const before = text(ROOT);
  assert.deepEqual(set('', '/World/Ball', 'radius', '0.5'), { ok: true });
  assert.match(text(ROOT), /over "Ball"[^}]*double radius = 0\.5/);
  assert.equal(attr('/World/Ball', 'radius').value, '0.5');
  assert.ok(attr('/World/Ball', 'radius').own);
  assert.deepEqual(state().unsaved, [ROOT]);
  // This one also has to create the prims above.
  set('', '/World/Tentacle/Rig/Skin', 'doubleSided', 'true');
  const after = text(ROOT);
  assert.match(after, /over "Skin"/);
  JSON.parse(usd.undo());
  assert.doesNotMatch(text(ROOT), /Tentacle/);
  usd.undo();
  assert.equal(text(ROOT), before);
  assert.deepEqual(state().unsaved, []);
  assert.equal(state().redo, 'Set radius on Ball');
  usd.redo();
  usd.redo();
  assert.equal(text(ROOT), after);
});

test('says when a stronger layer wins', () => {
  usd.setTarget(ANIMATION);
  const result = set('', '/World/Ball', 'primvars:displayColor', '[(0, 1, 0)]');
  assert.deepEqual(result, { ok: true, winner: ROOT });
  assert.match(attr('/World/Ball', 'primvars:displayColor').value, /0\.86/);
  assert.match(text(ANIMATION), /displayColor = \[\(0, 1, 0\)\]/);
});

test('sets a key where the layer has keys, and says when a value hides them', () => {
  const name = 'xformOp:translate';
  const hides = set('', '/World/Ball', name, '(0, 1, 0)', 5);
  assert.equal(hides.hiddenIn, ANIMATION);
  assert.ok(hides.hiddenSamples > 40);
  usd.undo();
  usd.setTarget(ANIMATION);
  assert.deepEqual(set('', '/World/Ball', name, '(7, 8, 9)', 5), { ok: true });
  const keys = JSON.parse(usd.timeSamples(ANIMATION, '/World/Ball', name));
  assert.equal(keys.find((k) => k.time === 5).value, '(7, 8, 9)');
  const count = keys.length;
  usd.removeValue(ANIMATION, '/World/Ball', name, 5);
  assert.equal(JSON.parse(usd.timeSamples(ANIMATION, '/World/Ball', name)).length, count - 1);
  usd.undo();
  usd.undo();
  assert.deepEqual(state().unsaved, []);
});

test('takes a drag as one step', () => {
  const before = text(ROOT);
  const drag = (gesture, run) => { for (const v of ['0.4', '0.5', '0.6']) run(v, gesture); };
  drag(7, (v, g) => set('', '/World/Ball', 'radius', v, NaN, g));
  drag(8, (v, g) => set('', '/World/Ball', 'radius', v + '1', NaN, g));
  drag(9, (v, g) => usd.setMetadata('', '/', '', 'metersPerUnit', '', v, g));
  usd.undo();
  assert.equal(JSON.parse(usd.stageInfo()).metersPerUnit, 1);
  assert.equal(attr('/World/Ball', 'radius').value, '0.61');
  usd.undo();
  assert.equal(attr('/World/Ball', 'radius').value, '0.6');
  usd.undo();
  assert.equal(text(ROOT), before);
  assert.equal(state().undo, '');
  usd.redo();
  usd.redo();
  assert.equal(attr('/World/Ball', 'radius').value, '0.61');
  // Keys too, including one that was not there before.
  usd.setTarget(ANIMATION);
  const keys = text(ANIMATION);
  for (const t of [5, 5.5, 5, 5.5]) set('', '/World/Ball', 'xformOp:translate', `(${t}, 1, 2)`, t, 10);
  usd.undo();
  assert.equal(text(ANIMATION), keys);
});

test('undoes and redoes any mix of edits exactly', () => {
  let seed = 7;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const pick = (list) => list[random(list.length)];
  const LAYERS = [ROOT, LAYOUT, ANIMATION, CRATE];
  const all = () => LAYERS.map(text).join('\n----\n');
  const PRIMS = ['/World/Ball', '/World/Floor', '/World/CrateA', '/World/Tentacle', '/World/Tentacle/Rig/Skin'];
  const edits = [
    () => usd.setMetadata('', pick(PRIMS), '', pick(['comment', 'kind', 'documentation', 'customData:a:b']), 'string', `x${random(9)}`, 0),
    () => usd.setMetadata('', pick(PRIMS), '', 'active', '', pick(['true', 'false']), 0),
    () => usd.removeMetadata('', pick(PRIMS), '', pick(['active', 'kind', 'comment', 'customData:a:b'])),
    () => usd.setValue('', pick(PRIMS), 'visibility', pick(['inherited', 'invisible']), 1, 0),
    () => usd.setValue('', pick(PRIMS), 'xformOp:translate', `(${random(9)}, 0, 1)`, random(9), random(3)),
    () => usd.setValue('', '/World/Ball', 'radius', String(random(9) + 1), 1, random(3)),
    () => usd.removeValue('', pick(PRIMS), pick(['visibility', 'radius', 'xformOp:translate']), NaN),
    () => usd.removeValue(ANIMATION, '/World/Ball', 'xformOp:translate', random(40) + 1),
    () => usd.setVariant('', '/World/CrateA', 'finish', pick(['wood', 'metal', ''])),
    () => usd.removePrim('', pick(PRIMS)),
    () => usd.removePrim(CRATE, pick(['/Crate/Box', '/Crate/Looks/Wood', '/Crate{finish=metal}Looks'])),
    () => usd.setVariant(CRATE, '/Crate', 'finish', pick(['wood', 'metal', ''])),
  ];
  const seen = [all()];
  let steps = 0;
  for (let i = 0; i < 400; ++i) {
    usd.setTarget(pick(LAYERS));
    const label = state().undo;
    if (!JSON.parse(pick(edits)()).ok) {
      assert.equal(state().undo, label);
      continue;
    }
    ++steps;
    // An edit that joined the last one, or that changed nothing, has no step.
    if (all() !== seen.at(-1)) seen.push(all());
  }
  assert.ok(steps > 150, String(steps));
  const back = [all()];
  while (state().undo) {
    usd.undo();
    if (all() !== back.at(-1)) back.push(all());
  }
  assert.equal(back.at(-1), seen[0]);
  assert.deepEqual(state().unsaved, []);
  // Every state on the way back is one from the way there, in the same order.
  let at = seen.length;
  for (const s of back) {
    at = seen.lastIndexOf(s, at - 1);
    assert.ok(at >= 0);
  }
  const forth = [all()];
  while (state().redo) {
    usd.redo();
    if (all() !== forth.at(-1)) forth.push(all());
  }
  assert.deepEqual(forth, back.reverse());
});

test('refuses what is not a value of that type', () => {
  const before = text(ROOT);
  for (const bad of ['', 'abc', '(1, 2)', '1\n    double b = 2', '1\n}\nover "y"\n{\n'])
    assert.equal(set('', '/World/Ball', 'radius', bad).ok, false, bad);
  for (const bad of ['(1, 2)', '(1, 2, 3, 4)', '3', '[(1, 2, 3)]'])
    assert.equal(set('', '/World/Ball', 'xformOp:translate', bad).ok, false, bad);
  assert.match(set('', '/World/Ball', 'radius', 'x').error, /not a valid double/);
  assert.equal(set('', '/World/Nobody', 'radius', '1').ok, false);
  assert.equal(text(ROOT), before);
  assert.equal(state().undo, '');
});

test('gives values back the way it takes them', () => {
  for (const [prim, name] of [['/World/Ball', 'primvars:displayColor'], ['/World/Ball', 'xformOpOrder'],
    ['/World/Cameras/Main', 'xformOp:transform'], ['/World/Cameras/Main', 'clippingRange'],
    ['/World/Floor', 'faceVertexCounts'], ['/World/Ball', 'visibility'], ['/World/CrateA/Looks/Wood/Color', 'inputs:file']]) {
    assert.ok(attr(prim, name), `${prim}.${name}`);
    const value = JSON.parse(usd.valueText('', prim, name, 1));
    assert.ok(value, name);
    assert.equal(set('', prim, name, value).ok, true, `${name} = ${value}`);
    assert.equal(JSON.parse(usd.valueText('', prim, name, 1)), value);
  }
});

test('edits one layer directly, also inside of variants', () => {
  const specs = JSON.parse(usd.specInfo(CRATE, '/Crate/Box', ''));
  const size = specs.attrs.find((a) => a.type === 'color3f[]' || a.name === 'extent');
  assert.equal(set(CRATE, '/Crate/Box', size.name, JSON.parse(usd.valueText(CRATE, '/Crate/Box', size.name, NaN))).ok, true);
  const before = text(CRATE);
  assert.ok(JSON.parse(usd.removePrim(CRATE, '/Crate/Looks')).ok);
  assert.equal(JSON.parse(usd.specInfo(CRATE, '/Crate/Looks', '')), null);
  usd.undo();
  assert.equal(text(CRATE), before);
  const [variant] = JSON.parse(usd.specChildren(CRATE, '/Crate')).filter((r) => r.variant);
  assert.ok(JSON.parse(usd.setMetadata(CRATE, variant.path, '', 'comment', '', 'hi', 0)).ok);
  assert.match(text(CRATE), /comment = "hi"|"hi"/);
});

test('sets metadata of prims and of the stage', () => {
  const meta = (layer, prim, key, value, gesture = 0) =>
    JSON.parse(usd.setMetadata(layer, prim, '', key, '', value, gesture));
  assert.ok(meta('', '/World/Floor', 'active', 'false').ok);
  assert.equal(JSON.parse(usd.primInfo('/World/Floor', 1)).active, false);
  assert.ok(JSON.parse(usd.removeMetadata('', '/World/Floor', '', 'active')).ok);
  assert.equal(JSON.parse(usd.primInfo('/World/Floor', 1)).active, true);
  assert.equal(meta('', '/World/Floor', 'active', 'maybe').ok, false);
  assert.ok(meta('', '/', 'endTimeCode', '50').ok);
  assert.equal(JSON.parse(usd.stageInfo()).end, 50);
  usd.setTarget(LAYOUT);
  assert.match(meta('', '/', 'endTimeCode', '60').error, /root layer/);
  assert.ok(meta(LAYOUT, '/', 'documentation', 'Things').ok);
  assert.match(text(LAYOUT), /Things/);
});

test('changes only the prim it is about', () => {
  set('', '/World/Ball', 'radius', '1');
  usd.takeChanges();
  for (const act of [() => set('', '/World/Ball', 'radius', '2'), () => usd.undo(), () => usd.undo()]) {
    act();
    const { resynced, changed } = JSON.parse(usd.takeChanges());
    assert.deepEqual([resynced, changed.filter((p) => p !== '/World')], [[], ['/World/Ball']]);
  }
});

test('saves in the format that the file has', () => {
  const text = new TextEncoder().encode('#usda 1.0\ndef Sphere "S"\n{\n    double radius = 1\n}\n');
  const binary = readFileSync(new URL('data/binary.usd', import.meta.url));
  for (const [source, magic] of [[text, '#usda 1.0'], [binary, 'PXR-USDC']]) {
    const file = `/sample/${magic.slice(0, 3)}.usd`;
    const reopen = (data) => {
      usd.closeStage();
      usd.FS.writeFile(file, data);
      assert.ok(JSON.parse(usd.openStage(file)).ok);
    };
    reopen(source);
    assert.ok(set('', '/S', 'radius', '2').ok);
    assert.deepEqual(state().unsaved, [file]);
    const saved = usd.FS.readFile(usd.exportLayer(file));
    assert.equal(new TextDecoder().decode(saved.subarray(0, magic.length)), magic);

    // Saving is not an edit, but undoing past it is one.
    usd.markSaved(file);
    assert.deepEqual(state().unsaved, []);
    usd.undo();
    assert.deepEqual(state().unsaved, [file]);
    usd.redo();
    assert.deepEqual(state().unsaved, []);

    reopen(saved);
    assert.equal(attr('/S', 'radius').value, '2');
  }
  assert.equal(attr('/S', 'primvars:displayOpacity').samples, 3);
});

test('leaves packages alone', () => {
  usd.closeStage();
  usd.FS.writeFile('/sample/p.usdz', readFileSync(new URL('data/package.usdz', import.meta.url)));
  assert.ok(JSON.parse(usd.openStage('/sample/p.usdz')).ok);
  const { stack: [session, root], target } = state();
  assert.ok(root.locked);
  assert.equal(target, session.id);
  assert.deepEqual(set('', '/S', 'radius', '2'), { ok: true });
  assert.equal(attr('/S', 'radius').value, '2');
  assert.deepEqual(state().unsaved, []);
  assert.match(set(root.id, '/S', 'radius', '3').error, /cannot be edited/);
  assert.equal(usd.exportLayer(root.id), '');
});

test('sends edits through a reference into its layer', () => {
  const before = text(ROOT);
  usd.setTarget(CRATE);
  assert.equal(state().target, CRATE);
  assert.deepEqual(set('', '/World/CrateB/Box', 'doubleSided', 'true'), { ok: true });
  assert.match(text(CRATE), /doubleSided = 1/);
  assert.equal(text(ROOT), before);
  assert.equal(attr('/World/CrateB/Box', 'doubleSided').own, true);
  usd.undo();
  // Prims that do not come from there cannot be edited in it.
  const ball = JSON.parse(usd.primInfo('/World/Ball', 1));
  assert.match(ball.locked, /does not come from/);
  assert.equal(set('', '/World/Ball', 'radius', '2').ok, false);
  assert.match(JSON.parse(usd.primInfo('/', 1)).locked, /root layer/);
  // Looking at one layer, while the edits go to another.
  const info = JSON.parse(usd.specInfo(ROOT, '/World/Ball', '/World/Ball'));
  assert.match(info.locked, /does not come from/);
  usd.setTarget(ROOT);
  assert.equal(JSON.parse(usd.specInfo(CRATE, '/Crate/Box', '/World/CrateB/Box')).locked, undefined);
  assert.match(JSON.parse(usd.specInfo(CRATE, '/Crate/Box', '')).locked, /not part of the composed/);
});

test('describes references and variants for reading', () => {
  const meta = (layer, prim, key) => JSON.parse(usd.specInfo(layer, prim, prim)).metadata.find((m) => m.key === key);
  assert.deepEqual(JSON.parse(usd.specInfo(LAYOUT, '/World/CrateA', '')).references[0].list,
    [{ op: 'prepend', items: [{ asset: '../assets/crate.usda', layer: CRATE }] }]);
  assert.deepEqual(meta(CRATE, '/Crate', 'variantSetNames').list, [{ op: 'prepend', items: [{ text: 'finish' }] }]);
  const crate = JSON.parse(usd.specInfo(CRATE, '/Crate', '/World/CrateA'));
  assert.deepEqual(crate.variants, [{ set: 'finish', selection: 'wood', options: ['metal', 'wood'] }]);
  assert.ok(JSON.parse(usd.setVariant(CRATE, '/Crate', 'finish', 'metal')).ok);
  assert.match(text(CRATE), /string finish = "metal"/);
  // Nothing of this makes USD complain, for any place in any layer.
  usd.takeDiagnostics();
  for (const layer of [ROOT, LAYOUT, ANIMATION, LIGHTING, CRATE])
    for (const path of ['/', ...JSON.parse(usd.findRows(layer, '', 999)).paths]) {
      usd.specInfo(layer, path, '');
      const prim = usd.primFromSpec(layer, path);
      if (prim) usd.primInfo(prim, 1);
    }
  assert.deepEqual(JSON.parse(usd.takeDiagnostics()), []);
  // A layer that selects a variant which it gets through a reference.
  const placed = JSON.parse(usd.specInfo(LAYOUT, '/World/CrateB', '/World/CrateB')).variants;
  if (placed.length) assert.deepEqual(placed[0].options, ['metal', 'wood']);
});

test('reads the files again, and keeps the rest', () => {
  const [session] = state().stack;
  usd.setTarget(session.id);
  set('', '/World/Floor', 'visibility', 'invisible');
  usd.setTarget(LAYOUT);
  set('', '/World/Ball', 'radius', '4');
  usd.setLayerMuted(LIGHTING, true);
  const source = usd.FS.readFile(ROOT, { encoding: 'utf8' });
  usd.FS.writeFile('/tmp/next.usda', '#usda 1.0\n(');
  assert.equal(usd.canRead('/tmp/next.usda'), false);
  assert.equal(usd.canRead(ROOT), true);
  usd.releaseLayers();
  usd.FS.writeFile(ROOT, source.replace('0.86, 0.3, 0.42', '0, 0, 1'));
  assert.ok(open(usd, ROOT, { keep: true }).ok);
  assert.equal(attr('/World/Ball', 'primvars:displayColor').value, '[(0, 0, 1)]');
  assert.notEqual(attr('/World/Ball', 'radius').value, '4');
  assert.equal(attr('/World/Floor', 'visibility').value, 'invisible');
  assert.deepEqual([state().target, state().mutedIds, state().undo, state().unsaved], [LAYOUT, [LIGHTING], '', []]);
});
