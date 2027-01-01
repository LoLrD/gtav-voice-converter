const SIGNATURE = [0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C];
const START = 32;
const ID = {
  end: 0, header: 1, mainStreams: 4, files: 5, pack: 6, unpack: 7, substreams: 8, size: 9, crc: 10, folder: 11, coderSizes: 12, counts: 13,
  emptyStream: 14, emptyFile: 15, names: 17, encoded: 23,
};
const COPY = '00';
const LZMA = '030101';
const LZMA2 = '21';
const CIPHER = '06f10701';
const ZIP_END = 0x06054B50;
const ZIP_END64 = 0x06064B50;
const ZIP_ENTRY = 0x02014B50;
const FULL_32 = 0xFFFFFFFF;
export const STORED = 0;
export const DEFLATED = 8;
const HEAD_MARGIN = 256 << 10;
const LARGEST_BLOCK = 128 << 20;
const FLOW_STEP = 4 << 20;

export class Unsupported extends Error {}

export const slice = (file, start, size) => ({ key: file.key, start, size, read: (at, length) => file.read(start + at, length) });

export async function is7z(file) {
  if (file.size < START) return false;
  const head = await file.read(0, SIGNATURE.length);
  return SIGNATURE.every((byte, k) => head[k] === byte);
}

class Reader {
  constructor(bytes) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.at = 0;
  }

  byte() {
    if (this.at >= this.bytes.length) throw new Unsupported('a damaged .7z file');
    return this.bytes[this.at++];
  }

  number() {
    const first = this.byte();
    let mask = 0x80;
    let value = 0;
    for (let i = 0; i < 8; ++i, mask >>= 1) {
      if (!(first & mask)) return value + (first & (mask - 1)) * 2 ** (8 * i);
      value += this.byte() * 2 ** (8 * i);
    }
    return value;
  }

  bits(count) {
    const out = [];
    for (let i = 0, mask = 0, value = 0; i < count; ++i, mask >>= 1) {
      if (!mask) [mask, value] = [0x80, this.byte()];
      out.push(!!(value & mask));
    }
    return out;
  }

  defined(count) {
    return this.byte() ? Array(count).fill(true) : this.bits(count);
  }

  expect(id) {
    if (this.number() !== id) throw new Unsupported('a .7z file of an unknown kind');
  }
}

function readFolder(reader) {
  const coders = [];
  for (let left = reader.number(); left > 0; --left) {
    const flags = reader.byte();
    const method = Array.from({ length: flags & 15 }, () => reader.byte().toString(16).padStart(2, '0')).join('');
    if (flags & 16) throw new Unsupported('a .7z file of an unknown kind');
    const properties = flags & 32 ? Uint8Array.from({ length: reader.number() }, () => reader.byte()) : new Uint8Array();
    coders.push({ method, properties });
  }
  if (coders.some((coder) => coder.method === CIPHER)) throw new Unsupported('the .7z file has a password');
  if (coders.length !== 1) throw new Unsupported('a .7z file with several filters');
  return { ...coders[0], sizes: [] };
}

function readStreams(reader) {
  const streams = { at: 0, packed: [], folders: [] };
  for (let id = reader.number(); id !== ID.end; id = reader.number()) {
    if (id === ID.pack) {
      streams.at = reader.number();
      const count = reader.number();
      for (let part = reader.number(); part !== ID.end; part = reader.number()) {
        if (part === ID.size) streams.packed = Array.from({ length: count }, () => reader.number());
        else if (part === ID.crc) skipDigests(reader, count);
        else throw new Unsupported('a .7z file of an unknown kind');
      }
    } else if (id === ID.unpack) {
      reader.expect(ID.folder);
      const count = reader.number();
      if (reader.byte()) throw new Unsupported('a .7z file of an unknown kind');
      streams.folders = Array.from({ length: count }, () => readFolder(reader));
      reader.expect(ID.coderSizes);
      for (const folder of streams.folders) folder.size = reader.number();
      for (let part = reader.number(); part !== ID.end; part = reader.number()) {
        if (part !== ID.crc) throw new Unsupported('a .7z file of an unknown kind');
        skipDigests(reader, count).forEach((known, k) => { streams.folders[k].known = known; });
      }
      for (const folder of streams.folders) folder.sizes = [folder.size];
    } else if (id === ID.substreams) {
      readSubstreams(reader, streams.folders);
    } else {
      throw new Unsupported('a .7z file of an unknown kind');
    }
  }
  return streams;
}

function skipDigests(reader, count) {
  const defined = reader.defined(count);
  reader.at += 4 * defined.filter(Boolean).length;
  return defined;
}

