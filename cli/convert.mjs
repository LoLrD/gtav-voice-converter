import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Worker } from 'node:worker_threads';

import { openCore } from '../lib/core.js';
import { Finder, scanArchive } from '../lib/game.js';
import { ARCHIVES, FIRST_ID, look } from '../lib/job.js';
import { runPool } from '../lib/pool.js';
import { archived, listArchive } from '../lib/source.js';
import { openTable } from '../lib/table.js';
import { overlayHead } from '../lib/xmop.js';
import { listVoices, openFile } from './files.mjs';

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    sfx: { type: 'string' },
    table: { type: 'string', default: fileURLToPath(new URL('../data/table-1.bin', import.meta.url)) },
    hints: { type: 'string', default: fileURLToPath(new URL('../data/hints.json', import.meta.url)) },
    jobs: { type: 'string', default: String(availableParallelism()) },
    bitrate: { type: 'string', default: '48000' },
    seconds: { type: 'string', default: 'Infinity' },
  },
});
const [pack, out] = positionals.map((path) => resolve(path));
if (!pack || !out) {
  console.error('node cli/convert.mjs VOICES OUTPUT_FOLDER [--sfx GAME_SFX_FOLDER | --table FILE] [--jobs N] [--bitrate 48000] [--seconds N]');
  console.error('VOICES: a folder with .awc files, a .zip or a .7z');
  process.exit(2);
}

const UNFINISHED = 3;
const deadline = performance.now() + Number(options.seconds) * 1000;
const bitrate = Number(options.bitrate);
const work = join(out, `work-${bitrate}`);
await mkdir(work, { recursive: true });
const partOf = (name) => join(work, name.replaceAll(/[\\/]/g, '~'));

const archives = options.sfx ? await scanAll(options.sfx) : await openTable(await readFile(options.table));
const finder = new Finder(archives.flatMap((archive) => archive.banks));
const core = await openCore(await readFile(new URL('../wasm/voice.wasm', import.meta.url)));
const voices = await listPack(pack);
const found = new Map();
const left = [];
for (const [name, voice] of voices) {
  const file = voice.entry ? archived(voice.file, voice.inside, voice.entry, core) : await openFile(voice.path);
  const { bank, why } = await look(finder, file);
  await file.close?.();
  if (why) left.push([name, '', why]);
  else found.set(name, bank);
}

async function scanAll(folder) {
  const scanned = [];
  for (const name of ARCHIVES) {
    const file = await openFile(join(folder, name));
    scanned.push(await scanArchive(name, file));
    await file.close();
  }
  return scanned;
}

async function listPack(path) {
  if ((await stat(path)).isDirectory()) return new Map((await listVoices(path)).map((name) => [name, { path: join(path, name) }]));
  const file = await openFile(path);
  const { base, size, entries } = await listArchive(file, core);
  return new Map(entries.map((entry) => [entry.name, { path, file, inside: { base, size }, entry }]));
}

console.log(`voice files ${voices.size}, for this game ${found.size}`);

const taken = new Map();
for (const [name, bank] of found) {
  if (taken.has(bank)) throw new Error(`${name} and ${taken.get(bank)} replace the same game file`);
  taken.set(bank, name);
}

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
    const { path, inside, entry } = voices.get(name);
    worker.postMessage({ name, voice: { path, inside, entry }, archive: options.sfx && resolve(options.sfx, bank.archive), bank: bank.detail?.() ?? bank, part: partOf(name) });
    const [answer] = await once(worker, 'message');
    if (answer.error) throw new Error(`${name}: ${answer.error}`);
  });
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
