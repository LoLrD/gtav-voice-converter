import { readTable } from './awc.js';
import { bankDetail } from './game.js';
import { makeLines, makeScene } from './make.js';
import { PackBank } from './voice.js';

export const SCENES = 'audio_cs.rpf';
export const ARCHIVES = ['audio_misc.rpf', SCENES];
export const FIRST_ID = { 'audio_misc.rpf': 0x47000000, [SCENES]: 0x48000000 };

export async function makeBank(core, voiceFile, gameFile, bank, { bitrate, hints, leave = [] }) {
  const bytes = await voiceFile.read(0, voiceFile.size);
  const pack = new PackBank(bytes, readTable(bytes));
  const detail = bank.kind ? bank : await bankDetail(gameFile, bank);
  if (!!pack.stream !== (detail.kind === 'scene')) throw new Error('the voice file and the game file are of different kinds');
  const kept = new Set(leave);
  return detail.kind === 'scene' ? makeScene(core, pack, detail, bitrate, hints, bank.archive !== SCENES, kept) : makeLines(core, pack, detail, bitrate, kept);
}
