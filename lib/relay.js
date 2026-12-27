import { DATA, FORMAT, LIPSYNC, PACKET, PEAK, SEEK } from './awc.js';
import { MOST_FRAMES } from './layout.js';

const EASY_FRAMES = 48;
const LIP_STEP = 16;
const SPARE_PACKETS = 1;
const REPLACED = new Set([DATA, FORMAT, SEEK, PEAK]);

const placed = (chunks) => [...chunks].sort((a, b) => a[1].offset - b[1].offset);
const endOf = (chunks) => Math.max(...[...chunks.values()].map((chunk) => chunk.offset + chunk.size));

export function shares(forms) {
  const wanted = new Map();
  let lacking = 0;
  for (const [ident, form] of forms) {
    const least = Math.ceil(form.frames / MOST_FRAMES);
    if (least > form.packets) {
      wanted.set(ident, least);
      lacking += least - form.packets;
    }
  }
  if (!lacking) return null;
  lacking += SPARE_PACKETS;
  const fullness = ([, form]) => form.frames / (EASY_FRAMES * form.packets);
  const donors = [...forms].filter(([ident]) => !wanted.has(ident)).sort((a, b) => fullness(a) - fullness(b));
  for (const [ident, form] of donors) {
    if (lacking <= 0) break;
    const given = Math.min(form.packets - Math.max(Math.ceil(form.frames / EASY_FRAMES), 1), lacking);
    if (given > 0) {
      wanted.set(ident, form.packets - given);
      lacking -= given;
    }
  }
  return lacking > 0 ? undefined : wanted;
}

export function layout(bank, packetsOf) {
  const order = [...bank.sounds].sort((a, b) => a[1].chunks.get(DATA).offset - b[1].chunks.get(DATA).offset);
  let at = placed(order[0][1].chunks)[0][1].offset;
  const last = Math.max(...order.map(([, sound]) => endOf(sound.chunks)));
  const places = new Map();
  for (const [ident, { chunks }] of order) {
    const packets = packetsOf.get(ident) ?? chunks.get(DATA).size / PACKET;
    const moved = new Map();
    let inside = 0;
    for (const [kind, chunk] of placed(chunks)) {
      const size = kind === DATA ? packets * PACKET : kind === SEEK ? packets * 4 : chunk.size;
      if (kind === LIPSYNC) inside = Math.ceil(inside / LIP_STEP) * LIP_STEP;
      moved.set(kind, { offset: at + inside, size });
      inside += size;
    }
    places.set(ident, moved);
    at += inside;
  }
  if (at > last) throw new Error(`the bank grew by ${at - last} bytes`);
  return places;
}

export function moves(bank, places, replaced) {
  const made = [];
  for (const [ident, { chunks }] of bank.sounds) {
    for (const [kind, chunk] of chunks) {
      const to = places.get(ident).get(kind).offset;
      if (to !== chunk.offset && !(replaced.has(ident) && REPLACED.has(kind))) made.push([bank.at + to, chunk.size, bank.at + chunk.offset]);
    }
  }
  return made;
}

export function entries(bank, places) {
  const list = [];
  for (const [ident, { chunks }] of bank.sounds) for (const kind of chunks.keys()) list.push([kind, places.get(ident).get(kind)]);
  const view = new DataView(new ArrayBuffer(list.length * 8));
  list.forEach(([kind, chunk], k) => {
    view.setUint32(k * 8, (kind << 24 | chunk.size / 16) >>> 0);
    view.setUint32(k * 8 + 4, ((chunk.size & 15) << 28 | chunk.offset) >>> 0);
  });
  return new Uint8Array(view.buffer);
}
