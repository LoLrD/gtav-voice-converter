import { WHY } from './lib/inspect.js';
import { ARCHIVES } from './lib/job.js';
import { runPool } from './lib/pool.js';
import { deleteFolder, listFolders, openFolder } from './lib/store.js';
import { fnv1a, HASHED } from './lib/xmop.js';

const VERSION = 1;
const BITRATE = 48000;
const MOST_WORKERS = 8;
const SPACE_SHARE = 2;
const STARTS = 4;
const START_AGAIN = 500;
const HINTS = 'data/hints.json';

const $ = (id) => document.getElementById(id);
const count = (value) => value.toLocaleString('en-US');
const plural = (value, one, many = `${one}s`) => `${count(value)} ${value === 1 ? one : many}`;
const gigabytes = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : `${Math.max(bytes / 1e6, 0.1).toFixed(bytes < 1e7 ? 1 : 0)} MB`);
const element = (tag, props = {}, ...children) => {
  const made = Object.assign(document.createElement(tag), props);
  made.append(...children);
  return made;
};

class Helper {
  constructor(table) {
    this.waiting = new Map();
    this.next = 0;
    this.ready = this.begin(table, STARTS);
    this.ready.catch(() => {});
  }

  async begin(table, tries) {
    this.worker = new Worker('worker.js', { type: 'module' });
    this.worker.onmessage = ({ data }) => this.heard(data);
    this.worker.onerror = (event) => this.failed(new Error(event.message || 'a part of the page did not load, check the connection and try again'));
    try {
      await this.send({ table });
    } catch (error) {
      this.worker.terminate();
      if (tries === 1) throw error;
      await new Promise((resolve) => { setTimeout(resolve, START_AGAIN); });
      await this.begin(table, tries - 1);
    }
  }

  heard({ id, answer, error, done, total }) {
    const wait = this.waiting.get(id);
    if (total !== undefined) {
      wait.progress(done, total);
      return;
    }
    this.waiting.delete(id);
    if (error !== undefined) wait.reject(new Error(error));
    else wait.resolve(answer);
  }

  failed(error) {
    for (const wait of this.waiting.values()) wait.reject(error);
    this.waiting.clear();
  }

  send(message, progress = () => {}) {
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject, progress });
      this.worker.postMessage({ id, ...message });
    });
  }

  async call(call, message, progress) {
    await this.ready;
    return this.send({ call, ...message }, progress);
  }

  close() {
    this.worker.terminate();
  }
}

const state = { tables: null, table: null, tableHash: null, pack: null, report: null, folder: null, running: false, paused: false, wake: null };

async function loadTable(file) {
  const bytes = new Uint8Array(await (await fetch(`data/${file}`)).arrayBuffer());
  setTable(bytes);
}

function setTable(bytes) {
  state.table = bytes;
  state.tableHash = fnv1a(bytes.subarray(0, HASHED)).toString(16);
}

async function open() {
  state.tables = await (await fetch('data/tables.json')).json();
  await loadTable(state.tables[0].file);
  showVersion(state.tables[0].archives);
}

function showVersion(archives) {
  $('version').replaceChildren(' where ', ...archives.flatMap(({ name, size }, k) => [k ? ' and ' : '', element('code', { textContent: name }), ` is ${count(size)} bytes`]));
}

const opened = open();
opened.catch(() => trouble(new Error('the page did not load whole, reload it')));

function trouble(error) {
  $('trouble').hidden = !error;
  $('trouble').textContent = error ? `Stopped: ${error.message}.` : '';
}

async function choosePack(pack) {
  if (state.running) return;
  state.pack = pack;
  state.report = null;
  trouble(null);
  $('step-save').hidden = true;
  $('start').hidden = false;
  $('start').disabled = true;
  $('make-note').textContent = 'Looking through the voice pack…';
  await lookThrough();
}

async function lookThrough() {
  const box = $('report');
  const note = element('p', { className: 'numbers', textContent: 'Reading the list of files…' });
  box.hidden = false;
  box.replaceChildren(note);
  await opened;
  const helper = new Helper(state.table);
  try {
    state.report = await helper.call('look', { pack: state.pack }, (done, total) => { note.textContent = `Looking through file ${count(done)} of ${count(total)}…`; });
    showReport();
    await prepare();
  } catch (error) {
    box.replaceChildren(element('p', { className: 'trouble', textContent: `This pack cannot be read: ${error.message}.` }));
    $('make-note').textContent = 'Choose another voice pack.';
  } finally {
    helper.close();
  }
}

