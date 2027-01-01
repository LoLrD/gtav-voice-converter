import { openCore } from './lib/core.js';
import { Finder } from './lib/game.js';
import { inspect } from './lib/inspect.js';
import { FIRST_ID, makeBank } from './lib/job.js';
import { isRpf } from './lib/rpf.js';
import { archived, flowOf, listArchive, listRpfFile } from './lib/source.js';
import { openFolder, wrap } from './lib/store.js';
import { openTable } from './lib/table.js';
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

const placed = ({ voices, refused }, file) => ({ voices: voices.map((voice) => ({ ...voice, file })), refused });

async function packOf({ files, archive }) {
  if (archive) return placed(await listArchive(wrap(archive), archive.name, await core()), archive);
  const found = { voices: [], refused: [] };
  for (const { name, file } of files) {
    const { voices, refused } = isRpf(name) ? placed(await listRpfFile(wrap(file), name), file) : { voices: [{ name, size: file.size, file }], refused: [] };
    found.voices.push(...voices);
    found.refused.push(...refused);
  }
  return found;
}

const openVoice = async (voice) => (voice.entry ? archived(wrap(voice.file), voice, await core()) : wrap(voice.file));

const calls = {
  async look({ pack }, progress) {
    const found = await packOf(pack);
    const banks = state.archives.flatMap((archive, a) => archive.banks.map((bank, b) => ({ ...bank, key: [a, b] })));
    const { fits, ...report } = await inspect(new Finder(banks), found, openVoice, (bank) => bank.detail(), progress);
    return { ...report, files: found.voices.length, jobs: fits.map(({ voice, bank }) => ({ voice, archive: bank.archive, key: bank.key, flow: flowOf(voice) })) };
  },

  async make({ job: { voice, key: [a, b] }, folder, options }) {
    const { archive: name, detail } = state.archives[a].banks[b];
    const { blob, patches, ...rest } = await makeBank(await core(), await openVoice(voice), null, { ...detail(), archive: name }, options);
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
