const RATES = [44100, 48000, 32000];
const KBITS_1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const KBITS_2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];

export function mp3Frame(data, at) {
  if (at + 4 > data.length || data[at] !== 0xFF || (data[at + 1] & 0xE0) !== 0xE0) return null;
  const version = data[at + 1] >> 3 & 3;
  const layer = data[at + 1] >> 1 & 3;
  const kbits = data[at + 2] >> 4;
  const rate = data[at + 2] >> 2 & 3;
  if (version === 1 || layer !== 1 || kbits === 0 || kbits === 15 || rate === 3) return null;
  const first = version === 3;
  const hertz = RATES[rate] >> (first ? 0 : version === 2 ? 1 : 2);
  const bits = (first ? KBITS_1 : KBITS_2)[kbits] * 1000;
  const samples = first ? 1152 : 576;
  return { size: Math.floor(samples / 8 * bits / hertz) + (data[at + 2] >> 1 & 1), samples, mono: data[at + 3] >> 6 === 3 };
}

export function mp3Frames(data) {
  const sizes = [];
  let samples = 0;
  for (let at = 0; at + 4 <= data.length;) {
    const frame = mp3Frame(data, at);
    if (!frame) {
      if (sizes.length && data.subarray(at).every((byte) => byte === 0)) break;
      throw new Error('damaged MP3');
    }
    if (!frame.mono) throw new Error('stereo MP3');
    if (at + frame.size > data.length) break;
    sizes.push(frame.size);
    samples += frame.samples;
    at += frame.size;
  }
  return { sizes, samples };
}
