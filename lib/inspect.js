import { DATA, FORMAT, HEAD_BYTES, readFormat, readHead, readStreamFormat, readTable, STREAM_FORMAT, streamOwner } from './awc.js';
import { recognise } from './game.js';
import { SCENES } from './job.js';
import { codecName, isPlayed } from './voice.js';

const RESULT_BYTES_PER_SECOND = 6900;
const FIRST_PART = 128 << 10;

export const WHY = {
  notVoice: 'not an AWC file, or a damaged one',
  encrypted: 'encrypted by the game: export it with OpenIV first',
  notHere: 'not in the Xbox 360 game',
  twice: 'the same game file is replaced twice',
  looped: 'looped crowd sounds',
};

const unsupported = (codec) => `unsupported sound format: ${codecName(codec)}`;

export async function inspect(finder, { voices, refused }, open, detailOf, progress = () => {}) {
  const fits = [];
  const skipped = new Map();
  const total = { lines: 0, scenes: 0, seconds: 0, bytes: 0 };
  const skip = (why, name, count = 1) => {
    if (!skipped.has(why)) skipped.set(why, { files: [], count: 0 });
    skipped.get(why).files.push(name);
    skipped.get(why).count += count;
  };
  for (const [name, why] of refused) skip(why, name);
  const looks = [];
  const nearest = new Map();
  for (const [k, voice] of voices.entries()) {
    const file = await open(voice);
    const found = { voice, ...await look(finder, file, detailOf) };
    await file.close?.();
    looks.push(found);
    if (found.bank && !(nearest.get(found.bank)?.alike >= found.alike)) nearest.set(found.bank, found);
    progress(k + 1, voices.length);
  }
  for (const found of looks) {
    const { voice } = found;
    if (found.why) skip(found.why, voice.name);
    else if (nearest.get(found.bank) !== found) skip(WHY.twice, voice.name);
    else {
      fits.push({ voice, bank: found.bank });
      total.lines += found.lines;
      total.scenes += found.scene ? 1 : 0;
      total.seconds += found.seconds;
      total.bytes += voice.size;
      if (found.looped) skip(WHY.looped, voice.name, found.looped);
    }
  }
  return { fits, skipped: [...skipped].map(([why, { files, count }]) => ({ why, files, count })), ...total, resultBytes: total.seconds * RESULT_BYTES_PER_SECOND };
}

async function look(finder, file, detailOf) {
  if (file.size < HEAD_BYTES) return { why: WHY.notVoice };
  const start = await file.read(0, Math.min(FIRST_PART, file.size));
  const head = readHead(start);
  if (!head || head.size > file.size) return { why: WHY.notVoice };
  if (head.encrypted) return { why: WHY.encrypted };
  const table = readTable(head.size > start.length ? await file.read(0, head.size) : start);
  const found = await recognise(finder, table, file, detailOf);
  if (!found) return { why: WHY.notHere };
  const owner = streamOwner(table);
  const detail = await detailOf(found.bank);
  if (!!owner !== (detail.kind === 'scene')) return { why: WHY.notHere };
  return { alike: found.alike, ...await (owner ? lookScene(file, table, owner, found.bank) : lookLines(file, table, detail, found.bank)) };
}

async function lookScene(file, table, owner, bank) {
  const { offset, size } = owner.get(STREAM_FORMAT);
  const { channels } = readStreamFormat(await file.read(offset, size), table.little);
  const [{ codec, samples, rate }] = channels;
  if (!isPlayed(codec)) return { why: unsupported(codec) };
  const scene = bank.archive === SCENES;
  return { bank, scene, lines: 0, seconds: samples / rate * (scene ? 1 : channels.length) };
}

async function lookLines(file, table, detail, bank) {
  let first = null;
  let bytes = 0;
  let lines = 0;
  let looped = 0;
  for (const [ident, { format }] of detail.sounds) {
    const theirs = table.sounds.get(ident);
    if (!format || !theirs?.has(FORMAT)) continue;
    if (format.loop !== -1 || format.loopBegin || format.loopEnd) {
      ++looped;
      continue;
    }
    if (!first || theirs.get(DATA).offset < first.get(DATA).offset) first = theirs;
    bytes += theirs.get(DATA).size;
    ++lines;
  }
  if (!first) return { bank, lines, looped, seconds: 0 };
  const { offset, size } = first.get(FORMAT);
  const { codec, samples, rate } = readFormat(await file.read(offset, size), table.little);
  if (!isPlayed(codec)) return { why: unsupported(codec) };
  return { bank, lines, looped, seconds: bytes / (first.get(DATA).size / (samples / rate)) };
}
