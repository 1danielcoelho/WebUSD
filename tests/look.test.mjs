// Checks of schemas, variants, keys, statistics, and of which materials are drawn.
import assert from 'node:assert/strict';
import { before, beforeEach, test } from 'node:test';
import { load, open } from './load.mjs';

const ROOT = '/sample/scene.usda', LAYOUT = '/sample/layers/layout.usda', ANIMATION = '/sample/layers/animation.usda', CRATE = '/sample/assets/crate.usda';
let usd;
before(async () => { usd = await load(); });
beforeEach(() => {
  usd.closeStage();
  usd.setMaterialView('preview', '');
  open(usd, ROOT);
});
const call = (name, ...a) => JSON.parse(usd[name](...a));
const prim = (path, t = 1) => JSON.parse(usd.primInfo(path, t));
const attr = (path, name, t) => prim(path, t).attrs.find((a) => a.name === name);
const schemas = (path, layer = '') => JSON.parse(usd.apiSchemas(layer, path));
const apply = (path, name, on = true, layer = '') => call('applySchema', layer, path, name, on);
const undoes = (before) => {
  usd.undo();
  assert.equal(usd.layerText(ROOT), before);
};
/** Opens a scene that is made up for a check. */
const openText = (text) => {
  usd.closeStage();
  // Each statement needs a line of its own.
  const lines = text.replace(/\{ (?=\w)/g, '{\n').replace(/ \}/g, '\n}');
  usd.FS.writeFile('/sample/made-up.usda', `#usda 1.0\n${lines}`);
  assert.ok(open(usd, '/sample/made-up.usda', { keep: true }).ok);
};

test('applies and removes schemas', () => {
  const before = usd.layerText(ROOT);
  const { applied, builtIn, known } = schemas('/World/Ball');
  assert.deepEqual([applied, builtIn], [[], []]);
  assert.ok(known.some((k) => k.name === 'CollectionAPI' && k.many));
  assert.ok(known.some((k) => k.name === 'PhysicsRigidBodyAPI' && !k.many));
  assert.deepEqual(apply('/World/Ball', 'PhysicsRigidBodyAPI'), { ok: true });
  assert.match(usd.layerText(ROOT), /prepend apiSchemas = \["PhysicsRigidBodyAPI"\]/);
  assert.ok(attr('/World/Ball', 'physics:rigidBodyEnabled'));
  assert.ok(apply('/World/Ball', 'CollectionAPI:lights').ok);
  assert.ok(apply('/World/Ball', 'StudioTagAPI').ok); // unknown to USD
  assert.deepEqual(schemas('/World/Ball').applied, ['PhysicsRigidBodyAPI', 'CollectionAPI:lights', 'StudioTagAPI']);
  assert.match(apply('/World/Ball', 'StudioTagAPI').error, /applied already/);
  assert.match(apply('/World/Ball', 'CollectionAPI').error, /needs a name/);
  assert.match(apply('/World/Ball', 'PhysicsMassAPI:x').error, /only be applied once/);
  assert.match(apply('/World/Ball', 'a b').error, /cannot be the name/);
  usd.undo();
  usd.undo();
  assert.ok(apply('/World/Ball', 'PhysicsRigidBodyAPI', false).ok);
  assert.doesNotMatch(usd.layerText(ROOT), /apiSchemas/);
  usd.undo();
  undoes(before);
});

test('takes away a schema that a weaker layer applies', () => {
  const before = usd.layerText(ROOT);
  assert.ok(apply('/World/Floor', 'MaterialBindingAPI', false).ok);
  assert.match(usd.layerText(ROOT), /delete apiSchemas = \["MaterialBindingAPI"\]/);
  assert.deepEqual(schemas('/World/Floor').applied, []);
  // And back.
  assert.ok(apply('/World/Floor', 'MaterialBindingAPI').ok);
  assert.deepEqual(schemas('/World/Floor').applied, ['MaterialBindingAPI']);
  usd.undo();
  undoes(before);
  // A stronger layer wins.
  apply('/World/Floor', 'MaterialBindingAPI', false);
  usd.setTarget(LAYOUT);
  apply('/World/Floor', 'PhysicsMassAPI');
  assert.deepEqual(schemas('/World/Floor').applied, ['PhysicsMassAPI']);
  // Directly in a layer.
  assert.deepEqual(schemas('/World/Floor', LAYOUT).applied, ['MaterialBindingAPI', 'PhysicsMassAPI']);
  assert.ok(apply('/World/Floor', 'PhysicsMassAPI', false, LAYOUT).ok);
  const light = JSON.parse(usd.primChildren('/World')).map((r) => r.path);
  assert.ok(light.length);
});

