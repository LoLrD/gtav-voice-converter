export const DATA = 0x55;
export const FORMAT = 0xFA;
export const STREAM_FORMAT = 0x48;
export const SEEK = 0xA3;
export const LIPSYNC = 0x41;
export const PEAK = 0x36;

export const PACKET = 2048;
export const FRAME = 512;
export const BLOCK_HEAD = 2048;
export const FORMAT_SIZE = 24;
export const PEAK_WINDOW = 4096;
export const SUBFRAME = 128;
export const DISCARDED = 384;

export const CODEC = { PCM: 0, PCM_BIG: 1, ADPCM: 4, XMA2: 5, MP3: 7 };
export const CODEC_NAMES = {
  0: 'PCM', 1: 'PCM', 2: '32-bit float PCM', 3: '32-bit float PCM', 4: 'ADPCM', 5: 'XMA2 (Xbox 360)', 6: 'xWMA', 7: 'MP3', 8: 'Vorbis',
  9: 'AAC', 10: 'WMA', 11: 'Opus', 12: 'DSP ADPCM', 13: 'Opus', 15: 'ATRAC9', 16: 'DSP ADPCM', 17: 'MS ADPCM',
};
const ENCRYPTED = 0x00080000;
const INDEXED = 0x00010000;

export const HEAD_BYTES = 16;

export function readHead(bytes) {
  const mark = String.fromCharCode(...bytes.subarray(0, 4));
  if (mark !== 'TADA' && mark !== 'ADAT') return null;
  const little = mark === 'ADAT';
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const flags = view.getUint32(4, little);
  return { little, flags, count: view.getUint32(8, little), size: view.getUint32(12, little), encrypted: !!(flags & ENCRYPTED), indexed: !!(flags & INDEXED) };
}

export function readTable(bytes) {
  const head = readHead(bytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = HEAD_BYTES + (head.indexed ? 2 * head.count : 0);
  const words = [];
  for (let k = 0; k < head.count; ++k, at += 4) words.push(view.getUint32(at, head.little));
  const entries = at;
  const sounds = new Map();
  for (const word of words) {
    const chunks = new Map();
    for (let k = word >>> 29; k > 0; --k, at += 8) {
      const low = view.getUint32(at + (head.little ? 0 : 4), head.little);
      const high = view.getUint32(at + (head.little ? 4 : 0), head.little);
      chunks.set(high >>> 24, { offset: low & 0xFFFFFFF, size: (high & 0xFFFFFF) * 16 + (low >>> 28) });
    }
    sounds.set(word & 0x1FFFFFFF, chunks);
  }
  return { ...head, sounds, entries, entriesEnd: at };
}

export function readFormat(bytes, little) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const whole = bytes.length >= FORMAT_SIZE;
  return {
    samples: view.getUint32(0, little), loop: view.getInt32(4, little), rate: view.getUint16(8, little), headroom: view.getInt16(10, little),
    loopBegin: view.getUint16(12, little), loopEnd: view.getUint16(14, little), end: view.getUint16(16, little), begin: bytes[18], codec: bytes[19],
    peak: whole ? view.getUint16(20, little) : 0, last: whole ? view.getUint16(22, little) : 0,
  };
}

export function writeFormat(format) {
  const bytes = new Uint8Array(FORMAT_SIZE);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, format.samples);
  view.setInt32(4, format.loop);
  view.setUint16(8, format.rate);
  view.setInt16(10, format.headroom);
  view.setUint16(12, format.loopBegin);
  view.setUint16(14, format.loopEnd);
  view.setUint16(16, format.end);
  bytes[18] = format.begin;
  bytes[19] = format.codec;
  view.setUint16(20, format.peak);
  view.setUint16(22, format.last);
  return bytes;
}

export function readStreamFormat(bytes, little) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const channels = [];
  for (let c = 0; c < view.getUint32(8, little); ++c) {
    const at = 12 + 16 * c;
    channels.push({ ident: view.getUint32(at, little), samples: view.getUint32(at + 4, little), rate: view.getUint16(at + 10, little), codec: bytes[at + 12] });
  }
  return { blocks: view.getUint32(0, little), blockSize: view.getUint32(4, little), channels };
}

export const streamOwner = (table) => [...table.sounds.values()].find((chunks) => chunks.has(STREAM_FORMAT));

export const u32s = (values) => {
  const view = new DataView(new ArrayBuffer(values.length * 4));
  values.forEach((value, k) => view.setUint32(k * 4, value));
  return new Uint8Array(view.buffer);
};

export const u16s = (values) => {
  const view = new DataView(new ArrayBuffer(values.length * 2));
  values.forEach((value, k) => view.setUint16(k * 2, value));
  return new Uint8Array(view.buffer);
};

export const identsOf = (table) => [...table.sounds.keys()].filter((ident) => ident);