function readSubstreams(reader, folders) {
  let id = reader.number();
  if (id === ID.counts) {
    for (const folder of folders) folder.sizes = Array(reader.number()).fill(0);
    id = reader.number();
  }
  if (id !== ID.size && folders.some((folder) => folder.sizes.length > 1)) fail();
  for (const folder of folders) {
    let left = folder.size;
    folder.sizes = folder.sizes.map((_, k, all) => {
      const size = k + 1 < all.length ? reader.number() : left;
      left -= size;
      return size;
    });
  }
  if (id === ID.size) id = reader.number();
  while (id !== ID.end) {
    if (id !== ID.crc) throw new Unsupported('a .7z file of an unknown kind');
    const unknown = folders.reduce((sum, folder) => sum + (folder.sizes.length === 1 && folder.known ? 0 : folder.sizes.length), 0);
    skipDigests(reader, unknown);
    id = reader.number();
  }
}

function fail() {
  throw new Unsupported('a .7z file of an unknown kind');
}

function readFiles(reader) {
  const count = reader.number();
  let names = [];
  let empty = Array(count).fill(false);
  for (let id = reader.number(); id !== ID.end; id = reader.number()) {
    const end = reader.number() + reader.at;
    if (id === ID.names) {
      if (reader.byte()) fail();
      const text = new TextDecoder('utf-16le').decode(reader.bytes.subarray(reader.at, end));
      names = text.split('\0').slice(0, count);
    } else if (id === ID.emptyStream) {
      empty = reader.bits(count);
    }
    reader.at = end;
  }
  return names.map((name, k) => ({ name, empty: empty[k] }));
}

function unpack(core, folder, bytes) {
  if (folder.method === COPY) return bytes;
  if (folder.method === LZMA2) return core.lzma2(bytes, folder.size);
  if (folder.method === LZMA) return core.lzma(bytes, folder.properties, folder.size);
  throw new Unsupported('a .7z file with a rare compression: unpack it with 7-Zip first');
}

export async function list7z(file, core) {
  const start = new DataView((await file.read(0, START)).buffer);
  const nextAt = START + Number(start.getBigUint64(12, true));
  let reader = new Reader(await file.read(nextAt, Number(start.getBigUint64(20, true))));
  let id = reader.number();
  while (id === ID.encoded) {
    const { at, packed, folders } = readStreams(reader);
    reader = new Reader(unpack(core, folders[0], await file.read(START + at, packed[0])));
    id = reader.number();
  }
  if (id !== ID.header) fail();
  let streams = null;
  let files = [];
  for (id = reader.number(); id !== ID.end; id = reader.number()) {
    if (id === ID.mainStreams) streams = readStreams(reader);
    else if (id === ID.files) files = readFiles(reader);
    else fail();
  }
  const places = [];
  let at = START + streams.at;
  streams.folders.forEach((folder, k) => {
    let inside = 0;
    for (const size of folder.sizes) {
      places.push({ folder: { method: folder.method, properties: folder.properties, size: folder.size }, at, packed: streams.packed[k], inside, size, shared: folder.sizes.length > 1 });
      inside += size;
    }
    at += streams.packed[k];
  });
  const full = files.filter((entry) => !entry.empty);
  return full.map((entry, k) => ({ name: entry.name, size: places[k].size, place: { kind: '7z', ...places[k] } }));
}

function zipName(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('ibm866').decode(bytes);
  }
}

export async function listZip(file) {
  const tail = await file.read(Math.max(file.size - 65557, 0), Math.min(file.size, 65557));
  const view = new DataView(tail.buffer);
  let end = tail.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== ZIP_END) --end;
  if (end < 0) return null;
  let [count, at] = [view.getUint16(end + 10, true), view.getUint32(end + 16, true)];
  let size = view.getUint32(end + 12, true);
  if (at === FULL_32 || count === 0xFFFF) {
    const wide = new DataView((await file.read(Number(view.getBigUint64(end - 20 + 8, true)), 56)).buffer);
    if (wide.getUint32(0, true) !== ZIP_END64) throw new Unsupported('a damaged .zip file');
    count = Number(wide.getBigUint64(32, true));
    size = Number(wide.getBigUint64(40, true));
    at = Number(wide.getBigUint64(48, true));
  }
  const table = await file.read(at, size);
  const list = new DataView(table.buffer);
  const entries = [];
  for (let p = 0; count > 0; --count) {
    if (list.getUint32(p, true) !== ZIP_ENTRY) throw new Unsupported('a damaged .zip file');
    const [flags, method] = [list.getUint16(p + 8, true), list.getUint16(p + 10, true)];
    let [packed, full, start] = [list.getUint32(p + 20, true), list.getUint32(p + 24, true), list.getUint32(p + 42, true)];
    const [nameSize, extra, comment] = [28, 30, 32].map((k) => list.getUint16(p + k, true));
    const name = zipName(table.subarray(p + 46, p + 46 + nameSize));
    for (let e = p + 46 + nameSize; e < p + 46 + nameSize + extra;) {
      const [id, length] = [list.getUint16(e, true), list.getUint16(e + 2, true)];
      if (id === 1) {
        let q = e + 4;
        const next = () => Number(list.getBigUint64((q += 8) - 8, true));
        if (full === FULL_32) full = next();
        if (packed === FULL_32) packed = next();
        if (start === FULL_32) start = next();
      }
      e += 4 + length;
    }
    if (!name.endsWith('/')) entries.push({ name, size: full, place: { kind: 'zip', at: start, packed, size: full, method, locked: !!(flags & 1) } });
    p += 46 + nameSize + extra + comment;
  }
  return entries;
}