function showReport() {
  const { lines, scenes, resultBytes, skipped, jobs, files } = state.report;
  const box = $('report');
  if (!jobs.length) {
    const why = files ? 'None of its files can be used:' : 'There are no .awc files in it. If the pack is in .rpf files, unpack them first.';
    box.replaceChildren(element('p', { className: 'trouble', textContent: `This pack does not fit. ${why}` }), ...(skipped.length ? [skippedTable(skipped)] : []));
    return;
  }
  const facts = element('dl', { className: 'facts' });
  for (const [name, value] of [['Lines that fit', count(lines)], ['Cutscenes that fit', count(scenes)], ['Size of the result, about', gigabytes(resultBytes)]]) {
    facts.append(element('div', {}, element('dt', { textContent: name }), element('dd', { textContent: value })));
  }
  box.replaceChildren(element('p', { className: 'good', textContent: `This pack fits: ${state.pack.name}` }), facts);
  if (skipped.length) box.append(element('p', { textContent: 'What will be left out:' }), skippedTable(skipped));
  box.append(element('p', { className: 'hint', textContent: 'Lines the authors of the pack did not voice cannot be told apart. They sound the way they do in the pack. A line can also turn out too long: the list at the end names those.' }));
}

function skippedTable(skipped) {
  const table = element('table', {}, element('tr', {}, element('th', { textContent: 'Why' }), element('th', { textContent: 'How many' })));
  for (const { why, files, count: many } of skipped) {
    const names = files.slice(0, 4).map((name) => name.split(/[\\/]/).at(-1)).join(', ');
    table.append(element('tr', {}, element('td', {}, why, element('div', { className: 'hint', textContent: files.length > 4 ? `${names} and ${plural(files.length - 4, 'more file')}` : names })), element('td', { textContent: count(many) })));
  }
  return table;
}

async function prepare() {
  const { jobs, resultBytes } = state.report;
  if (!jobs.length) {
    $('make-note').textContent = 'Choose another voice pack.';
    return;
  }
  state.folder = `${fnv1a(new TextEncoder().encode(JSON.stringify([VERSION, BITRATE, state.tableHash, state.pack.mark]))).toString(16)}`;
  const folder = await openFolder(state.folder);
  const names = new Set(await folder.files());
  if (names.has('ready')) {
    const { results, left } = JSON.parse(new TextDecoder().decode(await folder.bytes('results.json')));
    showResults(results, left);
    $('make-note').textContent = 'This pack is already converted. The result is below.';
    return;
  }
  state.left = jobs.filter(({ voice }) => !names.has(`${partOf(voice.name)}.ready`));
  const before = jobs.length - state.left.length;
  const { quota, usage } = await navigator.storage.estimate();
  const free = quota - usage;
  const needed = resultBytes * SPACE_SHARE;
  const notes = [before ? `${count(before)} of ${plural(jobs.length, 'file')} were done before, the rest goes on from there.` : `${plural(jobs.length, 'file')} to convert. You can close the page and go on later with the same pack.`];
  if (free < needed) notes.push(`The browser gives this page ${gigabytes(free)} of disk space, and about ${gigabytes(needed)} are needed.`);
  $('make-note').textContent = notes.join(' ');
  $('start').textContent = before ? 'Go on' : 'Start';
  $('start').hidden = false;
  $('start').disabled = false;
}

const partOf = (name) => name.replaceAll(/[\\/]/g, '~');

async function keepAwake() {
  state.wake = await navigator.wakeLock?.request('screen').catch(() => null);
}

