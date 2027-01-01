import {
  CODEC, DATA, DISCARDED, FORMAT, FRAME, PACKET, PEAK, PEAK_WINDOW, SEEK, SUBFRAME, u16s, u32s, writeFormat,
} from './awc.js';
import { fadeEnd, peaks, spokenEnd } from './audio.js';
import { describe, evenCounts, MOST_FRAMES, packetEnds } from './layout.js';
import { entries, layout, moves, shares } from './relay.js';
import { codecName, isPlayed } from './voice.js';

const TAIL_SECONDS = 0.05;
const WARM = 16 * 480;
const LINE_LEADS = { mp3: { 32: 0.009, 48: 0.004 }, usual: 0.009, plain: -0.024 };
const SCENE_SHIFTS = { mp3: 0.029, plain: -0.018 };
const SAME = 'the pack has the game\'s own voice here';

export const READY = 'ready';

export const leadOf = (codec, rate) => (codec === CODEC.MP3 ? LINE_LEADS.mp3[Math.round(rate / 1000)] ?? LINE_LEADS.usual : LINE_LEADS.plain);

function refusal(sound, codec) {
  const { format, chunks } = sound;
  if (!isPlayed(codec)) return `the voice is in an unsupported format: ${codecName(codec)}`;
  const data = chunks.get(DATA).size;
  if (format.codec !== CODEC.XMA2 || data % PACKET || chunks.get(SEEK)?.size !== data / PACKET * 4 || format.samples % FRAME) return 'an unusual sound in the game';
  if (format.loop !== -1 || format.loopBegin || format.loopEnd || format.begin) return 'a looped sound';
  return null;
}

function shape({ format, chunks }, voice) {
  const packets = chunks.get(DATA).size / PACKET;
  let end = Math.floor((spokenEnd(voice.pcm, voice.rate) - leadOf(voice.codec, voice.rate) + TAIL_SECONDS) * format.rate);
  let units = 0;
  if (format.end) {
    units = Math.max(Math.ceil((end - DISCARDED) / SUBFRAME), format.end);
    end = units * SUBFRAME + DISCARDED;
  }
  const frames = Math.max(Math.ceil(end / FRAME), units ? packets : format.samples / FRAME);
  return { units, frames, packets };
}

export function makeLines(core, pack, bank, bitrate, kept) {
  const refused = [];
  const forms = new Map();
  for (const [ident, sound] of bank.sounds) {
    if (!sound.format || !pack.table.sounds.get(ident)?.has(FORMAT)) continue;
    const why = kept.has(ident) ? SAME : refusal(sound, pack.format(ident).codec);
    if (why) {
      refused.push([ident, why]);
      continue;
    }
    forms.set(ident, shape(sound, pack.line(core, ident)));
  }
  let packetsOf = shares(forms);
  if (packetsOf === undefined) {
    for (const [ident, form] of forms) {
      if (form.frames <= form.packets * MOST_FRAMES) continue;
      forms.delete(ident);
      refused.push([ident, 'too long, and the game file has no room left']);
    }
    packetsOf = null;
  }
  for (const [ident, packets] of packetsOf ?? []) forms.get(ident).packets = packets;
  const places = packetsOf ? layout(bank, packetsOf) : new Map([...bank.sounds].map(([ident, sound]) => [ident, sound.chunks]));
  const made = new Part();
  if (packetsOf) {
    made.patches.push([bank.at + bank.entries, entries(bank, places)]);
    made.moves.push(...moves(bank, places, forms));
  }
  for (const [ident, form] of forms) makeLine(core, made, bank, ident, pack.line(core, ident), form, places.get(ident), bitrate);
  return { ...made.done(), refused };
}

function makeLine(core, made, bank, ident, voice, form, place, bitrate) {
  const { format } = bank.sounds.get(ident);
  const end = form.units ? form.units * SUBFRAME + DISCARDED : form.frames * FRAME;
  const start = Math.round(leadOf(voice.codec, voice.rate) * voice.rate);
  const step = voice.rate / format.rate;
  const samples = new Float32Array(form.frames * FRAME);
  samples.set(core.resample(voice.pcm, start, step, end));
  if ((voice.pcm.length - start) / step >= end) fadeEnd(samples, end, format.rate);
  const counts = evenCounts(form.packets, form.frames);
  const [first, ...rest] = peaks(samples, PEAK_WINDOW, (place.get(PEAK)?.size ?? 0) / 2 + 1);
  const head = writeFormat({ ...format, samples: form.frames * FRAME, end: form.units, peak: first });
  made.patches.push([bank.at + place.get(FORMAT).offset, head.subarray(0, place.get(FORMAT).size)]);
  made.patches.push([bank.at + place.get(SEEK).offset, u32s(packetEnds(counts))]);
  if (place.has(PEAK)) made.patches.push([bank.at + place.get(PEAK).offset, u16s(rest)]);
  made.sound(bank.at + place.get(DATA).offset, counts, core.opus(samples, 0, bitrate));
}

export function shiftOf(hints, bank, codec) {
  const kind = codec === CODEC.MP3 ? 'mp3' : 'plain';
  return hints[kind]?.[bank.channels[0].ident] ?? [SCENE_SHIFTS[kind], 0];
}

export function makeScene(core, pack, bank, bitrate, hints, everyChannel, kept) {
  const { channels } = pack.stream;
  const made = new Part();
  const refused = [];
  bank.channels.forEach((channel, index) => {
    if (index && !everyChannel && !hints.sides?.includes(channel.ident)) return;
    if (kept.has(channel.ident)) {
      refused.push([channel.ident, SAME]);
      return;
    }
    const theirs = channels.findIndex((other) => other.ident === channel.ident);
    if (theirs < 0) {
      refused.push([channel.ident, 'not in the voice pack']);
      return;
    }
    const { codec } = channels[theirs];
    if (!isPlayed(codec)) {
      refused.push([channel.ident, `the voice is in an unsupported format: ${codecName(codec)}`]);
      return;
    }
    const voice = pack.channel(core, theirs);
    const [shift, slope] = shiftOf(hints, bank, codec);
    const start = Math.round(shift * voice.rate);
    const step = voice.rate * (1 + slope) / channel.rate;
    for (const block of channel.blocks) {
      const length = block.counts.reduce((sum, count) => sum + count, 0) * FRAME;
      const samples = core.resample(voice.pcm, start + (block.start - WARM) * step, step, WARM + length);
      if (block.start < WARM) samples.fill(0, 0, WARM - block.start);
      made.sound(block.offset, block.counts, core.opus(samples, WARM, bitrate));
    }
  });
  return { ...made.done(), refused };
}

class Part {
  constructor() {
    this.sounds = [];
    this.blobs = [];
    this.patches = [];
    this.moves = [];
  }

  sound(offset, counts, { sizes, data, preSkip }) {
    const { heads, table, frames } = describe(counts);
    const list = new Uint8Array(sizes.buffer, sizes.byteOffset, sizes.byteLength);
    this.blobs.push(heads, table, list, data);
    this.sounds.push({
      offset, packets: counts.length, frames, preSkip, opusPackets: sizes.length, headsSize: heads.length, framesSize: table.length,
      blobSize: heads.length + table.length + list.length + data.length,
    });
  }

  done() {
    const blob = new Uint8Array(this.blobs.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of this.blobs) {
      blob.set(part, at);
      at += part.length;
    }
    return { sounds: this.sounds, patches: this.patches, moves: this.moves, blob };
  }
}
