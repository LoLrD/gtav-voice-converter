import { readdir, readFile, writeFile } from 'node:fs/promises';

import { openTable } from '../lib/table.js';

const folder = new URL('../data/', import.meta.url);
const list = new URL('tables.json', folder);

const known = JSON.parse(await readFile(list, 'utf8')).map(({ file }) => file);
const present = (await readdir(folder)).filter((name) => /^table-.*\.bin$/.test(name)).sort();
const names = [...known.filter((name) => present.includes(name)), ...present.filter((name) => !known.includes(name))];
const tables = [];
for (const file of names) {
  const archives = await openTable(new Uint8Array(await readFile(new URL(file, folder))));
  tables.push({ file, archives: archives.map(({ name, size, hash }) => ({ name, size, hash: hash.toString(16) })) });
}
await writeFile(list, `${JSON.stringify(tables, null, 2)}\n`);
console.log(tables.map(({ file, archives }) => `${file}: ${archives.map(({ name, size }) => `${name} ${size}`).join(', ')}`).join('\n'));
