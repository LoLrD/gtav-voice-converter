import { mp3Frames } from './mp3.js';

export const OPUS_RATE = 24000;
export const PACKET_SAMPLES = OPUS_RATE / 50;
const LARGEST_PACKET = 1500;
const MP3_STEP = 512;
const RESAMPLE_STEP = 65536;
const SIDE_TAPS = 64;
const ADPCM_BLOCK = 2048;
const ADPCM_SAMPLES = 4088;
const ADPCM_HEAD = 4;
const ADPCM_STEP = 64;
const LZMA2_CHUNK = 2 << 20;

export async function openCore(bytes) {
  const { instance } = await WebAssembly.instantiate(bytes);
  return new Core(instance.exports);
}

class Core {
  constructor(exports) {
    this.wasm = exports;
    this.rooms = new Map();
  }

  room(name, bytes) {
    const held = this.rooms.get(name);
    if (held && held.size >= bytes) return held.at;
    const size = Math.ceil(bytes * 1.5 / 65536 + 1) * 65536;
    const at = this.wasm.memory_take(size);
    if (!at) throw new Error('out of memory');
    this.rooms.set(name, { at, size });
    return at;
  }

  bytes(at, length) {
    return new Uint8Array(this.wasm.memory.buffer, at, length);
  }

  floats(at, length) {
    return new Float32Array(this.wasm.memory.buffer, at, length);
  }

  put(name, data) {
    const at = this.room(name, data.byteLength + 16);
    this.bytes(at, data.byteLength).set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    return at;
  }

  lzma2(data, size, enough = size) {
    const from = this.put('in', data);
    const room = Math.min(size, enough + LZMA2_CHUNK);
    const to = this.room('out', room);
    if (!this.wasm.lzma2_unpack(from, data.length, to, room, enough)) throw new Error('damaged .7z data');
    return this.bytes(to, enough).slice();
  }

  lzma(data, properties, size) {
    const from = this.put('in', data);
    const settings = this.put('sizes', properties);
    const to = this.room('out', size);
    if (!this.wasm.lzma_unpack(from, data.length, settings, to, size)) throw new Error('damaged .7z data');
    return this.bytes(to, size).slice();
  }

  mp3(data) {
    const { sizes, samples } = mp3Frames(data);
    const pcm = new Float32Array(samples);
    this.wasm.mp3_start();
    for (let first = 0, at = 0, made = 0; first < sizes.length; first += MP3_STEP) {
      const part = Uint32Array.from(sizes.slice(first, first + MP3_STEP));
      const length = part.reduce((sum, size) => sum + size, 0);
      const from = this.put('in', data.subarray(at, at + length));
      const list = this.put('sizes', part);
      const to = this.room('pcm', MP3_STEP * 1152 * 4);
      const count = this.wasm.mp3_decode(from, list, part.length, to);
      if (count < 0) throw new Error('damaged MP3');
      pcm.set(this.floats(to, count), made);
      at += length;
      made += count;
    }
    return pcm;
  }

  adpcm(data) {
    const blocks = Math.ceil(data.length / ADPCM_BLOCK);
    const rest = data.length % ADPCM_BLOCK;
    const pcm = new Float32Array(blocks * ADPCM_SAMPLES);
    for (let first = 0; first < blocks; first += ADPCM_STEP) {
      const count = Math.min(ADPCM_STEP, blocks - first);
      const part = new Uint8Array(count * ADPCM_BLOCK);
      part.set(data.subarray(first * ADPCM_BLOCK, (first + count) * ADPCM_BLOCK));
      const from = this.put('in', part);
      const to = this.room('pcm', ADPCM_STEP * ADPCM_SAMPLES * 4);
      const made = this.wasm.adpcm_decode(from, count * ADPCM_BLOCK, to);
      if (made < 0) throw new Error('damaged ADPCM');
      pcm.set(this.floats(to, made), first * ADPCM_SAMPLES);
    }
    return rest ? pcm.subarray(0, (blocks - 1) * ADPCM_SAMPLES + Math.max(rest - ADPCM_HEAD, 0) * 2) : pcm;
  }

  resample(samples, start, step, wanted) {
    const out = new Float32Array(wanted);
    for (let first = 0; first < wanted; first += RESAMPLE_STEP) {
      const count = Math.min(RESAMPLE_STEP, wanted - first);
      const begin = start + step * first;
      const low = Math.min(Math.max(Math.floor(begin) - SIDE_TAPS, 0), samples.length);
      const high = Math.min(Math.max(Math.ceil(begin + step * count) + SIDE_TAPS + 1, low), samples.length);
      if (high === low) continue;
      const from = this.put('pcm', samples.subarray(low, high));
      const to = this.room('out', RESAMPLE_STEP * 4);
      this.wasm.resample(from, high - low, begin - low, step, to, count);
      out.set(this.floats(to, count), first);
    }
    return out;
  }

  opus(samples, warm, bitrate) {
    const lookahead = this.wasm.opus_start(bitrate);
    if (lookahead < 0) throw new Error(`Opus error ${lookahead}`);
    const count = Math.ceil((samples.length + lookahead) / PACKET_SAMPLES);
    const from = this.room('pcm', count * PACKET_SAMPLES * 4);
    const sizes = this.room('sizes', count * 2);
    const most = count * LARGEST_PACKET;
    const to = this.room('out', most);
    const pcm = this.floats(from, count * PACKET_SAMPLES);
    pcm.fill(0);
    pcm.set(samples);
    const size = this.wasm.opus_run(from, count, sizes, to, most);
    if (size < 0) throw new Error(`Opus error ${size}`);
    return {
      sizes: new Uint16Array(this.wasm.memory.buffer, sizes, count).slice(),
      data: this.bytes(to, size).slice(),
      preSkip: warm + lookahead,
    };
  }
}