export async function zipData(file, place) {
  const head = new DataView((await file.read(place.at, 30)).buffer);
  return slice(file, place.at + 30 + head.getUint16(26, true) + head.getUint16(28, true), place.packed);
}

const block = { file: null, at: 0, bytes: null };

async function unpackBlock(file, place, core) {
  if (!place.shared) return unpack(core, place.folder, await file.read(place.at, place.packed));
  if (block.file !== file.key || block.at !== place.at) {
    if (place.folder.size > LARGEST_BLOCK) throw new Unsupported('the .7z is packed as one large block: unpack it with 7-Zip and choose the folder');
    Object.assign(block, { file: file.key, at: place.at, bytes: unpack(core, place.folder, await file.read(place.at, place.packed)) });
  }
  return block.bytes;
}

class Flow {
  constructor(data, size) {
    this.data = data;
    this.size = size;
    this.from = 0;
    this.held = null;
    this.reader = null;
  }

  async start() {
    await this.reader?.cancel();
    const { data } = this;
    let at = 0;
    const packed = new ReadableStream({
      async pull(out) {
        const length = Math.min(FLOW_STEP, data.size - at);
        if (!length) {
          out.close();
          return;
        }
        out.enqueue(await data.read(at, length));
        at += length;
      },
    });
    this.reader = packed.pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    this.from = 0;
    this.held = new Uint8Array();
  }

  async read(at, length) {
    if (!this.held || at < this.from) await this.start();
    const out = new Uint8Array(length);
    for (let have = 0; have < length;) {
      const inside = at + have - this.from;
      if (inside >= this.held.length) {
        const { done, value } = await this.reader.read();
        if (done) throw new Unsupported('a damaged .zip file');
        this.from += this.held.length;
        this.held = value;
        continue;
      }
      const part = this.held.subarray(inside, inside + length - have);
      out.set(part, have);
      have += part.length;
    }
    return out;
  }
}

const open = { file: null, at: 0, flow: null };

export async function within(file, place) {
  if (!place) return file;
  if (place.locked) throw new Unsupported('the .zip file has a password');
  if (place.method !== STORED && place.method !== DEFLATED) throw new Unsupported('a .zip file with a rare compression: unpack it first');
  if (place.method === STORED) return zipData(file, place);
  if (open.file !== file.key || open.at !== place.at) {
    await open.flow?.reader?.cancel();
    Object.assign(open, { file: file.key, at: place.at, flow: new Flow(await zipData(file, place), place.size) });
  }
  return open.flow;
}

export async function extractHead(file, place, core, length) {
  if (place.kind === 'rpf' && place.method === STORED) return file.read(place.at, length);
  if (place.kind !== '7z' || place.folder.method !== LZMA2 || place.shared) return (await extract(file, place, core)).subarray(0, length);
  const packed = Math.min(place.packed, length + HEAD_MARGIN);
  return core.lzma2(await file.read(place.at, packed), place.folder.size, length);
}

export async function extract(file, place, core) {
  if (place.kind === '7z') {
    const whole = await unpackBlock(file, place, core);
    return whole.subarray(place.inside, place.inside + place.size);
  }
  if (place.locked) throw new Unsupported('the .zip file has a password');
  const data = place.kind === 'rpf' ? slice(file, place.at, place.packed) : await zipData(file, place);
  const bytes = await data.read(0, data.size);
  if (place.method === STORED) return bytes;
  if (place.method !== DEFLATED) throw new Unsupported('a .zip file with a rare compression: unpack it first');
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
}
