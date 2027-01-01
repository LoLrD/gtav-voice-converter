import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { CODEC, DATA, FORMAT, FRAME, PACKET, readTable } from '../lib/awc.js';
import { openCore } from '../lib/core.js';
import { Finder } from '../lib/game.js';
import { inspect } from '../lib/inspect.js';
import { leadOf, shiftOf } from '../lib/make.js';
import { openTable } from '../lib/table.js';
import { isPlayed, PackBank } from '../lib/voice.js';
import { listPack, voiceOpener } from './files.mjs';
import { decodeXma, tableRate } from './xma.mjs';

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    table: { type: 'string', default: fileURLToPath(new URL('../data/table-1.bin', import.meta.url)) },
    hints: { type: 'string', default: fileURLToPath(new URL('../data/hints.json', import.meta.url)) },
    jobs: { type: 'string', default: '3' },
  },
});
const [source, sfx, list] = positionals.map((path) => resolve(path));
if (!list) {
  console.error('node cli/same.mjs VOICES GAME_SFX_FOLDER LIST.csv');
  console.error('LIST.csv gets the sounds of the voice pack that are the game\'s own, for convert.mjs --leave LIST.csv. It needs ffmpeg.');
  process.exit(2);
}

const RATE = 8000;
const SEARCH = 96;
const STEP = 4;
const SMOOTHED = 4;
const SAME = 0.5;
const WINDOW = 2 * RATE;
const QUIET = 1e-4;
const SCENE_SAME = 0.9;
const SCENE_GAIN = 0.8;

function thinned(pcm, rate, start, count) {
  const sums = new Float64Array(pcm.length + 1);
  for (let i = 0; i < pcm.length; ++i) sums[i + 1] = sums[i] + pcm[i];
  const step = rate / RATE;
  const reached = new Float64Array(count + SMOOTHED);
  for (let i = 0; i < reached.length; ++i) {
    const place = Math.min(Math.max(start + i * step, 0), pcm.length);
    const whole = Math.min(Math.floor(place), pcm.length - 1);
    reached[i] = sums[whole] + (sums[whole + 1] - sums[whole]) * (place - whole);
  }
  const out = new Float32Array(count);
  for (let i = 0; i < count; ++i) out[i] = (reached[i + SMOOTHED] - reached[i]) / (SMOOTHED * step);
  return out;
}

function likeness(ours, theirs, from, to, lag, step) {
  let [both, mine, other] = [0, 0, 0];
  for (let i = from; i < to; i += step) {
    const a = ours[i];
    const b = theirs[i + lag];
    both += a * b;
    mine += a * a;
    other += b * b;
  }
  return { alike: both / Math.sqrt(mine * other || 1), gain: both / (mine || 1), power: Math.max(mine, other) * step / (to - from) };
}

function nearest(ours, theirs, from, to) {
  const search = (first, last, step) => {
    let best = { alike: -1 };
    for (let lag = first; lag <= last; lag += step) {
      const found = likeness(ours, theirs, from, to, lag, step);
      if (found.alike > best.alike) best = { lag, ...found };
    }
    return best;
  };
  const { lag } = search(0, 2 * SEARCH, STEP);
  return search(Math.max(lag - STEP, 0), Math.min(lag + STEP, 2 * SEARCH), 1);
}

const aligned = (voice, start, count) => thinned(voice.pcm, voice.rate, start * voice.rate - SEARCH * voice.rate / RATE, count + 2 * SEARCH);