async function start() {
  if (state.running) return;
  Object.assign(state, { running: true, paused: false });
  trouble(null);
  $('start').disabled = true;
  $('pause').hidden = false;
  $('pause').textContent = 'Pause';
  $('work').hidden = false;
  const options = { bitrate: BITRATE, hints: await (await fetch(HINTS)).json() };
  const size = Math.max(1, Math.min(MOST_WORKERS, navigator.hardwareConcurrency - 1, navigator.deviceMemory ?? MOST_WORKERS, state.left.length));
  const helpers = [];
  await navigator.storage.persist?.();
  await keepAwake();
  const { jobs } = state.report;
  const whole = jobs.reduce((sum, { voice }) => sum + voice.size, 0);
  let done = whole - state.left.reduce((sum, { voice }) => sum + voice.size, 0);
  const begin = { at: performance.now(), done };
  const show = () => {
    $('bar').value = done / whole;
    const spent = (performance.now() - begin.at) / 1000;
    const rest = done > begin.done && spent > 5 ? spent / (done - begin.done) * (whole - done) : null;
    $('work-note').textContent = `${Math.floor(done / whole * 100)}% done${rest === null ? '' : `, ${timeLeft(rest)} left`}`;
  };
  show();
  try {
    while (helpers.length < size) {
      helpers.push(new Helper(state.table));
      await helpers.at(-1).ready;
    }
    await runPool([...state.left].sort((a, b) => b.voice.size - a.voice.size), helpers, async (helper, job) => {
      if (state.paused) return;
      await helper.call('make', { job, archive: state.pack.archive, folder: state.folder, options });
      done += job.voice.size;
      show();
    });
    if (!state.paused) await join(helpers[0]);
  } catch (error) {
    trouble(error);
  } finally {
    helpers.forEach((helper) => helper.close());
    await state.wake?.release();
    state.running = false;
    $('pause').hidden = true;
    if ($('step-save').hidden) await prepare();
    else $('work').hidden = true;
  }
}

async function join(helper) {
  $('pause').hidden = true;
  const { results, left } = await helper.call('join', { jobs: state.report.jobs, folder: state.folder }, (done, total) => {
    $('bar').value = done / total;
    $('work-note').textContent = `Putting the result together: ${Math.floor(done / total * 100)}%`;
  });
  showResults(results, left);
  $('make-note').textContent = 'Done.';
}

function timeLeft(seconds) {
  if (seconds < 60) return 'less than a minute';
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `about ${plural(minutes, 'minute')}` : `about ${plural(Math.floor(minutes / 60), 'hour')} ${plural(minutes % 60, 'minute')}`;
}

function showResults(results, left) {
  state.leftList = left;
  const one = results.length === 1;
  $('save-title').textContent = one ? 'Save the file' : 'Save the two files';
  $('how-copy').textContent = one ? 'Copy the file' : 'Copy both files';
  $('how-new').textContent = one ? 'The new one holds only the voices.' : 'The new ones hold only the voices.';
  $('how-back').textContent = one ? 'delete the new file' : 'delete the two new files';
  $('start').hidden = true;
  $('results').replaceChildren(...results.map(({ name, size, sounds }) => {
    const button = element('button', { type: 'button', textContent: 'Save' });
    button.onclick = () => save(button, name);
    return element('div', { className: 'saved' }, element('div', {}, element('b', { textContent: name }), element('br'), element('span', { textContent: `${gigabytes(size)}, ${plural(sounds, 'sound')}` })), button);
  }));
  $('step-save').hidden = false;
}

