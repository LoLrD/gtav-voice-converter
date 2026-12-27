import { PACKET } from './awc.js';

const MAGIC = 'RXXMAPK1';
const VERSION = 2;
const HEADER = 80;
const SEGMENT = 32;
const SOUND = 64;
const STORED = 0;
const SOUND_PACKETS = 2;
const PLAIN = 3;
const OPUS_RATE = 24000;
export const HASHED = 65536;

export function fnv1a(bytes) {
  let hash = 0xCBF29CE484222325n;
  for (const byte of bytes) hash = (hash ^ BigInt(byte)) * 0x100000001B3n & 0xFFFFFFFFFFFFFFFFn;
  return hash;
}

function joinPatches(patches) {
  const joined = [];
  for (const [offset, bytes] of [...patches].sort((a, b) => a[0] - b[0])) {
    const last = joined.at(-1);
    if (last && last.offset + last.length === offset) {
      last.parts.push(bytes);
      last.length += bytes.length;
    } else {
      joined.push({ offset, length: bytes.length, parts: [bytes] });
    }
  }
  return joined;
}

function joinMoves(moves) {
  const joined = [];
  for (const [to, length, from] of [...moves].sort((a, b) => a[0] - b[0])) {
    const last = joined.at(-1);
    if (last && last[0] + last[1] === to && last[2] + last[1] === from) last[1] += length;
    else if (length) joined.push([to, length, from]);
  }
  return joined;
}

function segmentsOf(size, sounds, patches, moves) {
  const parts = sounds.map((sound, index) => [sound.offset, sound.packets * PACKET, SOUND_PACKETS, index, 0]);
  let source = 0;
  for (const { offset, length } of patches) {
    parts.push([offset, length, STORED, 0, source]);
    source += length;
  }
  for (const [to, length, from] of joinMoves(moves)) parts.push([to, length, PLAIN, 0, from]);
  parts.sort((a, b) => a[0] - b[0]);
  const made = [];
  let at = 0;
  for (const part of parts) {
    if (part[0] < at) throw new Error(`parts overlap at ${part[0]}`);
    if (part[0] > at) made.push([at, part[0] - at, PLAIN, 0, at]);
    made.push(part);
    at = part[0] + part[1];
  }
  if (at < size) made.push([at, size - at, PLAIN, 0, at]);
  return made;
}

export function overlayHead({ size, hash }, firstId, sounds, patches, moves) {
  const joined = joinPatches(patches);
  const segments = segmentsOf(size, sounds, joined, moves);
  const stored = joined.reduce((sum, patch) => sum + patch.length, 0);
  const soundsAt = HEADER + segments.length * SEGMENT;
  const storedAt = soundsAt + sounds.length * SOUND;
  const bytes = new Uint8Array(storedAt + stored);
  const view = new DataView(bytes.buffer);
  const u32 = (at, value) => view.setUint32(at, value, true);
  const u64 = (at, value) => view.setBigUint64(at, BigInt(value), true);
  bytes.set(new TextEncoder().encode(MAGIC));
  u32(8, VERSION);
  u32(12, segments.length);
  u64(16, size);
  u64(24, HEADER);
  u64(32, storedAt);
  u64(40, stored);
  u32(48, sounds.length);
  u64(56, soundsAt);
  u64(64, size);
  u64(72, hash);
  segments.forEach(([offset, length, kind, index, source], k) => {
    const at = HEADER + k * SEGMENT;
    u64(at, offset);
    u64(at + 8, length);
    u32(at + 16, kind);
    u32(at + 20, index);
    u64(at + 24, source);
  });
  let position = bytes.length;
  sounds.forEach((sound, k) => {
    const at = soundsAt + k * SOUND;
    u32(at, firstId + k);
    u32(at + 4, sound.packets);
    u32(at + 8, sound.frames);
    u32(at + 12, OPUS_RATE);
    view.setUint16(at + 16, 1, true);
    view.setUint16(at + 18, sound.preSkip, true);
    u32(at + 20, sound.opusPackets);
    u32(at + 24, OPUS_RATE);
    u64(at + 32, position);
    u64(at + 40, position + sound.headsSize);
    u64(at + 48, position + sound.headsSize + sound.framesSize);
    position += sound.blobSize;
  });
  let to = storedAt;
  for (const { parts } of joined) {
    for (const part of parts) {
      bytes.set(part, to);
      to += part.length;
    }
  }
  return { bytes, size: position, segments: segments.length };
}
