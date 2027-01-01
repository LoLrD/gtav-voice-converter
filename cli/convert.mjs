import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Worker } from 'node:worker_threads';

import { openCore } from '../lib/core.js';
import { bankDetail, Finder, scanArchive } from '../lib/game.js';
import { inspect, WHY } from '../lib/inspect.js';
import { ARCHIVES, FIRST_ID } from '../lib/job.js';
import { runPool } from '../lib/pool.js';
import { flowOf } from '../lib/source.js';
import { openTable } from '../lib/table.js';
import { overlayHead } from '../lib/xmop.js';
import { listPack, voiceOpener } from './files.mjs';

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    sfx: { type: 'string' },
    table: { type: 'string', default: fileURLToPath(new URL('../data/table-1.bin', import.meta.url)) },
    leave: { type: 'string' },
    hints: { type: 'string', default: fileURLToPath(new URL('../data/hints.json', import.meta.url)) },
    jobs: { type: 'string', default: String(availableParallelism()) },
    bitrate: { type: 'string', default: '48000' },
    seconds: { type: 'string', default: 'Infinity' },
  },
});
const [source, out] = positionals.map((path) => resolve(path));
if (!source || !out) {
  console.error('node cli/convert.mjs VOICES OUTPUT_FOLDER [--sfx GAME_SFX_FOLDER | --table FILE] [--leave LIST] [--jobs N] [--bitrate 48000] [--seconds N]');
  console.error('VOICES: a folder with .rpf or .awc files, an .rpf, a .zip or a .7z');
  process.exit(2);
}

const UNFINISHED = 3;
const deadline = performance.now() + Number(options.seconds) * 1000;
const bitrate = Number(options.bitrate);
const work = join(out, `work-${bitrate}`);
await mkdir(work, { recursive: true });
const partOf = (name) => join(work, name.replaceAll(/[\\/]/g, '~'));

const core = await openCore(await readFile(new URL('../wasm/voice.wasm', import.meta.url)));
const { open: openVoice, shared } = voiceOpener(core);
const gameFile = (name) => shared(resolve(options.sfx, name));
const archives = options.sfx ? await Promise.all(ARCHIVES.map(async (name) => scanArchive(name, await gameFile(name)))) : await openTable(await readFile(options.table));
const detailOf = async (bank) => bank.detail?.() ?? bankDetail(await gameFile(bank.archive), bank);
const pack = await listPack(source, core, shared);
const { fits, skipped } = await inspect(new Finder(archives.flatMap((archive) => archive.banks)), pack, openVoice, detailOf);
const voices = new Map(fits.map(({ voice }) => [voice.name, voice]));
const found = new Map(fits.map(({ voice, bank }) => [voice.name, bank]));
const left = skipped.filter(({ why }) => why !== WHY.looped).flatMap(({ why, files }) => files.map((name) => [name, '', why]));
const leave = options.leave ? await readLeave(options.leave) : new Map();

async function readLeave(path) {
  const list = new Map();
  for (const line of (await readFile(path, 'utf8')).trim().split('\n').slice(1)) {
    const [name, sound] = line.split(',');
    if (!list.has(name)) list.set(name, []);
    list.get(name).push(parseInt(sound, 16));
  }
  return list;
}

console.log(`voice files ${pack.voices.length}, for this game ${found.size}`);
for (const { why, files } of skipped) console.log(`${files.length} files: ${why}`);

const jobs = [...found.keys()].filter((name) => !['json', 'blob'].every((kind) => existsSync(`${partOf(name)}.${kind}`)));
console.log(`done before ${found.size - jobs.length}, to do ${jobs.length}`);
if (jobs.length) {
  const hints = JSON.parse(await readFile(options.hints, 'utf8'));
  const workers = Array.from({ length: Math.min(Number(options.jobs), jobs.length) }, () => new Worker(new URL('./worker.mjs', import.meta.url), { workerData: { bitrate, hints } }));
  let unfinished = 0;
  await runPool(jobs, workers, async (worker, name) => {
    if (performance.now() > deadline) {
      ++unfinished;
      return;
    }
    const bank = found.get(name);
    worker.postMessage({
      name, voice: voices.get(name), archive: options.sfx && resolve(options.sfx, bank.archive), bank: bank.detail?.() ?? bank, part: partOf(name), leave: leave.get(name),
    });
    const [answer] = await once(worker, 'message');
    if (answer.error) throw new Error(`${name}: ${answer.error}`);
  }, (name) => flowOf(voices.get(name)));
  await Promise.all(workers.map((worker) => worker.terminate()));
  if (unfinished) {
    console.log(`${unfinished} left`);
    process.exit(UNFINISHED);
  }
}

for (const archive of archives) {
  const mine = [...found].filter(([, bank]) => bank.archive === archive.name).map(([name]) => name);
  const parts = await Promise.all(mine.map(async (name) => JSON.parse(await readFile(`${partOf(name)}.json`, 'utf8'))));
  parts.forEach((part, k) => left.push(...part.refused.map(([ident, why]) => [mine[k], ident.toString(16).padStart(8, '0'), why])));
  const patches = parts.flatMap((part) => part.patches.map(([at, text]) => [at, Buffer.from(text, 'base64')]));
  const sounds = parts.flatMap((part) => part.sounds);
  if (!sounds.length) continue;
  const head = overlayHead(archive, FIRST_ID[archive.name], sounds, patches, parts.flatMap((part) => part.moves));
  const target = join(out, `${archive.name}.xmop`);
  const file = await open(`${target}.new`, 'w');
  await file.write(head.bytes);
  for (const name of mine) {
    await file.write(await readFile(`${partOf(name)}.blob`));
    await rm(`${partOf(name)}.blob`);
  }
  const { size } = await file.stat();
  await file.close();
  if (size !== head.size) throw new Error(`${target}: ${size} bytes, ${head.size} expected`);
  await rename(`${target}.new`, target);
  console.log(`${archive.name}.xmop: ${size} bytes, ${sounds.length} sounds, ${head.segments} segments`);
}
await writeFile(join(out, 'left.csv'), ['file,sound,why', ...left.map((row) => row.join(','))].join('\n') + '\n');
await rm(work, { recursive: true });
process.exit(0);