async function save(button, name) {
  const file = await (await openFolder(state.folder)).file(name);
  if (!window.showSaveFilePicker) {
    download(file, name);
    return;
  }
  let target;
  try {
    target = await window.showSaveFilePicker({ suggestedName: name });
  } catch (error) {
    if (error.name === 'AbortError') return;
    throw error;
  }
  button.disabled = true;
  button.textContent = 'Saving…';
  await file.stream().pipeTo(await target.createWritable());
  button.textContent = 'Saved';
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  element('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function checkGame(files) {
  const box = $('game-result');
  box.hidden = false;
  const mine = ARCHIVES.map((name) => files.find((file) => file.name.toLowerCase() === name));
  if (mine.some((file) => !file)) {
    box.replaceChildren(element('p', { className: 'warn', textContent: 'Pick both files at once: audio_misc.rpf and audio_cs.rpf.' }));
    return;
  }
  await opened;
  const marks = await Promise.all(mine.map(async (file) => ({ size: file.size, hash: fnv1a(new Uint8Array(await file.slice(0, HASHED).arrayBuffer())).toString(16) })));
  const known = state.tables.find((table) => table.archives.every((archive, k) => archive.size === marks[k].size && archive.hash === marks[k].hash));
  if (known) {
    await loadTable(known.file);
    showVersion(known.archives);
    box.replaceChildren(element('p', { className: 'good', textContent: 'Your game files are the version we know. The result will work with them.' }));
    if (state.report) await lookThrough();
    return;
  }
  const button = element('button', { type: 'button', textContent: 'Use my game files' });
  button.onclick = () => makeOwnTable(mine);
  box.replaceChildren(element('p', { className: 'warn', textContent: 'Your game files are another version.' }), element('p', { textContent: 'The page can read them and make the result for your version. It takes about a minute, and the files stay on your computer.' }), element('div', { className: 'buttons' }, button));
}

async function makeOwnTable(files) {
  if (state.running) return;
  const box = $('game-result');
  const note = element('p', { className: 'numbers', textContent: 'Reading your game files…' });
  box.replaceChildren(note);
  const helper = new Helper(null);
  try {
    const { bytes } = await helper.call('table', { files }, (done, total) => { note.textContent = `Reading your game files: ${Math.floor(done / total * 100)}%`; });
    setTable(bytes);
    showVersion(files.map(({ size }, k) => ({ name: ARCHIVES[k], size })));
    const button = element('button', { type: 'button', className: 'plain', textContent: 'Save the table for this version' });
    button.onclick = () => download(new Blob([bytes]), `table-${state.tableHash}.bin`);
    box.replaceChildren(element('p', { className: 'good', textContent: 'Done. The result will be made for your version.' }), element('p', { textContent: 'You can help other players with the same version: save the table and send it to the project. It holds only numbers, no sound.' }), element('div', { className: 'buttons' }, button));
    if (state.pack) await lookThrough();
  } catch (error) {
    box.replaceChildren(element('p', { className: 'trouble', textContent: `Your game files cannot be read: ${error.message}.` }));
  } finally {
    helper.close();
  }
}

const markOf = (files) => files.map(({ name, file }) => [name, file.size, file.lastModified]);

function packFromFiles(list) {
  const voices = list.filter(({ name }) => name.toLowerCase().endsWith('.awc')).sort((a, b) => (a.name < b.name ? -1 : 1));
  return { name: `${plural(voices.length, '.awc file')}`, files: voices, mark: markOf(voices) };
}

const packFromArchive = (file) => ({ name: file.name, archive: file, mark: [file.name, file.size, file.lastModified] });

async function filesIn(entry, path = '') {
  if (entry.isFile) return [{ name: path + entry.name, file: await new Promise((resolve, reject) => { entry.file(resolve, reject); }) }];
  const reader = entry.createReader();
  const found = [];
  for (;;) {
    const part = await new Promise((resolve, reject) => { reader.readEntries(resolve, reject); });
    if (!part.length) return found;
    for (const inner of part) found.push(...await filesIn(inner, `${path}${entry.name}/`));
  }
}

$('pick-archive').onclick = () => $('archive').click();
$('pick-folder').onclick = () => $('folder').click();
$('pick-game').onclick = () => $('game').click();
$('archive').onchange = ({ target }) => target.files[0] && choosePack(packFromArchive(target.files[0]));
$('folder').onchange = ({ target }) => choosePack(packFromFiles([...target.files].map((file) => ({ name: file.webkitRelativePath || file.name, file }))));
$('game').onchange = ({ target }) => checkGame([...target.files]);
$('start').onclick = start;
$('pause').onclick = () => {
  state.paused = true;
  $('pause').textContent = 'Finishing the files in work…';
};
$('save-left').onclick = () => {
  const whole = state.report.skipped.filter(({ why }) => why !== WHY.looped).flatMap(({ why, files }) => files.map((name) => [name, '', why]));
  const rows = [...whole, ...state.leftList].map((row) => row.join(','));
  download(new Blob([['file,sound,why', ...rows].join('\n'), '\n']), 'left.csv');
};
$('clean').onclick = async () => {
  for (const name of await listFolders()) await deleteFolder(name);
  $('step-save').hidden = true;
  if (state.report) await prepare();
};

$('drop').ondragover = (event) => {
  event.preventDefault();
  $('drop').classList.add('over');
};
$('drop').ondragleave = () => $('drop').classList.remove('over');
$('drop').ondrop = async (event) => {
  event.preventDefault();
  $('drop').classList.remove('over');
  const entries = [...event.dataTransfer.items].map((item) => item.webkitGetAsEntry()).filter(Boolean);
  if (entries.length === 1 && entries[0].isFile && !entries[0].name.toLowerCase().endsWith('.awc')) {
    const [{ file }] = await filesIn(entries[0]);
    await choosePack(packFromArchive(file));
    return;
  }
  await choosePack(packFromFiles((await Promise.all(entries.map((entry) => filesIn(entry)))).flat()));
};
