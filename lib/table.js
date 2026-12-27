import { FORMAT, HEAD_BYTES } from './awc.js';
import { bankDetail } from './game.js';

const VERSION = 1;
const SECTOR = 512;
const TYPES = { u8: Uint8Array, u16: Uint16Array, i16: Int16Array, u32: Uint32Array, i32: Int32Array };
const COLUMNS = {
  at: 'u32', scene: 'u8', gap: 'u16', count: 'u16',
  ident: 'u32', chunks: 'u8', kind: 'u8', size: 'u32', shift: 'i32',
  samples: 'u32', loop: 'i32', rate: 'u16', headroom: 'i16', loopBegin: 'u16', loopEnd: 'u16', end: 'u16', begin: 'u8', codec: 'u8', last: 'u16',
  channel: 'u32', channelRate: 'u16', blocks: 'u16', packets: 'u16', place: 'u32', start: 'i32', frames: 'u8',
};
const FORMAT_COLUMNS = ['samples', 'loop', 'rate', 'headroom', 'loopBegin', 'loopEnd', 'end', 'begin', 'codec', 'last'];

const shuffled = (bytes, width) => {
  const count = bytes.length / width;
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < count; ++i) for (let b = 0; b < width; ++b) out[b * count + i] = bytes[i * width + b];
  return out;
};

const restored = (bytes, width) => {
  const count = bytes.length / width;
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < count; ++i) for (let b = 0; b < width; ++b) out[i * width + b] = bytes[b * count + i];
  return out;
};

const through = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());

export async function makeTable(archives, files, progress = () => {}) {
  const columns = Object.fromEntries(Object.keys(COLUMNS).map((name) => [name, []]));
  const put = (values) => { for (const [name, value] of Object.entries(values)) columns[name].push(value); };
  const total = archives.reduce((sum, archive) => sum + archive.banks.length, 0);
  let done = 0;
  for (const [k, archive] of archives.entries()) {
    for (const bank of archive.banks) {
      const detail = await bankDetail(files[k], bank);
      put({ at: bank.at / SECTOR, scene: detail.kind === 'scene' ? 1 : 0 });
      if (detail.kind === 'scene') putScene(put, columns, detail);
      else putLines(put, detail);
      progress(++done, total);
    }
  }
  const lists = Object.entries(COLUMNS).map(([name, type]) => {
    const values = TYPES[type].from(columns[name]);
    if (columns[name].some((value, i) => value !== values[i])) throw new Error(`${name} does not fit ${type}`);
    return shuffled(new Uint8Array(values.buffer), values.BYTES_PER_ELEMENT);
  });
  const head = new TextEncoder().encode(JSON.stringify({
    version: VERSION, archives: archives.map(({ name, size, hash, banks }) => ({ name, size, hash: hash.toString(16), banks: banks.length })), columns: lists.map((list) => list.length),
  }));
  const size = new Uint8Array(Uint32Array.of(head.length).buffer);
  return through(new Uint8Array(await new Blob([size, head, ...lists]).arrayBuffer()), new CompressionStream('gzip'));
}

function putLines(put, detail) {
  put({ gap: detail.entries - HEAD_BYTES - 4 * detail.sounds.size, count: detail.sounds.size });
  let end = 0;
  for (const [ident, { chunks, format }] of detail.sounds) {
    put({ ident, chunks: chunks.size });
    for (const [kind, chunk] of chunks) {
      put({ kind, size: chunk.size, shift: chunk.offset - end });
      end = chunk.offset + chunk.size;
    }
    if (chunks.has(FORMAT)) put(Object.fromEntries(FORMAT_COLUMNS.map((name) => [name, format[name]])));
  }
}

function putScene(put, columns, detail) {
  put({ gap: 0, count: detail.channels.length });
  for (const { ident, rate, blocks } of detail.channels) {
    put({ channel: ident, channelRate: rate, blocks: blocks.length });
    for (const block of blocks) {
      put({ packets: block.counts.length, place: block.offset - detail.at, start: block.start });
      for (const count of block.counts) columns.frames.push(count);
    }
  }
}

export async function openTable(packed) {
  const bytes = await through(packed, new DecompressionStream('gzip'));
  const size = new Uint32Array(bytes.slice(0, 4).buffer)[0];
  const head = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + size)));
  if (head.version !== VERSION) throw new Error('a table of another version');
  const columns = {};
  let at = 4 + size;
  Object.entries(COLUMNS).forEach(([name, type], k) => {
    const list = bytes.subarray(at, at + head.columns[k]);
    columns[name] = new TYPES[type](restored(list, TYPES[type].BYTES_PER_ELEMENT).buffer);
    at += head.columns[k];
  });
  return readTableBanks(head.archives, columns);
}

function readTableBanks(archives, columns) {
  const next = { sound: 0, chunk: 0, format: 0, channel: 0, block: 0, frame: 0 };
  let bank = 0;
  return archives.map(({ name, size, hash, banks }) => ({
    name, size, hash: BigInt(`0x${hash}`),
    banks: Array.from({ length: banks }, () => {
      const k = bank++;
      const begin = { ...next };
      const count = columns.count[k];
      const scene = !!columns.scene[k];
      if (scene) skipScene(columns, next, count);
      else skipLines(columns, next, count);
      const idents = scene ? columns.channel.subarray(begin.channel, next.channel) : columns.ident.subarray(begin.sound, next.sound);
      const at = columns.at[k] * SECTOR;
      return {
        archive: name, at, idents: Array.from(idents).filter((ident) => ident),
        detail: () => (scene ? takeScene(columns, begin, name, at, count) : takeLines(columns, begin, name, at, count, columns.gap[k])),
      };
    }),
  }));
}

function skipLines(columns, next, count) {
  for (let i = 0; i < count; ++i) {
    for (let left = columns.chunks[next.sound++]; left > 0; --left) if (columns.kind[next.chunk++] === FORMAT) ++next.format;
  }
}

function skipScene(columns, next, count) {
  for (let i = 0; i < count; ++i) {
    for (let left = columns.blocks[next.channel++]; left > 0; --left) next.frame += columns.packets[next.block++];
  }
}

function takeLines(columns, begin, archive, at, count, gap) {
  const next = { ...begin };
  const sounds = new Map();
  let end = 0;
  for (let i = 0; i < count; ++i) {
    const ident = columns.ident[next.sound];
    const chunks = new Map();
    for (let left = columns.chunks[next.sound++]; left > 0; --left, ++next.chunk) {
      const offset = end + columns.shift[next.chunk];
      const size = columns.size[next.chunk];
      chunks.set(columns.kind[next.chunk], { offset, size });
      end = offset + size;
    }
    let format = null;
    if (chunks.has(FORMAT)) {
      format = Object.fromEntries(FORMAT_COLUMNS.map((name) => [name, columns[name][next.format]]));
      ++next.format;
    }
    sounds.set(ident, { chunks, format });
  }
  return { kind: 'lines', archive, at, entries: HEAD_BYTES + gap + 4 * count, sounds };
}

function takeScene(columns, begin, archive, at, count) {
  const next = { ...begin };
  const channels = Array.from({ length: count }, () => {
    const c = next.channel++;
    const blocks = Array.from({ length: columns.blocks[c] }, () => {
      const b = next.block++;
      const counts = columns.frames.slice(next.frame, next.frame + columns.packets[b]);
      next.frame += counts.length;
      return { offset: at + columns.place[b], start: columns.start[b], counts };
    });
    return { ident: columns.channel[c], rate: columns.channelRate[c], blocks };
  });
  return { kind: 'scene', archive, at, channels };
}
