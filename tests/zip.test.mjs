// Reads back what the page packs for downloads.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crc32, inflateRawSync } from 'node:zlib';
import { zip } from '../src/files/zip.ts';

test('packs files that can be unpacked again', async () => {
  const files = [
    { path: 'scene.usda', data: new TextEncoder().encode('#usda 1.0\n'.repeat(500)) },
    { path: 'assets/ä b.usd', data: Uint8Array.from({ length: 3000 }, (_, i) => (i * i) % 251) },
    { path: 'empty.usda', data: new Uint8Array() },
  ];
  const data = Buffer.from(await (await zip(files)).arrayBuffer());
  const end = data.length - 22;
  assert.equal(data.readUInt32LE(end), 0x06054b50);
  assert.equal(data.readUInt16LE(end + 10), files.length);
  let at = data.readUInt32LE(end + 16);
  for (const { path, data: source } of files) {
    assert.equal(data.readUInt32LE(at), 0x02014b50);
    const [crc, packed, size] = [16, 20, 24].map((n) => data.readUInt32LE(at + n));
    const length = data.readUInt16LE(at + 28), local = data.readUInt32LE(at + 42);
    assert.equal(data.toString('utf8', at + 46, at + 46 + length), path);
    assert.equal(data.readUInt32LE(local), 0x04034b50);
    assert.equal(data.toString('utf8', local + 30, local + 30 + length), path);
    const content = inflateRawSync(data.subarray(local + 30 + length, local + 30 + length + packed));
    assert.deepEqual([...content], [...source]);
    assert.deepEqual([content.length, crc32(content)], [size, crc]);
    at += 46 + length;
  }
  assert.equal(at, end);
});
