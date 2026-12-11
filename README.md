# Elditron

Elditron keeps more than ten Elden Ring Seamless Co-op characters on one computer. Each "scroll" is a full save with ten character slots, and you pick which one the game uses.

## Using it

1. Quit the game.
2. Open `Elditron.AppImage`. The first time, your current save appears as "My first scroll".
3. Press "New scroll" for an empty set, or "Compare" to drag characters between two scrolls.
4. Press "Load", then start the game as usual.

While the game runs you can browse your scrolls, but you cannot load one or change the characters in the active one.

Elditron only touches `ER0000.co2`. Your regular Elden Ring save (`ER0000.sl2`) is left alone.

## Where things are

Everything is in `Documents/Elditron`:

- `scrolls/` holds one save per scroll.
- `backups/` holds a dated folder for each backup, with a normal `ER0000.co2` inside.

Each backup is about 29 MB. Elditron deletes none of them unless you use "Clean up old backups" in a scroll's version history.

## Getting a save back without the app

Quit the game. Copy the `ER0000.co2` from the backup folder you want over the one in your game's save folder, and delete the `ER0000.co2.bak` next to it. The save folder is shown at the bottom of the Elditron window.

## Building it

```
npm install
npm test
npm run dist
```

The AppImage is written to `dist/`.
