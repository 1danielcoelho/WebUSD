// What keeps large scenes small: payloads, instances and shared vertices.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { nextIndent } from '../src/ui/indent.ts';
import { load, open } from './load.mjs';

let usd;
before(async () => { usd = await load(); });
const items = () => JSON.parse(usd.buildScene(1)).items;
const row = (parent, name) => JSON.parse(usd.primChildren(parent)).find((r) => r.name === name);

const CITY = `#usda 1.0
(
    defaultPrim = "City"
)
def Xform "City"
{
    def Xform "A" (
        prepend payload = @./house.usda@
    )
    {
        float3[] extentsHint = [(0, 0, 0), (1, 2, 3)]
        double3 xformOp:translate = (5, 0, 0)
        uniform token[] xformOpOrder = ["xformOp:translate"]
    }
    def Xform "B" (
        prepend payload = @./house.usda@
    )
    {
    }
}
`;
const HOUSE = `#usda 1.0
(
    defaultPrim = "House"
)
def Xform "House"
{
    def Cube "Walls" {}
    def "Inside" (
        prepend payload = @./chair.usda@
    )
    {
    }
}
`;
const CHAIR = `#usda 1.0
(
    defaultPrim = "Chair"
)
def Xform "Chair"
{
    def Sphere "Seat" {}
}
`;

/** Opens a scene without its payloads. */
function city() {
  usd.closeStage();
  usd.FS.mkdirTree('/city');
  for (const [name, text] of Object.entries({ city: CITY, house: HOUSE, chair: CHAIR })) usd.FS.writeFile(`/city/${name}.usda`, text);
  assert.ok(JSON.parse(usd.openStage('/city/city.usda')).ok);
}
const loadAll = () => {
  const all = [];
  for (;;) {
    const { loaded, left } = JSON.parse(usd.loadMore(1000));
    all.push(...loaded);
    if (!left) return all.sort();
  }
};

test('opens without payloads, shows boxes, and loads them bit by bit', () => {
  city();
  assert.deepEqual(items(), []);
  assert.ok(row('/City', 'A').unloaded);
  const boxes = JSON.parse(usd.unloadedBoxes(1, 100));
  assert.deepEqual(boxes.map((b) => [b.path, b.box, b.matrix[12]]), [['/City/A', [0, 0, 0, 1, 2, 3], 5]]);
  assert.equal(JSON.parse(usd.unloadedBoxes(1, 0)).length, 0);

  // Payloads inside of payloads come along.
  const loaded = loadAll();
  assert.deepEqual(loaded, ['/City/A', '/City/A/Inside', '/City/B', '/City/B/Inside']);
  const { items: added } = JSON.parse(usd.extendScene(loaded));
  assert.deepEqual(added.map((i) => i.path).sort(), ['/City/A/Inside/Seat', '/City/A/Walls', '/City/B/Inside/Seat', '/City/B/Walls']);
  assert.deepEqual(added.map((i) => i.id), [0, 1, 2, 3]);
  assert.equal(added.find((i) => i.path === '/City/A/Walls').matrix[12], 5);
  assert.ok(!row('/City', 'A').unloaded);
});

test('unloads a prim, and loads it again', () => {
  city();
  loadAll();
  assert.equal(usd.unloadPrim('/City/A'), 1);
  assert.ok(row('/City', 'A').unloaded);
  assert.deepEqual(items().map((i) => i.path).sort(), ['/City/B/Inside/Seat', '/City/B/Walls']);
  // It stays out until the user wants it back.
  assert.equal(usd.wantChanged(), 0);
  assert.equal(usd.loadPrim('/City/A'), 1);
  assert.deepEqual(loadAll(), ['/City/A', '/City/A/Inside']);
  assert.equal(items().length, 4);
  assert.equal(usd.loadPrim('/City/A'), 0);
});

test('leaves out the rest when told to', () => {
  city();
  assert.equal(usd.stopLoading(), 2);
  assert.equal(JSON.parse(usd.loadMore(1000)).left, 0);
  assert.deepEqual(items(), []);
  assert.equal(usd.loadPrim('/City/B'), 1);
  loadAll();
  assert.equal(items().length, 2);
});

test('copies of an instance share their geometry and materials', () => {
  usd.closeStage();
  usd.FS.mkdirTree('/city');
  usd.FS.writeFile('/city/instances.usda', `#usda 1.0
class "Tree"
{
    def Mesh "Leaf" (prepend apiSchemas = ["MaterialBindingAPI"])
    {
        int[] faceVertexCounts = [4, 4]
        int[] faceVertexIndices = [0, 1, 2, 3, 1, 4, 5, 2]
        point3f[] points = [(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0), (2, 0, 0), (2, 1, 0)]
        texCoord2f[] primvars:st = [(0, 0), (1, 0), (1, 1), (0, 1), (1, 0), (2, 0), (2, 1), (0.5, 1)] (
            interpolation = "faceVarying"
        )
        rel material:binding = </Tree/Green>
    }
    def Material "Green" {}
}
def "One" (instanceable = true
    inherits = </Tree>) {}
def "Two" (instanceable = true
    inherits = </Tree>) {}
`);
  assert.ok(JSON.parse(usd.openStage('/city/instances.usda')).ok);
  const [one, two] = items();
  assert.equal(one.geom, two.geom);
  assert.deepEqual(one.materials, two.materials);
  // The user gets to see one that can be selected.
  assert.equal(JSON.parse(usd.materialInfo(one.materials[0], 1)).path, '/One/Green');
  // Of eight corners, two are the same in both faces, but one of those has another UV.
  const g = usd.geometry(one.id);
  assert.equal(g.position.length / 3, 7);
  assert.ok(g.index instanceof Uint16Array);
  const at = (corner) => [...g.uvs[0].subarray(g.index[corner] * 2, g.index[corner] * 2 + 2)];
  assert.deepEqual([0, 1, 2].map(at), [[0, 0], [1, 0], [1, 1]]);
  assert.deepEqual([6, 7, 8, 9, 10, 11].map(at), [[1, 0], [2, 0], [2, 1], [1, 0], [2, 1], [0.5, 1]]);
});

test('the console knows when a piece of Python is complete', () => {
  const cases = {
    'x = 1': null,
    'for p in stage.Traverse():': 4,
    'for p in stage.Traverse():\n    print(p)': 4,
    'for p in stage.Traverse():\n    if p:': 8,
    'for p in stage.Traverse():\n    print(p)\n': null,
    'print(': 0,
    'print("(:")': null,
    'x = 1 # a comment:': null,
    'text = """one': 0,
    'text = """one"""': null,
    'a = b + \\': 0,
    "'it\\'s ('": null,
  };
  for (const [code, indent] of Object.entries(cases)) assert.equal(nextIndent(code), indent, code);
});
