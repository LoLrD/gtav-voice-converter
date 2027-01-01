import { deepStrictEqual, strictEqual } from 'node:assert';
import { deflateRawSync } from 'node:zlib';

import { Unsupported } from '../lib/archive.js';
import { runPool } from '../lib/pool.js';
import { archived, flowOf, listArchive } from '../lib/source.js';

const SECTOR = 512;
const OPEN = 0x4E45504F;
const NG = 0x0FEFFFFF;
const FOLDER = 0x7FFFFF00;

const noise = (size, seed) => Uint8Array.from({ length: size }, (_, i) => (Math.imul(i + seed, 2654435761) >>> 24) & (i >> 6 & 1 ? 0xFF : 0x0F));
const fileOf = (key, bytes) => ({ key, size: bytes.length, read: async (at, length) => bytes.slice(at, at + length) });
const bytesOf = (...parts) => new Uint8Array(Buffer.concat(parts));

function rpf(entries, cipher = OPEN, mark = '7FPR') {
  const list = [{ name: '', first: 1, many: entries.length }, ...entries];
  const inside = entries.flatMap(({ files }) => files ?? []);
  let next = list.length;
  for (const entry of entries.filter(({ files }) => files)) {
    Object.assign(entry, { first: next, many: entry.files.length });
    next += entry.files.length;
  }
  list.push(...inside);
  const names = [...new Set(list.map(({ name }) => name))];
  const places = new Map();
  let size = 0;
  for (const name of names) {
    places.set(name, size);
    size += Buffer.byteLength(name) + 1;
  }
  const text = Buffer.alloc(Math.ceil(size / 16) * 16);
  for (const [name, at] of places) text.write(name, at);
  const head = Buffer.alloc(16 + 16 * list.length);
  head.write(mark, 0);
  head.writeUInt32LE(list.length, 4);
  head.writeUInt32LE(text.length, 8);
  head.writeUInt32LE(cipher, 12);
  const body = [];
  let sector = Math.ceil((head.length + text.length) / SECTOR);
  const begin = sector * SECTOR;
  list.forEach(({ name, first, many, data, packed, locked }, k) => {
    const at = 16 + 16 * k;
    head.writeUInt16LE(places.get(name), at);
    if (many !== undefined) {
      head.writeUInt32LE(FOLDER, at + 4);
      head.writeUInt32LE(first, at + 8);
      head.writeUInt32LE(many, at + 12);
      return;
    }
    const stored = packed ? deflateRawSync(data) : Buffer.from(data);
    head.writeUIntLE(packed ? stored.length : 0, at + 2, 3);
    head.writeUIntLE(sector, at + 5, 3);
    head.writeUInt32LE(data.length, at + 8);
    head.writeUInt32LE(locked ? 1 : 0, at + 12);
    const room = Math.ceil(stored.length / SECTOR);
    body.push(Buffer.concat([stored], room * SECTOR));
    sector += room;
  });
  return bytesOf(Buffer.concat([head, text], begin), ...body);
}

function zip(files) {
  const parts = [];
  const list = [];
  let at = 0;
  for (const { name, data, packed } of files) {
    const stored = packed ? deflateRawSync(data) : Buffer.from(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034B50, 0);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014B50, 0);
    entry.writeUInt16LE(packed ? 8 : 0, 10);
    entry.writeUInt32LE(stored.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(at, 42);
    parts.push(local, name, stored);
    list.push(entry, name);
    at += 30 + name.length + stored.length;
  }
  const table = Buffer.concat(list);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054B50, 0);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(table.length, 12);
  end.writeUInt32LE(at, 16);
  return bytesOf(...parts, table, end);
}

const sounds = { one: noise(300000, 1), two: noise(200001, 2), deep: noise(5000, 3), inner: noise(150000, 4) };
const inner = rpf([{ name: 'inner.awc', data: sounds.inner }]);
const outer = rpf([
  { name: 'deep', files: [{ name: 'deep.awc', data: sounds.deep }] },
  { name: 'inner.rpf', data: inner },
  { name: 'locked.awc', data: sounds.deep, locked: true },
  { name: 'note.txt', data: noise(100, 5) },
  { name: 'one.awc', data: sounds.one },
  { name: 'two.awc', data: sounds.two, packed: true },
]);
const wanted = { 'one.awc': sounds.one, 'two.awc': sounds.two, 'deep/deep.awc': sounds.deep, 'inner.rpf/inner.awc': sounds.inner };

