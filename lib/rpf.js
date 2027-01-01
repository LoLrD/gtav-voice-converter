import { DEFLATED, STORED, Unsupported } from './archive.js';

const HEAD = 16;
const ENTRY = 16;
const SECTOR = 512;
const MARK = '7FPR';
const CONSOLE_MARK = 'RPF7';
const OPEN = new Set([0, 0x4E45504F]);
const FOLDER = 0x7FFFFF00;
const SECTORS = 0x7FFFFF;
const NAME_BYTES = 0x0FFFFFFF;

export const isRpf = (name) => name.toLowerCase().endsWith('.rpf');

const markOf = (bytes) => String.fromCharCode(...bytes.subarray(0, 4));

export async function looksLikeRpf(file) {
  return file.size >= HEAD && [MARK, CONSOLE_MARK].includes(markOf(await file.read(0, 4)));
}

function damaged() {
  throw new Unsupported('a damaged .rpf file');
}

async function readList(file) {
  if (file.size < HEAD) damaged();
  const head = await file.read(0, HEAD);
  if (markOf(head) === CONSOLE_MARK) throw new Unsupported('an .rpf file of the console game, not of a voice pack for PC');
  if (markOf(head) !== MARK) throw new Unsupported('not an .rpf file of GTA V for PC');
  const view = new DataView(head.buffer);
  const [count, names, cipher] = [4, 8, 12].map((at) => view.getUint32(at, true));
  if (!OPEN.has(cipher)) throw new Unsupported('an .rpf file encrypted by the game: unpack it with OpenIV first');
  const size = count * ENTRY + (names & NAME_BYTES);
  if (!count || HEAD + size > file.size) damaged();
  return { count, shift: names >>> 28 & 7, bytes: await file.read(HEAD, size) };
}

export async function listRpf(file) {
  const { count, shift, bytes } = await readList(file);
  const view = new DataView(bytes.buffer);
  const nameOf = (at) => {
    const begin = count * ENTRY + (view.getUint16(at, true) << shift);
    const end = bytes.indexOf(0, begin);
    if (end < 0) damaged();
    return new TextDecoder().decode(bytes.subarray(begin, end));
  };
  const entries = [];
  const walk = (folder, path) => {
    const [first, many] = [8, 12].map((at) => view.getUint32(folder * ENTRY + at, true));
    if (first <= folder || first + many > count) damaged();
    for (let k = first; k < first + many; ++k) {
      const at = k * ENTRY;
      const name = path + nameOf(at);
      if (view.getUint32(at + 4, true) === FOLDER) {
        walk(k, `${name}/`);
        continue;
      }
      if (view.getUint32(at + 4, true) >>> 31) continue;
      const packed = view.getUint16(at + 2, true) | bytes[at + 4] << 16;
      const size = view.getUint32(at + 8, true);
      const place = {
        kind: 'rpf', at: (view.getUint32(at + 4, true) >>> 8 & SECTORS) * SECTOR, packed: packed || size,
        method: packed ? DEFLATED : STORED, locked: !!view.getUint32(at + 12, true),
      };
      if (place.at + place.packed > file.size) damaged();
      entries.push({ name, size, place });
    }
  };
  if (view.getUint32(4, true) !== FOLDER) damaged();
  walk(0, '');
  return entries.sort((a, b) => a.place.at - b.place.at);
}
