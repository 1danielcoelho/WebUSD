// Checks of the WebAssembly core in Node, without a browser: node --test tests/*.test.mjs
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { early, load, open } from './load.mjs';

let usd;
let rounds;

before(async () => {
  usd = await load();
  const opened = open(usd, '/sample/scene.usda');
  assert.ok(opened.ok);
  assert.deepEqual(opened.absent, []);
  rounds = opened.rounds;
});

test('loads the scene in as many rounds as it is deep', () => {
  assert.ok(rounds <= 5, `took ${rounds} rounds`);
  const info = JSON.parse(usd.stageInfo());
  assert.deepEqual([info.start, info.end, info.upAxis, info.errors], [1, 96, 'Y', []]);
});

test('lists the layer stack strongest first, and referenced layers apart', () => {
  const { stack, others } = JSON.parse(usd.layers());
  assert.equal(stack.length, 2);
  assert.deepEqual(stack[1].children.map((l) => l.name),
    ['lighting.usda', 'animation.usda', 'layout.usda']);
  assert.deepEqual(others.map((l) => l.name).sort(),
    ['crate.usda', 'tentacle.usda', 'tentacle_geo.usda']);
});

test('reports every opinion on a property, strongest first', () => {
  const p = JSON.parse(usd.propertyInfo('/World/Ball', 'primvars:displayColor', 1));
  assert.deepEqual(p.stack.map((s) => s.layer),
    ['/sample/scene.usda', '/sample/layers/animation.usda']);
  assert.match(p.value, /0\.86/);
});

test('shows one layer without composition', () => {
  const kids = JSON.parse(usd.specChildren('/sample/assets/crate.usda', '/Crate'));
  assert.deepEqual(kids.map((k) => k.name), ['Box', 'Looks', 'finish = metal', 'finish = wood']);
  assert.equal(JSON.parse(usd.specInfo('/sample/scene.usda', '/World/Ball', '')).spec, 'Over');
  assert.match(JSON.parse(usd.layerText('/sample/scene.usda', false)).text, /^#usda 1\.0/);
});

test('extracts meshes, instances, lights and cameras', () => {
  const { items, unsupported } = JSON.parse(usd.buildScene(1));
  assert.deepEqual(unsupported, []);
  const kinds = {};
  for (const i of items) kinds[i.kind] = (kinds[i.kind] ?? 0) + 1;
  assert.deepEqual(kinds, { mesh: 4, shape: 2, light: 3, camera: 1 });
  const box = items.find((i) => i.path === '/World/CrateB/Box');
  assert.equal(box.materials[0], '/World/CrateB/Looks/Metal');
  const g = usd.geometry(box.id);
  assert.equal(g.index.length, 36);
  assert.equal(g.position.length, 72);
  assert.deepEqual(g.uvNames, ['st']);
  const instances = usd.instances(items.map((i) => i.id));
  assert.equal(instances[0].matrices.length, 24 * 16);
});

test('follows a texture path to the layer that wrote it', () => {
  const m = JSON.parse(usd.materialInfo('/World/CrateA/Looks/Wood', 1));
  assert.equal(m.shader, 'UsdPreviewSurface');
  assert.equal(m.inputs.diffuseColor.texture.file, '/sample/assets/textures/crate.png');
  assert.equal(m.inputs.diffuseColor.texture.uv, 'st');
});

test('skins the tentacle over time', () => {
  const { items } = JSON.parse(usd.buildScene(1));
  const skin = items.find((i) => i.path.endsWith('/Rig/Skin'));
  assert.ok(skin.deforms);
  const tip = () => [...usd.geometry(skin.id).position.slice(-3)];
  usd.evaluate(1);
  const a = tip();
  assert.ok([...usd.evaluate(40).deformed].includes(skin.id));
  const b = tip();
  assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) > 0.2, `${a} -> ${b}`);
});

test('muting a layer takes its opinions away', () => {
  usd.setLayerMuted('/sample/layers/lighting.usda', true);
  const names = JSON.parse(usd.primChildren('/World')).map((p) => p.name);
  assert.ok(!names.includes('Lights'));
  usd.setLayerMuted('/sample/layers/lighting.usda', false);
  assert.ok(JSON.parse(usd.primChildren('/World')).some((p) => p.name === 'Lights'));
});

