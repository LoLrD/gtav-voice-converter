import { readFile, rename, writeFile } from 'node:fs/promises';
import { parentPort, workerData } from 'node:worker_threads';

import { openCore } from '../lib/core.js';
import { makeBank } from '../lib/job.js';
import { voiceOpener } from './files.mjs';

const core = await openCore(await readFile(new URL('../wasm/voice.wasm', import.meta.url)));
const { open, shared } = voiceOpener(core);

async function store(path, data) {
  await writeFile(`${path}.new`, data);
  await rename(`${path}.new`, path);
}

parentPort.on('message', async ({ name, voice, archive, bank, part, leave }) => {
  try {
    const file = await open(voice);
    const { blob, patches, ...rest } = await makeBank(core, file, archive && await shared(archive), bank, { ...workerData, leave });
    await file.close?.();
    await store(`${part}.blob`, blob);
    await store(`${part}.json`, JSON.stringify({ ...rest, patches: patches.map(([at, bytes]) => [at, Buffer.from(bytes).toString('base64')]) }));
    parentPort.postMessage({ name, sounds: rest.sounds.length });
  } catch (error) {
    parentPort.postMessage({ name, error: error.stack });
  }
});
