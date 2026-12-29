// Checks of what looking for mistakes finds, and of repairing that.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { load, open } from './load.mjs';

let usd;
before(async () => { usd = await load(); });
const call = (name, ...a) => JSON.parse(usd[name](...a));
/** Checks everything, in small steps. */
const check = () => {
  let found = call('checkStage', true, 0);
  for (let last = -1; !found.groups; last = found.done) {
    assert.ok(found.done > last || found.done === 0);
    found = call('checkStage', false, 1);
  }
  return found;
};
const BAD = `#usda 1.0
def Xform "World"
{
    def Material "Red" { }
    def Mesh "Bound" { rel material:binding = </World/Red> }
    def Sphere "Outer" { def Sphere "Inner" { } }
    def Mesh "Typed" { float[] points = [1, 2] }
    def "Lost" (references = @./gone.usda@) { }
    def Shader "Tex" { uniform token info:id = "UsdUVTexture"
        asset inputs:file = @./tex/a.png@
        asset inputs:other = @./tex/a.png@ }
}
def Xform "Proto" ( instanceable = true ) { def Mesh "M" { rel material:binding = </World/Red> } }
def "One" ( instanceable = true
    references = </Proto> ) { }
def "Two" ( instanceable = true
    references = </Proto> ) { }
`;

test('has nothing to say about the sample', () => {
  open(usd, '/sample/scene.usda');
  const { groups, files, rules, total } = check();
  assert.deepEqual(groups, []);
  assert.ok(rules > 20 && total > 30);
  assert.deepEqual(files.map((f) => f.file), ['/sample/assets/textures/crate.png', '/sample/assets/textures/floor.png']);
});

test('finds mistakes, with instances only once, and repairs some', () => {
  usd.closeStage();
  usd.FS.mkdirTree('/bad');
  usd.FS.writeFile('/bad/scene.usda', BAD.replace(/\{ /g, '{\n').replace(/ \}/g, '\n}'));
  assert.ok(call('openStage', '/bad/scene.usda').ok);
  const { groups, files } = check();
  const of = (name) => groups.find((g) => g.name === name);
  assert.deepEqual(files, [{ file: '/bad/tex/a.png', prim: '/World/Tex', name: 'inputs:file', count: 2 }]);
  assert.equal(of('MissingDefaultPrim').level, 'error');
  assert.match(of('CompositionError').first[0].text, /gone\.usda/);
  const bound = of('MissingMaterialBindingAPI');
  assert.deepEqual(bound.first.map((f) => f.path).toSorted(), ['/One/M', '/Proto/M', '/World/Bound']);
  assert.ok(bound.docs && bound.rule);
  assert.ok(groups.some((g) => g.first.some((f) => f.path === '/World/Outer/Inner')));

  // The one inside of an instance is not repaired there, but the prim that it comes from is.
  assert.equal(call('fixAll', 'MissingMaterialBindingAPI').value, '2');
  assert.equal(call('fixAll', 'MissingDefaultPrim').value, '1');
  assert.match(usd.layerText('/bad/scene.usda'), /defaultPrim = "World"/);
  const after = check().groups.map((g) => g.name);
  assert.ok(!after.includes('MissingMaterialBindingAPI') && !after.includes('MissingDefaultPrim'));
  usd.undo();
  usd.undo();
  assert.ok(check().groups.some((g) => g.name === 'MissingDefaultPrim'));
});
