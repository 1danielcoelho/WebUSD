// Runs an instrumented core without Python, and writes down which functions it used.
//
//   node startup.mjs <webusd.js> <instrumented .wasm> <output>
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const [, , js, wasm, out] = process.argv;
if (!WebAssembly.Suspending) Object.assign(WebAssembly, { Suspending: function (f) { return f; }, promising: (f) => f });
const { default: create } = await import(pathToFileURL(js).href);
let core;
const usd = await create({
  instantiateWasm(imports, done) {
    core = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(wasm)), imports);
    done(core);
    return {};
  },
});
usd.init();
usd.FS.writeFile('/a.usda', '#usda 1.0\ndef Sphere "A"\n{\n    double radius = 2\n}\n');
if (!JSON.parse(usd.openStage('/a.usda')).ok) throw new Error('The core does not work');
usd.buildScene(NaN);
usd.setValue('/a.usda', '/A', 'radius', '3', NaN, 0);
usd.undo();
usd.closeStage();

const size = core.exports.__write_profile(0, 0);
const at = core.exports.malloc(size) >>> 0;
core.exports.__write_profile(at, size);
writeFileSync(out, new Uint8Array(core.exports.memory.buffer, at, size));
