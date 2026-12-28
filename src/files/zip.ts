// Packs files into a .zip, for downloads of more than one.

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; ++k) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of data) c = TABLE[(c ^ byte) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const deflate = async (data: Uint8Array<ArrayBuffer>) => new Uint8Array(await new Response(
  new Blob([data]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());

/** Little-endian numbers, each given as [value, bytes]. */
function numbers(...list: [value: number, bytes: 2 | 4][]): Uint8Array<ArrayBuffer> {
  const out = new DataView(new ArrayBuffer(list.reduce((n, [, bytes]) => n + bytes, 0)));
  let at = 0;
  for (const [value, bytes] of list) {
    if (bytes === 2) out.setUint16(at, value, true);
    else out.setUint32(at, value, true);
    at += bytes;
  }
  return new Uint8Array(out.buffer);
}

export async function zip(files: { path: string; data: Uint8Array<ArrayBuffer> }[]): Promise<Blob> {
  const now = new Date();
  const time = now.getHours() << 11 | now.getMinutes() << 5 | now.getSeconds() >> 1;
  const date = (now.getFullYear() - 1980) << 9 | (now.getMonth() + 1) << 5 | now.getDate();
  const body: Uint8Array<ArrayBuffer>[] = [], index: Uint8Array<ArrayBuffer>[] = [];
  const size = (list: Uint8Array[]) => list.reduce((n, part) => n + part.length, 0);
  let at = 0;
  for (const { path, data } of files) {
    const name = new TextEncoder().encode(path);
    const packed = await deflate(data);
    // The part that a file's own header shares with its entry in the index.
    // Bit 11 says that names are UTF-8, and method 8 is deflate.
    const shared = numbers([20, 2], [1 << 11, 2], [8, 2], [time, 2], [date, 2], [crc32(data), 4],
      [packed.length, 4], [data.length, 4], [name.length, 2], [0, 2]);
    const local = [numbers([0x04034b50, 4]), shared, name, packed];
    index.push(numbers([0x02014b50, 4], [20, 2]), shared,
      numbers([0, 2], [0, 2], [0, 2], [0, 4], [at, 4]), name);
    body.push(...local);
    at += size(local);
  }
  const end = numbers([0x06054b50, 4], [0, 2], [0, 2], [files.length, 2], [files.length, 2],
    [size(index), 4], [at, 4], [0, 2]);
  return new Blob([...body, ...index, end], { type: 'application/zip' });
}
