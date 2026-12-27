# gtav-voice-converter

Turns a voice pack made for GTA V on PC into two files for [gtav-nx](https://github.com/LoLrD/gtav-nx), which plays the
Xbox 360 version of the game. The voices are read from your own pack and nothing is uploaded.

## Command line

Node.js 20 or newer:

```bash
node cli/convert.mjs VOICES OUTPUT_FOLDER --sfx GAME_SFX_FOLDER
```

- `VOICES`: a folder with `.awc` files, a `.zip` or a `.7z`. Installers are never run.
- `GAME_SFX_FOLDER`: the folder with your own `audio_misc.rpf` and `audio_cs.rpf`. They are only read.
- `OUTPUT_FOLDER` gets `audio_misc.rpf.xmop`, `audio_cs.rpf.xmop` and `left.csv`, the list of what stays in the game's language.

Stopped halfway? Run the same command again: finished files are kept.

## What voice packs work

- Packs for GTA V on PC in any language that replace the game's own lines. Mods that play their own sounds do not work.
- `.awc` files with the original numbers of the lines. Unpack `.rpf` files first.
- MP3, ADPCM and PCM sound inside.
- Lines that the Xbox 360 version does not have are skipped.

Copy the two files next to `audio_misc.rpf` and `audio_cs.rpf` in `sd:/switch/gtav-nx/data/game/sfx/` and keep the
originals. Delete the two files to get the original voices back. It needs a gtav-nx newer than 0.3.0.

## Building the WebAssembly part

`wasm/voice.wasm` is built by `core/build.sh` with LLVM's `clang` and `wasm-ld`, without Emscripten. `LLVM` sets the folder
of `clang`.

## License

GPL-3.0. Third-party parts: `NOTICES.md`.
