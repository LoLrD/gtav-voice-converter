import {
  BLOCK_HEAD, DATA, FORMAT, HEAD_BYTES, identsOf, PACKET, readFormat, readHead, readStreamFormat, readTable, SEEK, STREAM_FORMAT, streamOwner,
  SUBFRAME,
} from './awc.js';
import { fnv1a, HASHED } from './xmop.js';

const SECTOR = 512;
const SCAN_STEP = 8 << 20;
const CHANNEL_HEAD = 16;
const MARK = 0x54414441;
const LEAST_ALIKE = 0.3;
const SAME_SECONDS = 0.02;

export async function scanArchive(name, file) {
  const hash = fnv1a(await file.read(0, Math.min(HASHED, file.size)));
  const banks = [];
  for (let at = 0; at < file.size; at += SCAN_STEP) {
    const bytes = await file.read(at, Math.min(SCAN_STEP, file.size - at));
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let inside = 0; inside + HEAD_BYTES <= bytes.length; inside += SECTOR) if (view.getUint32(inside) === MARK) banks.push(at + inside);
  }
  const found = [];
  for (const at of banks) {
    const head = readHead(await file.read(at, HEAD_BYTES));
    const table = readTable(await file.read(at, head.size));
    found.push({ archive: name, at, idents: identsOf(table), table });
  }
  return { name, size: file.size, hash, banks: found };
}

export async function bankDetail(file, { archive, at, table }) {
  const owner = streamOwner(table);
  return owner ? sceneDetail(file, archive, at, owner) : linesDetail(file, archive, at, table);
}

async function linesDetail(file, archive, at, table) {
  const chunks = [...table.sounds.values()].flatMap((sound) => [...sound.values()]);
  const end = Math.max(...chunks.map((chunk) => chunk.offset + chunk.size));
  const bytes = await file.read(at, end);
  const sounds = new Map();
  for (const [ident, chunksOf] of table.sounds) {
    const place = chunksOf.get(FORMAT);
    sounds.set(ident, { chunks: chunksOf, format: place ? readFormat(bytes.subarray(place.offset, place.offset + place.size), false) : null });
  }
  return { kind: 'lines', archive, at, entries: table.entries, sounds };
}

async function sceneDetail(file, archive, at, owner) {
  const read = (chunk) => file.read(at + chunk.offset, chunk.size);
  const { blocks, blockSize, channels } = readStreamFormat(await read(owner.get(STREAM_FORMAT)), false);
  const seek = await read(owner.get(SEEK));
  const starts = new DataView(seek.buffer, seek.byteOffset, seek.byteLength);
  const data = at + owner.get(DATA).offset;
  const made = channels.map((channel) => ({ ...channel, blocks: [] }));
  for (let block = 0; block < blocks; ++block) {
    const base = data + block * blockSize;
    const head = await file.read(base, CHANNEL_HEAD * channels.length);
    const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
    for (let c = 0; c < channels.length; ++c) {
      const [first, packets, skipped, samples] = [0, 4, 8, 12].map((k) => view.getUint32(CHANNEL_HEAD * c + k));
      const offset = base + BLOCK_HEAD + first * PACKET;
      const bytes = await file.read(offset, packets * PACKET);
      const counts = Uint8Array.from({ length: packets }, (_, p) => bytes[p * PACKET] >> 2);
      made[c].blocks.push({ offset, start: starts.getUint32(block * 4) - skipped, samples, counts });
    }
  }
  return { kind: 'scene', archive, at, channels: made };
}

export class Finder {
  constructor(banks) {
    this.banks = banks;
    this.places = new Map();
    banks.forEach((bank, k) => {
      for (const ident of bank.idents) {
        if (!this.places.has(ident)) this.places.set(ident, []);
        this.places.get(ident).push(k);
      }
    });
  }

  find(idents) {
    const shared = new Map();
    for (const ident of idents) for (const k of this.places.get(ident) ?? []) shared.set(k, (shared.get(k) ?? 0) + 1);
    let best = null;
    for (const [k, count] of shared) {
      const alike = count / (idents.length + this.banks[k].idents.length - count);
      if (!best || alike > best.alike) best = { banks: [this.banks[k]], alike };
      else if (alike === best.alike) best.banks.push(this.banks[k]);
    }
    return best;
  }
}

function resemblance(theirs, ours) {
  if (!ours) return 0;
  const seconds = theirs.samples / theirs.rate - ours.end * SUBFRAME / ours.rate;
  return (theirs.headroom === ours.headroom ? 1 : 0) + (Math.abs(seconds) < SAME_SECONDS ? 1 : 0);
}

export async function recognise(finder, table, file, detailOf) {
  const best = finder.find(identsOf(table));
  if (!best || best.alike < LEAST_ALIKE) return null;
  const { banks: [first, ...others], alike } = best;
  if (!others.length || streamOwner(table)) return { bank: first, alike };
  const bytes = await file.read(0, file.size);
  const formats = [...table.sounds].filter(([, chunks]) => chunks.has(FORMAT)).map(([ident, chunks]) => {
    const { offset, size } = chunks.get(FORMAT);
    return [ident, readFormat(bytes.subarray(offset, offset + size), table.little)];
  });
  const found = { bank: first, alike, score: -1 };
  for (const bank of best.banks) {
    const { sounds } = await detailOf(bank);
    const score = formats.reduce((sum, [ident, format]) => sum + resemblance(format, sounds?.get(ident)?.format), 0);
    if (score > found.score) Object.assign(found, { bank, score });
  }
  return found;
}
