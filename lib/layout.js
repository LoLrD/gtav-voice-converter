import { FRAME, PACKET } from './awc.js';

export const MOST_FRAMES = 63;
const PACKET_BITS = PACKET * 8;
const HEAD_BITS = 32;
const LONGEST = 4000;
const METADATA = 1;

export function evenCounts(packets, frames) {
  const counts = new Uint8Array(packets);
  for (let p = 0; p < packets; ++p) counts[p] = Math.floor(frames * (p + 1) / packets) - Math.floor(frames * p / packets);
  return counts;
}

export function packetEnds(counts) {
  let frames = 0;
  return Array.from(counts, (count) => (frames += count) * FRAME);
}

export function describe(counts) {
  const frames = counts.reduce((sum, count) => sum + count, 0);
  const heads = new Uint8Array(counts.length * 4);
  const table = new DataView(new ArrayBuffer(frames * 8));
  let k = 0;
  counts.forEach((count, packet) => {
    if (count > MOST_FRAMES) throw new Error(`${count} frames in a packet`);
    if (!count) return;
    heads.set([count << 2, 0, METADATA, 0], packet * 4);
    const length = Math.min(Math.floor((PACKET_BITS - HEAD_BITS) / count), LONGEST);
    for (let i = 0; i < count; ++i, ++k) {
      table.setUint32(k * 8, packet * PACKET_BITS + HEAD_BITS + i * length, true);
      table.setUint16(k * 8 + 4, length, true);
      table.setUint8(k * 8 + 6, i + 1 < count ? 1 : 0);
    }
  });
  return { heads, table: new Uint8Array(table.buffer), frames };
}
