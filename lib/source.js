import { DEFLATED, extract, extractHead, is7z, list7z, listZip, slice, STORED, Unsupported, within, zipData } from './archive.js';
import { isRpf, listRpf, looksLikeRpf } from './rpf.js';

const LOCKED = 'encrypted by the game: export it with OpenIV first';

const isVoice = (name) => name.toLowerCase().endsWith('.awc');
const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const voicesIn = (entries, inside) => entries.filter((entry) => isVoice(entry.name)).sort(byName).map((entry) => ({ name: entry.name, size: entry.size, inside, entry }));

export const isPack = (name) => isVoice(name) || isRpf(name);
export const flowOf = ({ inside }) => (inside?.method === DEFLATED ? inside.at : null);

async function listInside(outer, name, inside, base = 0) {
  const found = { voices: [], refused: [] };
  try {
    for (const entry of await listRpf(outer)) {
      const path = `${name}/${entry.name}`;
      const { place, size } = entry;
      if (!isPack(path)) continue;
      if (place.locked) {
        found.refused.push([path, LOCKED]);
      } else if (isVoice(path)) {
        found.voices.push({ name: path, size, inside, entry: { ...entry, place: { ...place, at: base + place.at } } });
      } else if (place.method === STORED) {
        const inner = await listInside(slice(outer, place.at, size), path, inside, base + place.at);
        found.voices.push(...inner.voices);
        found.refused.push(...inner.refused);
      } else {
        found.refused.push([path, 'an .rpf file packed inside another: unpack it with OpenIV first']);
      }
    }
  } catch (error) {
    if (!(error instanceof Unsupported)) throw error;
    found.refused.push([name, error.message]);
  }
  return found;
}

export const listRpfFile = (file, name) => listInside(file, name, null);

async function list7zFile(file, core, inside) {
  const entries = await list7z(file, core);
  const voices = voicesIn(entries, inside);
  if (!voices.length && entries.some((entry) => isRpf(entry.name))) throw new Unsupported('.rpf files packed as a .7z: unpack it with 7-Zip and choose the folder');
  return { voices, refused: [] };
}

export async function listArchive(file, name, core) {
  if (await looksLikeRpf(file)) return listRpfFile(file, name);
  if (await is7z(file)) return list7zFile(file, core, null);
  const entries = await listZip(file);
  if (!entries) throw new Unsupported('not a .zip, .7z or .rpf file, or only a part of one');
  const found = { voices: voicesIn(entries, null), refused: [] };
  for (const entry of entries.filter(({ name: path }) => isRpf(path)).sort(byName)) {
    const inner = await listInside(await within(file, entry.place), entry.name, entry.place);
    found.voices.push(...inner.voices);
    found.refused.push(...inner.refused);
  }
  const inner = entries.find((entry) => entry.name.toLowerCase().endsWith('.7z'));
  if (found.voices.length || found.refused.length || !inner) return found;
  if (inner.place.method) throw new Unsupported('a .7z file packed inside a .zip file: unpack the .zip first');
  return list7zFile(await zipData(file, inner.place), core, inner.place);
}

export function archived(file, voice, core) {
  const { inside, entry } = voice;
  let whole = null;
  return {
    size: entry.size,
    async read(at, length) {
      const outer = whole ? null : await within(file, inside);
      if (outer && flowOf(voice) === null && at + length < entry.size) return (await extractHead(outer, entry.place, core, at + length)).subarray(at);
      whole ??= await extract(outer, entry.place, core);
      return whole.subarray(at, at + length);
    },
  };
}