async function sameLines(core, pack, bank, game) {
  const groups = new Map();
  for (const [ident, { chunks, format }] of bank.sounds) {
    const theirs = pack.table.sounds.get(ident);
    if (!format || !theirs?.has(FORMAT) || format.codec !== CODEC.XMA2 || chunks.get(DATA).size % PACKET || !isPlayed(pack.format(ident).codec)) continue;
    const rate = tableRate(format.rate);
    if (!groups.has(rate)) groups.set(rate, []);
    groups.get(rate).push({ ident, format, chunk: chunks.get(DATA) });
  }
  const same = [];
  for (const [rate, sounds] of groups) {
    const parts = await Promise.all(sounds.map(({ chunk }) => game.read(bank.at + chunk.offset, chunk.size)));
    const pcm = await decodeXma(parts, rate, sounds.reduce((sum, { format }) => sum + format.samples, 0));
    let at = 0;
    for (const { ident, format } of sounds) {
      const count = Math.floor(format.samples / format.rate * RATE);
      const ours = thinned(pcm.subarray(at, at + format.samples), format.rate, 0, count);
      const voice = pack.line(core, ident);
      const { alike } = nearest(ours, aligned(voice, leadOf(voice.codec, voice.rate), count), 0, count);
      if (alike >= SAME) same.push([ident, alike]);
      at += format.samples;
    }
  }
  return same;
}

async function sameChannels(core, pack, bank, game, hints) {
  const same = [];
  for (const { ident, rate, blocks } of bank.channels) {
    const index = pack.stream.channels.findIndex((channel) => channel.ident === ident);
    if (index < 0 || !isPlayed(pack.stream.channels[index].codec)) continue;
    const lengths = blocks.map(({ counts }) => counts.reduce((sum, count) => sum + count, 0) * FRAME);
    const parts = await Promise.all(blocks.map(({ offset, counts }) => game.read(offset, counts.length * PACKET)));
    const pcm = await decodeXma(parts, rate, lengths.reduce((sum, length) => sum + length, 0));
    const line = new Float32Array(Math.max(...blocks.map(({ start }, k) => start + lengths[k])));
    let at = 0;
    blocks.forEach(({ start }, k) => {
      line.set(pcm.subarray(at, at + lengths[k]), start);
      at += lengths[k];
    });
    const count = Math.floor(line.length / rate * RATE);
    const voice = pack.channel(core, index);
    const [shift, slope] = shiftOf(hints, bank, voice.codec);
    const ours = thinned(line, rate, 0, count);
    const theirs = aligned({ pcm: voice.pcm, rate: voice.rate * (1 + slope) }, shift / (1 + slope), count);
    const windows = [];
    for (let from = 0; from < count; from += WINDOW) windows.push(nearest(ours, theirs, from, Math.min(from + WINDOW, count)));
    if (windows.every(({ alike, gain, power }) => power < QUIET || (alike >= SCENE_SAME && gain >= SCENE_GAIN))) same.push([ident, Math.min(...windows.map(({ alike, power }) => (power < QUIET ? 1 : alike)))]);
  }
  return same;
}

const core = await openCore(await readFile(new URL('../wasm/voice.wasm', import.meta.url)));
const hints = JSON.parse(await readFile(options.hints, 'utf8'));
const { open, shared } = voiceOpener(core);
const archives = await openTable(await readFile(options.table));
const detailOf = (bank) => bank.detail();
const { fits } = await inspect(new Finder(archives.flatMap((archive) => archive.banks)), await listPack(source, core, shared), open, detailOf);
const rows = new Map();
const left = [...fits];
let done = 0;
let reading = Promise.resolve();

async function readWhole(voice) {
  const file = await open(voice);
  const bytes = await file.read(0, file.size);
  await file.close?.();
  return bytes;
}

async function compareNext() {
  while (left.length) {
    const { voice, bank } = left.shift();
    reading = reading.then(() => readWhole(voice));
    const bytes = await reading;
    const pack = new PackBank(bytes, readTable(bytes));
    const game = await shared(join(sfx, bank.archive));
    const detail = bank.detail();
    rows.set(voice.name, await (detail.kind === 'scene' ? sameChannels(core, pack, detail, game, hints) : sameLines(core, pack, detail, game)));
    if (++done % 100 === 0) console.log(`${done} of ${fits.length} files`);
  }
}

await Promise.all(Array.from({ length: Number(options.jobs) }, compareNext));
const lines = fits.flatMap(({ voice }) => rows.get(voice.name).map(([ident, alike]) => `${voice.name},${ident.toString(16).padStart(8, '0')},${alike.toFixed(2)}`));
await writeFile(list, ['file,sound,alike', ...lines].join('\n') + '\n');
console.log(`${lines.length} sounds are the game's own`);
process.exit(0);
