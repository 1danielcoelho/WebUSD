// The console's Python, with USD's modules, on the open stage.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { load, open } from './load.mjs';

let usd;
before(async () => {
  usd = await load({ python: true });
  open(usd, '/sample/scene.usda');
  usd.setTarget('/sample/scene.usda');
});

/** @returns {{ output: [string, string][], failed: boolean, selected: string[] | null }} */
const run = (code, { file = '', prims = [], time = NaN } = {}) => JSON.parse(usd.runPython(code, file, prims, time)).result;
const text = (code, options) => run(code, options).output.map(([, t]) => t).join('\n');

test('knows the stage, the selection and the time', () => {
  assert.equal(text('stage.GetRootLayer().identifier'), "'/sample/scene.usda'");
  assert.equal(text('prim.GetPath(), len(prims), frame.GetValue()', { prims: ['/World/Ball'], time: 5 }),
    "(Sdf.Path('/World/Ball'), 1, 5.0)");
  assert.equal(text('print(prim, prims)'), 'None []');
  assert.equal(text('usdviewApi.prim == prim, usdviewApi.stage == stage', { prims: ['/World/Ball'] }), '(True, True)');
});

test('keeps names from one run to the next, and shows the last value', () => {
  assert.deepEqual(run('a = 2').output, []);
  assert.deepEqual(run('print("x")\na * 21').output, [['info', 'x\n42']]);
  assert.equal(text('_ + 1'), '43');
  assert.equal(text('def twice(x):\n  return x * 2\ntwice(a)'), '4');
});

test('one run is one step to undo, in the layer with the pencil', () => {
  const before = JSON.parse(usd.layerText('/sample/scene.usda', false)).text;
  assert.equal(run('for p in stage.Traverse():\n  if p.IsA(UsdGeom.Sphere): UsdGeom.Sphere(p).GetRadiusAttr().Set(3)').failed, false);
  assert.match(JSON.parse(usd.layerText('/sample/scene.usda', false)).text, /double radius = 3/);
  assert.match(JSON.parse(usd.layers()).undo, /^Run for p in stage/);
  assert.ok(JSON.parse(usd.undo()).ok);
  assert.equal(JSON.parse(usd.layerText('/sample/scene.usda', false)).text, before);
  assert.ok(JSON.parse(usd.redo()).ok);
  usd.undo();
});

test('tells where a script failed, and what it did can be undone', () => {
  const { output, failed } = run('stage.DefinePrim("/New", "Cube")\nx = 1 / 0', { file: 'my.py' });
  assert.ok(failed);
  assert.equal(output[0][0], 'error');
  assert.match(output[0][1], /File "my.py", line 2, in <module>\n\s+x = 1 \/ 0\n[^]*ZeroDivisionError/);
  assert.doesNotMatch(output[0][1], /webusd_console/);
  assert.ok(JSON.parse(usd.primInfo('/New', NaN)));
  assert.equal(JSON.parse(usd.layers()).undo, 'Run my.py');
  usd.undo();
  assert.equal(JSON.parse(usd.primInfo('/New', NaN)), null);
  assert.match(text('def f(:'), /SyntaxError/);
  assert.match(text('prim.Nope()', { prims: ['/World'] }), /AttributeError/);
});

test('reports errors of USD as exceptions', () => {
  assert.match(text('stage.DefinePrim("not a path")'), /Error/);
  assert.match(text('stage.GetPrimAtPath("/World").GetAttribute("x").Set(4)'), /Tf.ErrorException/);
});

test('sends edits to another layer if the script asks for it', () => {
  run('stage.SetEditTarget(Sdf.Layer.Find("/sample/layers/layout.usda"))\nstage.DefinePrim("/Here")');
  assert.equal(JSON.parse(usd.layers()).target, '/sample/layers/layout.usda');
  assert.equal(JSON.parse(usd.specInfo('/sample/layers/layout.usda', '/Here', '')).spec, 'Def');
  usd.undo();
  usd.setTarget('/sample/scene.usda');
});

test('tells whether anything changed', () => {
  const edited = (code) => JSON.parse(usd.runPython(code, '', [], NaN)).edited;
  assert.equal(edited('prim'), false);
  assert.equal(edited('stage.DefinePrim("/New")'), true);
  usd.undo();
  assert.equal(edited('Sdf.Layer.CreateAnonymous()'), false);
});

test('leaves saving to the page', () => {
  assert.match(text('stage.DefinePrim("/New")\nstage.Save()'), /Ctrl\+S/);
  assert.ok(JSON.parse(usd.layers()).unsaved.length);
  usd.undo();
});

