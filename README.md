# gtav-voice-converter

Turns a voice pack made for GTA V on PC into two files for [gtav-nx](https://github.com/LoLrD/gtav-nx), which plays the
Xbox 360 version of the game. The voices are read from your own pack and nothing is uploaded.

**Open the page: <https://lolrd.github.io/gtav-voice-converter/>**

## The page

The [page](https://lolrd.github.io/gtav-voice-converter/) does everything in the browser: choose a voice pack, press Start,
save the two files. Tried in Chromium only. Work that was stopped goes on from the same place when you choose the same pack
again.

It can also run on your own computer. There is no build step:

```bash
node cli/serve.mjs
```

Then open `http://localhost:8931/`.

## Command line

Node.js 20 or newer:

```bash
node cli/convert.mjs VOICES OUTPUT_FOLDER
```

- `VOICES`: a folder with `.rpf` or `.awc` files, one `.rpf`, a `.zip` or a `.7z`. Nothing has to be unpacked first, except
  `.rpf` files inside a `.7z`. Installers are never run.
- `OUTPUT_FOLDER` gets `audio_misc.rpf.xmop`, `audio_cs.rpf.xmop` and `left.csv`, the list of what stays in the game's language.
- `--sfx GAME_SFX_FOLDER`: read your own `audio_misc.rpf` and `audio_cs.rpf` instead of the table. They are only read.
- `--table FILE`: use another table.
- `--leave LIST.csv`: leave these sounds as they are in the game.

Stopped halfway? Run the same command again: finished files are kept. The page and the command make the same files, byte for
byte.

Some packs are whole archives of the game, and a part of their lines is still in the game's own language. Converted again,
those only take space and lose quality. With your own `audio_misc.rpf` and `audio_cs.rpf` and `ffmpeg` they can be found and
left out:

```bash
node cli/same.mjs VOICES GAME_SFX_FOLDER LIST.csv
node cli/convert.mjs VOICES OUTPUT_FOLDER --leave LIST.csv
```

`same.mjs` compares the sound itself: a line goes on the list when it is the game's own line. A cutscene goes there only when
nothing in it was changed.

## The table of the game's files

The result depends on where each line is in the game's own files. `data/table-1.bin` keeps that as numbers: places, line
numbers, lengths and sample rates. There is no sound, text or any other part of the game in it.

A result made for one version of the game does nothing on another: gtav-nx checks the size and the first 64 KB of the archive
and plays the original voices if they differ. The page never asks for the game's files: it uses the first table of
`data/tables.json`. For another version use the command line with `--sfx` or `--table`. To add a table:

1. Run `node cli/table.mjs GAME_SFX_FOLDER data/table-NAME.bin`.
2. Run `node cli/tables.mjs`, which updates the list.

## What voice packs work

- Packs for GTA V on PC in any language that replace the game's own lines. Mods that play their own sounds do not work.
- `.rpf` archives or `.awc` files with the original numbers of the lines. An archive encrypted by the game is named and
  skipped: unpack it with OpenIV.
- Speech, cutscenes and the police radio. Radio stations, their news and adverts are not converted yet: they are in
  `audio_radio.rpf`, and the table does not have it.
- MP3, ADPCM and PCM sound inside.
- Lines that the Xbox 360 version does not have are skipped.

Copy the two files next to `audio_misc.rpf` and `audio_cs.rpf` in `sd:/switch/gtav-nx/data/game/sfx/` and keep the
originals. Delete the two files to get the original voices back. It needs gtav-nx 0.4.0 or newer.

## Building the WebAssembly part

`wasm/voice.wasm` is built by `core/build.sh` with LLVM's `clang` and `wasm-ld`, without Emscripten. `LLVM` sets the folder
of `clang`.

## License

GPL-3.0. Third-party parts: `NOTICES.md`.
