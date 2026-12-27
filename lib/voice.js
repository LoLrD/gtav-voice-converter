import { CODEC, CODEC_NAMES, DATA, FORMAT, readFormat, readStreamFormat, STREAM_FORMAT, streamOwner } from './awc.js';

const PLAYED = new Set([CODEC.PCM, CODEC.PCM_BIG, CODEC.ADPCM, CODEC.MP3]);
const ADPCM_BLOCK = 2048;
const LONG_HEAD = 24;
const BLOCK_ALIGN = 2048;
const CHANNEL_ALIGN = 16;

export const isPlayed = (codec) => PLAYED.has(codec);
export const codecName = (codec) => CODEC_NAMES[codec] ?? `format ${codec}`;

const roundUp = (value, step) => Math.ceil(value / step) * step;

export class PackBank {
  constructor(bytes, table) {
    this.bytes = bytes;
    this.table = table;
    this.owner = streamOwner(table);
    this.stream = this.owner ? readStreamFormat(this.chunk(this.owner, STREAM_FORMAT), table.little) : null;
  }

  chunk(chunks, kind) {
    const { offset, size } = chunks.get(kind);
    return this.bytes.subarray(offset, offset + size);
  }

  format(ident) {
    return readFormat(this.chunk(this.table.sounds.get(ident), FORMAT), this.table.little);
  }

  line(core, ident) {
    const { codec, rate } = this.format(ident);
    return { rate, codec, pcm: decode(core, codec, this.chunk(this.table.sounds.get(ident), DATA)) };
  }

  channel(core, index) {
    const { blocks, blockSize, channels } = this.stream;
    const { codec, rate } = channels[index];
    const data = this.chunk(this.owner, DATA);
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const parts = [];
    for (let block = 0; block < blocks; ++block) {
      const base = block * blockSize;
      const heads = channels.map((_, c) => {
        const at = base + LONG_HEAD * c;
        const entries = view.getInt32(at + 4, true);
        return { entries, skipped: view.getInt32(at + 8, true), size: codec === CODEC.MP3 ? view.getInt32(at + 20, true) : entries * ADPCM_BLOCK };
      });
      if (heads[index].skipped) throw new Error('a stream with overlapping blocks');
      let at = roundUp(LONG_HEAD * channels.length + 4 * heads.reduce((sum, head) => sum + head.entries, 0), BLOCK_ALIGN);
      for (const head of heads.slice(0, index)) at = roundUp(at + head.size, CHANNEL_ALIGN);
      parts.push(data.subarray(base + at, base + at + heads[index].size));
    }
    const whole = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let to = 0;
    for (const part of parts) {
      whole.set(part, to);
      to += part.length;
    }
    return { rate, codec, pcm: decode(core, codec, whole) };
  }
}

function decode(core, codec, data) {
  if (codec === CODEC.MP3) return core.mp3(data);
  if (codec === CODEC.ADPCM) return core.adpcm(data);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return Float32Array.from({ length: data.length >> 1 }, (_, i) => view.getInt16(i * 2, codec === CODEC.PCM) / 32768);
}
