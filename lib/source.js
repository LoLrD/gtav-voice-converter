import { extract, extractHead, is7z, list7z, listZip, slice, Unsupported, zipData } from './archive.js';

const isVoice = (name) => name.toLowerCase().endsWith('.awc');
const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

export async function listArchive(file, core) {
  if (await is7z(file)) return { base: 0, size: file.size, entries: (await list7z(file, core)).filter((entry) => isVoice(entry.name)).sort(byName) };
  const entries = await listZip(file);
  if (!entries) throw new Unsupported('not a .zip or .7z file, or only a part of one');
  const voices = entries.filter((entry) => isVoice(entry.name)).sort(byName);
  const inner = entries.find((entry) => entry.name.toLowerCase().endsWith('.7z'));
  if (voices.length || !inner) return { base: 0, size: file.size, entries: voices };
  if (inner.place.method) throw new Unsupported('a .7z file packed inside a .zip file: unpack the .zip first');
  const data = await zipData(file, inner.place);
  const list = await list7z(data, core);
  return { base: data.start, size: data.size, entries: list.filter((entry) => isVoice(entry.name)).sort(byName) };
}

export function archived(file, { base, size }, entry, core) {
  const inside = base ? slice(file, base, size) : file;
  let whole = null;
  return {
    size: entry.size,
    async read(at, length) {
      if (!whole && at + length < entry.size) return (await extractHead(inside, entry.place, core, at + length)).subarray(at);
      whole ??= await extract(inside, entry.place, core);
      return whole.subarray(at, at + length);
    },
  };
}
