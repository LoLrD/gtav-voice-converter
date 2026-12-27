import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { scanArchive } from '../lib/game.js';
import { ARCHIVES } from '../lib/job.js';
import { makeTable } from '../lib/table.js';
import { openFile } from './files.mjs';

const [sfx, out] = process.argv.slice(2);
if (!out) {
  console.error('node cli/table.mjs GAME_SFX_FOLDER TABLE_FILE');
  process.exit(2);
}

const files = await Promise.all(ARCHIVES.map((name) => openFile(join(sfx, name))));
const archives = [];
for (const [k, name] of ARCHIVES.entries()) archives.push(await scanArchive(name, files[k]));
const table = await makeTable(archives, files);
await writeFile(out, table);
await Promise.all(files.map((file) => file.close()));
console.log(`${out}: ${table.length} bytes, ${archives.map(({ name, banks }) => `${name} ${banks.length} files`).join(', ')}`);
