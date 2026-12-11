# Elditron

A save manager for the Elden Ring [Seamless Co-op](https://github.com/LukeYui/EldenRingSeamlessCoopRelease) mod on Linux.

The game allows ten characters per save. Elditron keeps as many saves as you like, called scrolls, and lets you choose which one the game uses.

![Elditron showing a list of scrolls and the ten character slots of the selected one](docs/screenshot.png)

## Features

- Create, load, duplicate, rename, reorder, annotate, import, export and delete scrolls. Deleted scrolls can be recovered.
- Move, copy and delete characters, including dragging them from one scroll to another.
- See each character's name, level and play time.
- Keep the active scroll up to date while you play.
- Back up before every change, with a version history for each scroll.

Elditron reads and writes only the co-op save, `ER0000.co2`. It leaves your regular Elden Ring save, `ER0000.sl2`, alone.

## Requirements

- 64-bit Linux with Steam, native or Flatpak.
- Elden Ring with Seamless Co-op, run through Proton at least once so that a save exists.
- FUSE, which almost every desktop distribution includes. The old FUSE 2 library is not needed.

It has been used on Aurora (Fedora Kinoite) with the Flatpak version of Steam and the mod added as a non-Steam game.

## Install

Download `Elditron.AppImage` from the [latest release](../../releases/latest), make it executable and open it.

### With Gear Lever

Open the AppImage with [Gear Lever](https://flathub.org/apps/it.mijorus.gearlever) to add it to your app menu. The release includes its own update address, so Gear Lever can find and install new versions without extra setup.

## Using it

1. Quit the game.
2. Open Elditron. The first time, your current save appears as "My first scroll".
3. Press "New scroll" for an empty set of ten slots, or "Compare" to drag characters between two scrolls.
4. Press "Load", then start the game as usual.

Elditron finds your save automatically. If it cannot, use "Choose save file" at the bottom of the window.

While any Elden Ring is running you can browse your scrolls, but you cannot load one or change the characters in the active one.

## Your data

Everything is stored in `Documents/Elditron`.

| Folder | Contents |
|---|---|
| `scrolls/` | One save file for each scroll |
| `backups/` | A dated folder for each backup, with a normal `ER0000.co2` inside |

A backup takes about 29 MB. Elditron deletes none of them unless you use "Clean up old backups" in a scroll's version history.

### Restoring a save without the app

1. Quit the game.
2. Copy `ER0000.co2` from the backup you want into the game's save folder, replacing the file there. The Elditron window shows the folder's path at the bottom.
3. Delete `ER0000.co2.bak` from the same folder.

## Development

You need Node 26.

```sh
npm install
npm run typecheck
npm test
npm start        # run from source
npm run dist     # build dist/Elditron.AppImage
```

| Path | Contents |
|---|---|
| `src/core/` | Save format, scroll library, backups, syncing and game detection |
| `src/main/` | Electron main process |
| `src/renderer/` | Interface |
| `tests/` | Tests, which build their own fake saves |

Set `ELDITRON_HOME` and `ELDITRON_SAVE` to try changes against a copy instead of your real data.

### Publishing an update

```sh
npm version patch
git push --follow-tags
```

Use `minor` or `major` in place of `patch` for larger changes. Pushing the tag runs the tests, builds the AppImage and publishes a release.

## Disclaimer

Elditron is an unofficial fan project. It is not affiliated with FromSoftware, Bandai Namco or the Seamless Co-op authors. Editing save files carries some risk, so keep your backups.
