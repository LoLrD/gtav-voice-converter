import { deepStrictEqual } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { openFile } from '../cli/files.mjs';
import { bankDetail, scanArchive } from '../lib/game.js';
import { openTable } from '../lib/table.js';

const [sfx] = process.argv.slice(2);
const started = performance.now();
const archives = await openTable(await readFile(new URL('../data/table-1.bin', import.meta.url)));
console.log(`opened in ${(performance.now() - started).toFixed(0)} ms`);
for (const archive of archives) {
  const file = await openFile(join(sfx, archive.name));
  const scanned = await scanArchive(archive.name, file);
  deepStrictEqual([archive.size, archive.hash, archive.banks.length], [scanned.size, scanned.hash, scanned.banks.length]);
  for (const [k, bank] of scanned.banks.entries()) {
    const wanted = await bankDetail(file, bank);
    if (wanted.kind === 'scene') wanted.channels = wanted.channels.map(({ ident, rate, blocks }) => ({ ident, rate, blocks: blocks.map(({ offset, start, counts }) => ({ offset, start, counts })) }));
    else for (const sound of wanted.sounds.values()) delete sound.format?.peak;
    deepStrictEqual(archive.banks[k].idents.toSorted(), bank.idents.toSorted());
    deepStrictEqual(archive.banks[k].detail(), wanted);
  }
  await file.close();
  console.log(`${archive.name}: ${scanned.banks.length} files, the table is the same`);
}
