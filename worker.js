import { openCore } from './lib/core.js';
import { Finder, scanArchive } from './lib/game.js';
import { inspect } from './lib/inspect.js';
import { ARCHIVES, FIRST_ID, makeBank } from './lib/job.js';
import { archived, listArchive } from './lib/source.js';
import { openFolder, wrap } from './lib/store.js';
import { makeTable, openTable } from './lib/table.js';
import { overlayHead } from './lib/xmop.js';

const PROGRESS_EVERY = 100;
const state = {};

const core = async () => (state.core ??= openCore(await (await fetch(new URL('./wasm/voice.wasm', import.meta.url))).arrayBuffer()));

async function setTable(bytes) {
  state.archives = await openTable(bytes);
}

function told(id) {
  let last = 0;
  return (done, total) => {
    const now = performance.now();
    if (done < total && now - last < PROGRESS_EVERY) return;
    last = now;
    postMessage({ id, done, total });
  };
}

async function voicesOf({ files, archive }) {
  if (files) return { voices: files.map(({ name, file }) => ({ name, size: file.size, file })), open: (voice) => wrap(voice.file) };
  const inner = wrap(archive);
  const used = await core();
  const { base, size, entries } = await listArchive(inner, used);
  const voices = entries.map((entry) => ({ name: entry.name, size: entry.size, inside: { base, size }, entry }));
  return { voices, open: (voice) => archived(inner, voice.inside, voice.entry, used) };
}

const calls = {
  async look({ pack }, progress) {
    const { voices, open } = await voicesOf(pack);
    const banks = state.archives.flatMap((archive, a) => archive.banks.map((bank, b) => ({ ...bank, key: [a, b] })));
    const { fits, ...report } = await inspect(new Finder(banks), voices, open, progress);
    return { ...report, files: voices.length, jobs: fits.map(({ voice, bank }) => ({ voice, archive: bank.archive, key: bank.key })) };
  },

  async make({ job: { voice, key: [a, b] }, archive, folder, options }) {
    const file = voice.entry ? archived(wrap(archive), voice.inside, voice.entry, await core()) : wrap(voice.file);
    const { archive: name, detail } = state.archives[a].banks[b];
    const { blob, patches, ...rest } = await makeBank(await core(), file, null, { ...detail(), archive: name }, options);
    const target = await openFolder(folder);
    const part = partOf(voice.name);
    const texts = patches.map(([at, bytes]) => [at, Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')]);
    await target.put(`${part}.blob`, blob);
    await target.put(`${part}.json`, new TextEncoder().encode(JSON.stringify({ ...rest, patches: texts })));
    await target.mark(`${part}.ready`);
    return { sounds: rest.sounds.length };
  },

  async join({ jobs, folder }, progress) {
    const target = await openFolder(folder);
    const left = [];
    const results = [];
    let done = 0;
    for (const archive of state.archives) {
      const mine = jobs.filter((job) => job.archive === archive.name).map((job) => job.voice.name);
      const parts = [];
      for (const name of mine) parts.push(JSON.parse(new TextDecoder().decode(await target.bytes(`${partOf(name)}.json`))));
      parts.forEach((part, k) => left.push(...part.refused.map(([ident, why]) => [mine[k], ident.toString(16).padStart(8, '0'), why])));
      const patches = parts.flatMap((part) => part.patches.map(([at, text]) => [at, Uint8Array.from(text.match(/../g) ?? [], (pair) => parseInt(pair, 16))]));
      const sounds = parts.flatMap((part) => part.sounds);
      if (!sounds.length) continue;
      const head = overlayHead(archive, FIRST_ID[archive.name], sounds, patches, parts.flatMap((part) => part.moves));
      const name = `${archive.name}.xmop`;
      const writer = await target.writer(name);
      try {
        writer.write(head.bytes);
        for (const voice of mine) {
          writer.write(await target.bytes(`${partOf(voice)}.blob`));
          await target.remove(`${partOf(voice)}.ready`);
          await target.remove(`${partOf(voice)}.blob`);
          progress(++done, jobs.length);
        }
      } finally {
        results.push({ name, size: writer.close(), sounds: sounds.length });
      }
      if (results.at(-1).size !== head.size) throw new Error(`${name} came out ${results.at(-1).size} bytes, not ${head.size}`);
    }
    await target.put('results.json', new TextEncoder().encode(JSON.stringify({ results, left })));
    await target.mark('ready');
    for (const job of jobs) await target.remove(`${partOf(job.voice.name)}.json`);
    return { results, left };
  },

  async table({ files }, progress) {
    const wrapped = files.map(wrap);
    const total = files.reduce((sum, file) => sum + file.size, 0);
    const archives = [];
    let before = 0;
    for (const [k, name] of ARCHIVES.entries()) {
      archives.push(await scanArchive(name, wrapped[k], (done) => progress((before + done) / 2, total)));
      before += files[k].size;
    }
    if (archives.some((archive) => !archive.banks.length)) throw new Error('these are not the sound files of GTA V for the Xbox 360');
    const bytes = await makeTable(archives, wrapped, (done, all) => progress((1 + done / all) * total / 2, total));
    return { bytes };
  },
};

const partOf = (name) => name.replaceAll(/[\\/]/g, '~');

onmessage = async ({ data: { id, call, table, ...rest } }) => {
  try {
    if (table) await setTable(table);
    postMessage({ id, answer: call ? await calls[call](rest, told(id)) : null });
  } catch (error) {
    postMessage({ id, error: error.message, stack: error.stack });
  }
};