test('selects prims', () => {
  assert.deepEqual(run('select("/World/Ball")').selected, ['/World/Ball']);
  assert.deepEqual(run('usdviewApi.dataModel.selection.setPrim(stage.GetPrimAtPath("/World"))').selected, ['/World']);
  assert.ok(run('select("/Nope")').failed);
  assert.equal(run('1').selected, null);
});

test('completes names, attributes and paths', () => {
  const names = (t) => JSON.parse(usd.completePython(t))[0].map(([n]) => n);
  assert.deepEqual(names('UsdGeom.Sphe'), ['Sphere']);
  assert.ok(names('stage.GetPr').includes('GetPrimAtPath'));
  assert.deepEqual(names('stage.GetPrimAtPath("/World/Ba'), ['Ball']);
  assert.deepEqual(names('stage.GetAttributeAtPath("/World/Ball.rad'), ['radius']);
  assert.deepEqual(names('nothing.like.th'), []);
  assert.ok(names('sta').includes('stage'));
});

test('has the modules that scripts use', () => {
  const { output, failed } = run(`import collections, csv, dataclasses, datetime, functools, itertools, json, math, os, pathlib, random, re, sys, typing
from pxr import Ar, Gf, Kind, Pcp, Plug, Sdf, Sdr, Tf, Trace, Usd, UsdGeom, UsdHydra, UsdLux, UsdMedia, UsdPhysics
from pxr import UsdProc, UsdRender, UsdRi, UsdShade, UsdSkel, UsdUI, UsdUtils, UsdVol, Vt, Work
UsdGeom.BBoxCache(Usd.TimeCode(1), ['default']).ComputeWorldBound(stage.GetPrimAtPath('/World/Floor')).ComputeAlignedRange()`);
  assert.equal(failed, false, output[0]?.[1]);
  assert.match(output[0][1], /^Gf.Range3d/);
  assert.match(text('help'), /usdviewApi/);
  assert.match(text('help(UsdGeom.Sphere.GetRadiusAttr)'), /GetRadiusAttr/);
});

test('runs a file like Python would', () => {
  const file = 'my tool.py';
  assert.equal(text('import sys\nif __name__ == "__main__":\n    print(__file__, sys.argv)', { file }), "my tool.py ['my tool.py']");
  assert.match(text('__file__'), /NameError/);
  assert.match(text('import numpy'), /No module named 'numpy'[^]*Only USD's modules/);
});

test('forgets the scene when it is closed', () => {
  usd.closeStage();
  assert.ok(open(usd, '/sample/scene.usda').ok);
  assert.equal(text('stage.GetRootLayer().identifier'), "'/sample/scene.usda'");
  assert.match(text('a'), /NameError/);
});

test('undoes what a script does to layers that it opens itself', () => {
  usd.setTarget('/sample/scene.usda');
  usd.FS.writeFile('/sample/other.usda', '#usda 1.0\ndef Cube "Box"\n{\n    double size = 1\n}\n');
  const text = (id) => JSON.parse(usd.layerText(id, false)).text;
  const before = text('/sample/scene.usda');
  assert.deepEqual(run(`other = Sdf.Layer.FindOrOpen('/sample/other.usda')
other.GetAttributeAtPath('/Box.size').default = 5
del other.GetPrimAtPath('/Box').properties['size']
Sdf.CreatePrimInLayer(other, '/Added')
stage.GetRootLayer().subLayerPaths.append('./other.usda')
scratch = Sdf.Layer.CreateAnonymous()
Sdf.CreatePrimInLayer(scratch, '/Mine')`, { file: 'edit.py' }), { output: [], failed: false, selected: null });
  assert.ok(JSON.parse(usd.primInfo('/Added', NaN)));
  assert.deepEqual(JSON.parse(usd.layers()).steps.at(-1).label, 'Run edit.py');
  assert.ok(JSON.parse(usd.undo()).ok);
  assert.equal(text('/sample/scene.usda'), before);
  assert.match(text('/sample/other.usda'), /double size = 1/);
  assert.doesNotMatch(text('/sample/other.usda'), /Added/);
  assert.ok(JSON.parse(usd.redo()).ok);
  assert.match(text('/sample/other.usda'), /Added/);
  assert.doesNotMatch(text('/sample/other.usda'), /double size/);
  assert.equal(run('scratch.GetPrimAtPath("/Mine").name').output[0][1], "'Mine'");
  usd.undo();
});

test('does not count what a script only makes for itself', () => {
  const steps = () => JSON.parse(usd.layers()).steps.length;
  const before = steps();
  const { edited } = JSON.parse(usd.runPython('l = Sdf.Layer.CreateAnonymous()\nSdf.CreatePrimInLayer(l, "/A")\ndel l', '', [], NaN));
  assert.equal(edited, false);
  assert.equal(steps(), before);
});
