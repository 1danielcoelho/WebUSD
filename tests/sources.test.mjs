// Checks of finding files by the paths that USD uses.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reader } from '../src/files/sources.ts';

test('a texture in tiles is there as soon as one of them is', async () => {
  const names = ['tex/a.1003.png', 'tex/A.1002.png', 'tex/a.2.png', 'tex/b.10021.png', 'tex/other_a.1001.png'];
  const read = reader({ kind: 'files', mount: '/Shot', files: names.map((n) => [n, new File([n], n)]) });
  assert.equal((await read('/Shot/tex/a.<UDIM>.png')).name, 'tex/A.1002.png');
  assert.equal(await read('/Shot/tex/b.<UDIM>.png'), null);
  assert.equal((await read('/Shot/tex/a.1003.png')).name, 'tex/a.1003.png');
});