test('adds variants, and edits go into them', () => {
  const before = usd.layerText(ROOT);
  assert.ok(call('addVariant', '', '/World/Ball', 'size', 'big').ok);
  assert.deepEqual(prim('/World/Ball').variants, [{ set: 'size', selection: 'big', options: ['big'] }]);
  assert.ok(call('setVariantTarget', '/World/Ball', 'size', 'big').ok);
  assert.deepEqual(JSON.parse(usd.layers()).inVariant, { prim: '/World/Ball', set: 'size', name: 'big' });
  // The layers of the scene itself are stronger than any variant.
  assert.equal(call('setValue', '', '/World/Ball', 'radius', '3', NaN, 0).winner, ANIMATION);
  assert.ok(call('addPrim', '', '/World/Ball', 'Knob', 'Cube').ok);
  assert.ok(call('addProperty', '', '/World/Ball', 'weight', 'float', false, '5').ok);
  assert.ok(attr('/World/Ball', 'weight').own);
  assert.match(usd.layerText(ROOT), /variantSet "size" = \{\s*"big" \{[^]*double radius = 3[^]*float weight = 5[^]*def Cube "Knob"/);
  // Not those elsewhere.
  call('setValue', '', '/World/Floor', 'doubleSided', 'true', NaN, 0);
  assert.match(usd.layerText(ROOT), /over "Floor"/);
  assert.ok(call('addVariant', '', '/World/Ball', 'size', 'small').ok);
  // Another variant is selected now.
  assert.equal(JSON.parse(usd.layers()).inVariant, undefined);
  assert.equal(attr('/World/Ball', 'weight'), undefined);
  assert.match(call('addVariant', '', '/World/Ball', 'size', 'small').error, /already has a variant/);
  assert.match(call('addVariant', '', '/World/Ball', 'a b', 'small').error, /cannot be the name/);
  assert.match(call('setVariantTarget', '/World/Ball', 'size', 'big').error, /not selected/);
  for (let i = 0; i < 5; ++i) usd.undo();
  undoes(before);
  // In a layer.
  assert.ok(call('addVariant', CRATE, '/Crate', 'finish', 'gold').ok);
  assert.ok(call('addVariant', CRATE, '/Crate', 'lod', 'high').ok);
  assert.deepEqual(prim('/World/CrateA').variants.map((v) => v.options), [['high'], ['gold', 'metal', 'wood']]);
});

test('makes keys', () => {
  const before = usd.layerText(ROOT);
  assert.deepEqual(call('addKey', '', '/World/Floor', 'visibility', 10), { ok: true, value: 'at 10' });
  assert.match(usd.layerText(ROOT), /visibility\.timeSamples = \{\s*10: "inherited"/);
  undoes(before);
  // Between two keys of a weaker layer.
  call('addKey', '', '/World/Ball', 'xformOp:translate', 2);
  assert.match(usd.layerText(ROOT), /2: \(2, 0\.4/);
  undoes(before);
  assert.match(call('addKey', '', '/World/Ball', 'xformOpOrder', 2).error, /uniform/);
  assert.match(call('addKey', '', '/World/Ball', 'nothing', 2).error, /no such attribute/);
});

test('inherits and specializes', () => {
  const before = usd.layerText(ROOT);
  call('addPrim', '', '/', 'Shared', '');
  call('addProperty', '', '/Shared', 'tint', 'float', false, '7');
  assert.equal(call('addReference', '', '/World/Ball', 'inherits', '', '/Shared').value, '</Shared>'.replace(/^/, ''));
  assert.equal(attr('/World/Ball', 'tint').value, '7');
  const list = prim('/World/Ball').references;
  assert.deepEqual(list.map((r) => [r.kind, r.own, r.list[0].items[0].path]), [['inherits', true, '/Shared']]);
  assert.ok(call('removeReference', '', '/World/Ball', 'inherits', 'prepend', 0).ok);
  assert.equal(attr('/World/Ball', 'tint'), undefined);
  assert.ok(call('addReference', '', '/World/Ball', 'specializes', '', '/Shared').ok);
  assert.match(call('addReference', '', '/World/Ball', 'inherits', '', '').error, /path of a prim|Choose/);
  for (let i = 0; i < 4; ++i) usd.undo();
  undoes(before);
});

const MATERIAL = (name, outputs, inside) => `def Material "${name}" {\n${outputs}\n${inside}\n}\n`;
const LOOKS = `def "Looks" {
${MATERIAL('Plain', 'token outputs:surface.connect = </Looks/Plain/S.outputs:surface>\ntoken outputs:mtlx:surface.connect = </Looks/Plain/X.outputs:out>',
  `def Shader "S" { uniform token info:id = "UsdPreviewSurface"\n color3f inputs:diffuseColor = (1, 0, 0)\n token outputs:surface }
   def Shader "X" { uniform token info:id = "ND_standard_surface_surfaceshader"
     color3f inputs:base_color.connect = </Looks/Plain/Mix.outputs:out>\n float inputs:specular_roughness.connect = </Looks/Plain/R.outputs:outg>
     float inputs:metalness = 0.5\n color3f inputs:opacity = (0.2, 0.4, 0.6)\n token outputs:out }
   def Shader "Mix" { uniform token info:id = "ND_multiply_color3"\n color3f inputs:in1.connect = </Looks/Plain/Img.outputs:out>\n color3f outputs:out }
   def Shader "Img" { uniform token info:id = "ND_tiledimage_color3"
     asset inputs:file = @./base.png@ (colorSpace = "srgb_texture")\n float2 inputs:uvtiling = (2, 3)\n color3f outputs:out }
   def Shader "R" { uniform token info:id = "ND_separate3_vector3"\n float3 inputs:in.connect = </Looks/Plain/Orm.outputs:out>\n float outputs:outg }
   def Shader "Orm" { uniform token info:id = "ND_image_vector3"\n asset inputs:file = @./orm.png@\n float3 outputs:out }`)}
${MATERIAL('Only', 'token outputs:arnold:surface.connect = </Looks/Only/S.outputs:out>',
  'def Shader "S" { uniform token info:id = "arnold:standard_surface"\n color3f inputs:base_color = (0, 1, 0)\n float inputs:transmission = 1\n token outputs:out }')}
${MATERIAL('Other', 'token outputs:ri:surface.connect = </Looks/Other/S.outputs:out>', 'def Shader "S" { uniform token info:id = "PxrLayer"\n token outputs:out }')}
}`;

test('draws the surface of a render context', () => {
  openText(LOOKS);
  const scene = JSON.parse(usd.buildScene(1));
  assert.deepEqual(scene.contexts, ['arnold', 'mtlx', 'ri']);
  const info = (name) => JSON.parse(usd.materialInfo(`/Looks/${name}`, 1));
  assert.deepEqual(info('Plain').inputs.diffuseColor.value, [1, 0, 0]);
  // Without a surface for all renderers, any that can be drawn.
  assert.ok(info('Only').drawn);
  assert.deepEqual(info('Only').inputs.diffuseColor.value, [0, 1, 0]);
  assert.ok(info('Only').inputs.opacity.value < 0.3);
  assert.equal(info('Other').drawn, false);
  usd.setMaterialView('preview', 'mtlx');
  const { shader, drawn, inputs } = info('Plain');
  assert.deepEqual([shader, drawn], ['ND_standard_surface_surfaceshader', true]);
  assert.deepEqual(inputs.diffuseColor.texture, { file: '/sample/base.png', output: 'rgb', wrapS: 'repeat', wrapT: 'repeat',
    sourceColorSpace: 'sRGB', transform: [2, 3, 0, 0, 0] });
  assert.equal(inputs.roughness.texture.output, 'g');
  assert.equal(inputs.metallic.value, 0.5);
  assert.ok(Math.abs(inputs.opacity.value - 0.4) < 1e-6);
  assert.deepEqual(info('Only').inputs.diffuseColor.value, [0, 1, 0]);
});

test('materials for a purpose', () => {
  const bind = (path, to, purpose) => call('bindMaterial', path, to, purpose);
  const bound = () => JSON.parse(usd.buildScene(1)).items.find((i) => i.path === '/World/Floor').materials[0];
  const [plain, wood] = ['/World/Looks/Floor', '/World/CrateA/Looks/Wood'];
  assert.equal(bound(), plain);
  assert.ok(bind('/World/Floor', wood, 'full').ok);
  assert.match(usd.layerText(ROOT), /rel material:binding:full = <\/World\/CrateA\/Looks\/Wood>/);
  assert.equal(bound(), plain);
  usd.setMaterialView('full', '');
  assert.equal(bound(), wood);
  assert.equal(prim('/World/Floor').material.path, wood);
  usd.setMaterialView('', '');
  assert.equal(bound(), plain);
  assert.ok(bind('/World/Floor', wood, 'preview').ok);
  usd.setMaterialView('preview', '');
  assert.equal(bound(), wood);
});

test('counts what is in the scene', () => {
  const s = JSON.parse(usd.statistics());
  assert.ok(s.prims > 30 && s.ms >= 0);
  assert.equal(s.meshes, 3);          // the floor and two crates
  assert.equal(s.skinnedMeshes, 1);
  assert.equal(s.meshSizes.counts[0], 3);
  assert.equal(s.depths.counts.reduce((a, b) => a + b), s.prims);
  assert.deepEqual(s.contexts, ['']);
  assert.equal(s.largest[0].path, '/World/Tentacle/Rig/Skin');
  openText(`def PointInstancer "P" (instanceable = false) {
    rel prototypes = [</P/Q>, </P/M>]
    int[] protoIndices = [0, 1, 1]\n point3f[] positions = [(0,0,0),(1,0,0),(2,0,0)]
    def PointInstancer "Q" { rel prototypes = </P/M>\n int[] protoIndices = [0, 0]\n point3f[] positions = [(0,0,0),(1,0,0)] }
    def Mesh "M" { int[] faceVertexCounts = [3, 3, 3] }
  }`);
  const n = JSON.parse(usd.statistics());
  assert.deepEqual([n.pointInstancers, n.points, n.nested, n.meshes], [2, 5, true, 1]);
  assert.deepEqual(n.most, [{ path: '/P', count: 3 }, { path: '/P/Q', count: 2 }]);
});

test('writes the whole scene as one layer', () => {
  const text = usd.FS.readFile(usd.exportStage('usda'), { encoding: 'utf8' });
  assert.doesNotMatch(text, /references|subLayers/);
  assert.match(text, /@\.\/assets\/textures\/crate\.png@/);
  assert.match(text, /def Xform "CrateA"[^]*def Mesh "Box"/);
});
