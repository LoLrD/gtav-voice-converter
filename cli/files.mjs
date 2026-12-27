import { open, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';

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

export async function listVoices(folder) {
  const names = [];
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && entry.name.toLowerCase().endsWith('.awc')) names.push(relative(folder, join(entry.parentPath ?? entry.path, entry.name)));
  }
  return names.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