async function check(file, name, prefix) {
  const { voices, refused } = await listArchive(file, name, null);
  deepStrictEqual(voices.map((voice) => voice.name).sort(), Object.keys(wanted).map((path) => `${prefix}/${path}`).sort());
  deepStrictEqual(refused.map(([path]) => path), [`${prefix}/locked.awc`]);
  for (const voice of [...voices, ...voices.toReversed()]) {
    const sound = wanted[voice.name.slice(prefix.length + 1)];
    const opened = archived(file, voice, null);
    strictEqual(opened.size, sound.length);
    deepStrictEqual(await opened.read(100, 900), sound.slice(100, 1000));
    deepStrictEqual(await opened.read(0, sound.length), sound);
  }
  return voices;
}

async function refusal(bytes) {
  const { voices, refused: [[, why]] } = await listArchive(fileOf(`bad ${bytes.length}`, bytes), 'bad.rpf', null);
  strictEqual(voices.length, 0);
  return why;
}

await check(fileOf('plain', outer), 'pack.rpf', 'pack.rpf');
const russian = Buffer.from([0x8E, 0xA7, 0xA2, 0x2F, 0x61, 0x2E, 0x72, 0x70, 0x66]);
const stored = await check(fileOf('stored', zip([{ name: russian, data: outer }])), 'pack.zip', 'Озв/a.rpf');
strictEqual(flowOf(stored[0]), null);
const flowing = await check(fileOf('packed', zip([{ name: Buffer.from('x.dll'), data: noise(9000, 6), packed: true }, { name: russian, data: outer, packed: true }])), 'pack.zip', 'Озв/a.rpf');
strictEqual(typeof flowOf(flowing[0]), 'number');

strictEqual(await refusal(rpf([{ name: 'a.awc', data: sounds.deep }], NG)), 'an .rpf file encrypted by the game: unpack it with OpenIV first');
strictEqual(await refusal(rpf([{ name: 'a.awc', data: sounds.deep }], OPEN, 'RPF7')), 'an .rpf file of the console game, not of a voice pack for PC');
strictEqual(await refusal(outer.slice(0, 4096)), 'a damaged .rpf file');
const mixed = await listArchive(fileOf('mixed', zip([
  { name: Buffer.from('a.rpf'), data: rpf([{ name: 'a.awc', data: sounds.deep }], NG) }, { name: Buffer.from('b.rpf'), data: inner }, { name: Buffer.from('c.awc'), data: sounds.deep },
])), 'mixed.zip', null);
deepStrictEqual(mixed.voices.map(({ name }) => name), ['c.awc', 'b.rpf/inner.awc']);
deepStrictEqual(mixed.refused.length, 1);
await listArchive(fileOf('text', noise(5000, 7)), 'text.zip', null).then(() => { throw new Error('a text file was taken'); }, (error) => strictEqual(error instanceof Unsupported, true));

const order = [];
await runPool([1, 2, 3, 11, 12, 21], ['a', 'b'], async (worker, job) => {
  order.push([worker, job]);
  await new Promise((resolve) => { setTimeout(resolve, 2); });
}, (job) => Math.floor(job / 10));
deepStrictEqual(order.map(([, job]) => job).sort((a, b) => a - b), [1, 2, 3, 11, 12, 21]);
deepStrictEqual(order.filter(([worker]) => worker === 'a').slice(0, 3).map(([, job]) => job), [1, 2, 3]);
const plain = [];
await runPool([1, 2, 3, 4], ['a', 'b'], async (_, job) => { plain.push(job); }, () => null);
deepStrictEqual(plain, [1, 2, 3, 4]);
console.log('.rpf files, alone and in a .zip, are read right');
