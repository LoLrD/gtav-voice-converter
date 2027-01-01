import { open, readdir, stat } from 'node:fs/promises';
import { basename, join, relative } from 'node:path';

import { isRpf } from '../lib/rpf.js';
import { archived, isPack, listArchive, listRpfFile } from '../lib/source.js';

export async function openFile(path) {
  const handle = await open(path);
  const { size } = await handle.stat();
  return {
    key: path,
    size,
    async read(at, length) {
      const bytes = new Uint8Array(length);
      let have = 0;
      while (have < length) {
        const { bytesRead } = await handle.read(bytes, have, length - have, at + have);
        if (!bytesRead) throw new Error(`${path}: cut short`);
        have += bytesRead;
      }
      return bytes;
    },
    close: () => handle.close(),
  };
}

async function listFolder(folder) {
  const names = [];
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && isPack(entry.name)) names.push(relative(folder, join(entry.parentPath ?? entry.path, entry.name)));
  }
  return names.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

const placed = ({ voices, refused }, path) => ({ voices: voices.map((voice) => ({ ...voice, path })), refused });

export async function listPack(path, core, shared) {
  if (!(await stat(path)).isDirectory()) return placed(await listArchive(await shared(path), basename(path), core), path);
  const found = { voices: [], refused: [] };
  for (const name of await listFolder(path)) {
    const full = join(path, name);
    const { voices, refused } = isRpf(name)
      ? placed(await listRpfFile(await shared(full), name), full)
      : { voices: [{ name, size: (await stat(full)).size, path: full }], refused: [] };
    found.voices.push(...voices);
    found.refused.push(...refused);
  }
  return found;
}

export function voiceOpener(core) {
  const files = new Map();
  const shared = (path) => {
    if (!files.has(path)) files.set(path, openFile(path));
    return files.get(path);
  };
  return {
    shared,
    open: async (voice) => (voice.entry ? archived(await shared(voice.path), voice, core) : openFile(voice.path)),
  };
}
