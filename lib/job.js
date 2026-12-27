import { identsOf, readHead, readTable } from './awc.js';
import { bankDetail } from './game.js';
import { makeLines, makeScene } from './make.js';
import { PackBank } from './voice.js';

export const SCENES = 'audio_cs.rpf';
export const ARCHIVES = ['audio_misc.rpf', SCENES];
export const FIRST_ID = { 'audio_misc.rpf': 0x47000000, [SCENES]: 0x48000000 };
const LEAST_ALIKE = 0.3;

export async function look(finder, file) {
  const head = file.size >= 16 ? readHead(await file.read(0, 16)) : null;
  if (!head) return { why: 'not an AWC file' };
  if (head.encrypted) return { why: 'encrypted by the game: export it with OpenIV first' };
  if (head.size > file.size) return { why: 'cut short' };
  const best = finder.find(identsOf(readTable(await file.read(0, head.size))));
  if (!best || best.alike < LEAST_ALIKE) return { why: 'not in the Xbox 360 game' };
  return { bank: best.bank, alike: best.alike };
}

export async function makeBank(core, voiceFile, gameFile, bank, { bitrate, hints }) {
  const bytes = await voiceFile.read(0, voiceFile.size);
  const pack = new PackBank(bytes, readTable(bytes));
  const detail = bank.kind ? bank : await bankDetail(gameFile, bank);
  if (!!pack.stream !== (detail.kind === 'scene')) throw new Error('the voice file and the game file are of different kinds');
  return detail.kind === 'scene' ? makeScene(core, pack, detail, bitrate, hints, bank.archive !== SCENES) : makeLines(core, pack, detail, bitrate);
}