test('finds any text of the hierarchy, in the stage and in a layer', () => {
  const find = (layer, q, max = 100) => JSON.parse(usd.findRows(layer, q, max));
  assert.deepEqual(find('', 'pay').paths, ['/World/Tentacle']);
  assert.ok(find('', 'REF').paths.includes('/World/CrateA'));
  assert.deepEqual(find('', 'xform ref').paths, ['/World/CrateA', '/World/CrateB']);
  assert.ok(find('', 'def').paths.includes('/World/Looks'));
  assert.deepEqual(find('/sample/scene.usda', 'over').paths, ['/World/Ball']);
  assert.deepEqual(find('/sample/assets/crate.usda', 'variant').paths,
    ['/Crate{finish=metal}', '/Crate{finish=wood}']);
  assert.deepEqual([find('', 'e', 2).paths.length, find('', 'e', 2).more], [2, true]);
});

test('says which prims a variant changes', () => {
  usd.takeChanges();
  usd.setVariant('', '/World/CrateA', 'finish', 'metal');
  const { resynced, changed } = JSON.parse(usd.takeChanges());
  assert.deepEqual(resynced, ['/World/CrateA']);
  assert.ok(changed.every((p) => '/World/CrateA'.startsWith(p)), changed.join());
  assert.deepEqual(JSON.parse(usd.takeChanges()).resynced, []);
});

test('mutes the session layer', () => {
  const choice = () => JSON.parse(usd.primInfo('/World/CrateA', 1)).variants[0].selection;
  const session = JSON.parse(usd.layers()).stack[0].id;
  usd.setTarget(session);
  usd.setVariant('', '/World/CrateA', 'finish', 'wood');
  assert.equal(choice(), 'wood');
  usd.setLayerMuted(session, true);
  assert.equal(choice(), 'metal');
  const { stack, target } = JSON.parse(usd.layers());
  assert.ok(stack[0].muted);
  assert.equal(target, '/sample/scene.usda');
  usd.setLayerMuted(session, false);
  assert.equal(choice(), 'wood');
});

test('writes lists in layer metadata as text', () => {
  const { metadata } = JSON.parse(usd.specInfo('/sample/scene.usda', '/', ''));
  assert.match(metadata.find((m) => m.key === 'subLayers').value, /^\[\.\/layers\/lighting\.usda, /);
});

test('survives shaders with nothing plugged in', () => {
  usd.closeStage();
  usd.FS.writeFile('/sample/bare.usda', `#usda 1.0
def Material "M" {
    token outputs:surface.connect = </M/S.outputs:surface>
    def Shader "S" {
        uniform token info:id = "UsdPreviewSurface"
        color3f inputs:diffuseColor.connect = </M/T.outputs:rgb>
        float inputs:roughness.connect = </M/Gone.outputs:r>
        token outputs:surface
    }
    def Shader "T" { uniform token info:id = "UsdUVTexture"
        float3 outputs:rgb
    }
}
`);
  assert.ok(JSON.parse(usd.openStage('/sample/bare.usda')).ok);
  assert.equal(JSON.parse(usd.materialInfo('/M', NaN)).inputs.diffuseColor.texture.file, '');
  assert.equal(JSON.parse(usd.materialInfo('/Nowhere', NaN)).shader, '');
});

test('reports a file that does not parse', () => {
  usd.closeStage();
  usd.FS.writeFile('/sample/bad.usda', '#usda 1.0\n(\n  framesPerSecond = oops\n)\n');
  assert.equal(JSON.parse(usd.openStage('/sample/bad.usda')).ok, false);
  assert.ok(JSON.parse(usd.takeDiagnostics()).length > 0);
});

test('anchors plain texture paths that USD could not check', () => {
  usd.closeStage();
  usd.FS.writeFile('/sample/plain.usda', `#usda 1.0
def Material "M" {
    token outputs:surface.connect = </M/S.outputs:surface>
    def Shader "S" {
        uniform token info:id = "UsdPreviewSurface"
        color3f inputs:diffuseColor.connect = </M/T.outputs:rgb>
        token outputs:surface
    }
    def Shader "T" {
        uniform token info:id = "UsdUVTexture"
        asset inputs:file = @tex/a.png@
        float3 outputs:rgb
    }
}
`);
  usd.openStage('/sample/plain.usda');
  assert.equal(JSON.parse(usd.materialInfo('/M', NaN)).inputs.diffuseColor.texture.file,
    '/sample/tex/a.png');
});

test('notes files that are not there', () => {
  usd.closeStage();
  usd.FS.writeFile('/sample/broken.usda',
    '#usda 1.0\n(subLayers = [@./gone.usda@])\ndef "A" (references = @F:\\lib\\b.usd@) {}\n');
  const { misses } = JSON.parse(usd.openStage('/sample/broken.usda'));
  assert.ok(misses.includes('/sample/gone.usda'));
  assert.ok(misses.includes('/F:/lib/b.usd'));
  const sub = JSON.parse(usd.layers()).stack[1].children[0];
  assert.ok(sub.missing);
});

test('does all of that without the part that has Python', () => {
  assert.deepEqual(early, []);
});
