import { spawn } from 'node:child_process';
import { buffer } from 'node:stream/consumers';

import { FRAME } from '../lib/awc.js';

const TABLE_RATES = [24000, 32000, 44100, 48000];
const XMA2 = 0x166;
const EXTRA = 34;
const FORMAT = 18 + EXTRA;
const HEAD = 20 + FORMAT + 8;
const COMMAND = ['-v', 'error', '-threads', '1', '-flags2', 'skip_manual', '-i', 'pipe:0', '-f', 'f32le', 'pipe:1'];

export const tableRate = (rate) => TABLE_RATES.find((limit) => rate <= limit) ?? TABLE_RATES.at(-1);

function riff(size, rate, samples) {
  const bytes = Buffer.alloc(HEAD);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(HEAD - 8 + size, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(FORMAT, 16);
  bytes.writeUInt16LE(XMA2, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.writeUInt16LE(EXTRA, 36);
  bytes.writeUInt16LE(1, 38);
  bytes.writeUInt32LE(samples, 44);
  bytes.writeUInt32LE(size, 48);
  bytes.writeUInt32LE(samples, 56);
  bytes.writeUInt8(4, 69);
  bytes.writeUInt16LE(1, 70);
  bytes.write('data', 72);
  bytes.writeUInt32LE(size, 76);
  return bytes;
}

export async function decodeXma(parts, rate, samples) {
  const size = parts.reduce((sum, part) => sum + part.length, 0);
  const ffmpeg = spawn('ffmpeg', COMMAND, { stdio: ['pipe', 'pipe', 'ignore'] });
  const ended = new Promise((resolve, reject) => {
    ffmpeg.on('error', () => reject(new Error('ffmpeg is needed for this')));
    ffmpeg.on('close', resolve);
  });
  ffmpeg.stdin.end(Buffer.concat([riff(size, tableRate(rate), samples), ...parts]));
  const [heard] = await Promise.all([buffer(ffmpeg.stdout), ended]);
  const count = Math.min(heard.length >> 2, samples - FRAME);
  if (count < samples - 2 * FRAME) throw new Error('ffmpeg did not decode the whole sound');
  const pcm = new Float32Array(samples);
  pcm.set(new Float32Array(heard.buffer.slice(heard.byteOffset, heard.byteOffset + count * 4)), FRAME);
  return pcm;
}
