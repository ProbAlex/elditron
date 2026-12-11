// Find the Seamless Co-op save, and tell whether the game is running.
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';

export interface Shortcut { appid: number; name: string; exe: string }
export interface FoundSave { path: string; source: 'shortcut' | 'scan'; modified: number }

/** Steam installs, relative to the home directory (native, then Flatpak). */
const STEAM_ROOTS = ['.local/share/Steam', '.steam/steam', '.var/app/com.valvesoftware.Steam/.local/share/Steam'];
const LAUNCHER = 'ersc_launcher.exe';
const GAME_EXES = new Set(['eldenring.exe', LAUNCHER]);
const SAVE_FILE = 'ER0000.co2';
const DRIVE_PATH = /^[A-Za-z]:[\\/]/;

type VdfMap = Map<string, VdfValue>;
type VdfValue = string | number | VdfMap;

const isDir = (p: string): boolean => {
  try { return statSync(p).isDirectory(); } catch { return false; }
};
const listDir = (p: string): string[] => {
  try { return readdirSync(p); } catch { return []; }
};
const realPathOrNull = (p: string): string | null => {
  try { return realpathSync(p); } catch { return null; }
};
const fileName = (p: string): string => p.split(/[\\/]/).pop() ?? '';

/** Case-insensitive key lookup in a parsed VDF map. */
function findKey(map: VdfMap, key: string): VdfValue | undefined {
  const wanted = key.toLowerCase();
  for (const [k, v] of map) if (k.toLowerCase() === wanted) return v;
  return undefined;
}

/**
 * Generic binary VDF reader. Iterative, and every step consumes input, so it always terminates.
 * On malformed or truncated input it stops and returns what it has parsed so far.
 */
function parseBinaryVdf(buf: Buffer): VdfMap {
  const root: VdfMap = new Map();
  const stack: VdfMap[] = [root];
  let pos = 0;
  while (pos < buf.length) {
    const type = buf[pos++];
    if (type === 0x08) {
      if (stack.length === 1) break;
      stack.pop();
      continue;
    }
    const keyEnd = buf.indexOf(0, pos);
    if (keyEnd < 0) break;
    const key = buf.toString('utf8', pos, keyEnd);
    pos = keyEnd + 1;
    const top = stack[stack.length - 1];
    if (type === 0x00) {
      const child: VdfMap = new Map();
      top.set(key, child);
      stack.push(child);
    } else if (type === 0x01) {
      const valEnd = buf.indexOf(0, pos);
      if (valEnd < 0) break;
      top.set(key, buf.toString('utf8', pos, valEnd));
      pos = valEnd + 1;
    } else if (type === 0x02) {
      if (pos + 4 > buf.length) break;
      top.set(key, buf.readInt32LE(pos));
      pos += 4;
    } else {
      break;
    }
  }
  return root;
}

/** Parse Steam's binary shortcuts.vdf. appid is returned unsigned. exe has surrounding quotes removed. */
export function parseShortcuts(buf: Buffer): Shortcut[] {
  const shortcuts = findKey(parseBinaryVdf(buf), 'shortcuts');
  if (!(shortcuts instanceof Map)) return [];
  const out: Shortcut[] = [];
  for (const entry of shortcuts.values()) {
    if (!(entry instanceof Map)) continue;
    const appid = findKey(entry, 'appid');
    if (typeof appid !== 'number') continue;
    const name = findKey(entry, 'appname');
    const exe = findKey(entry, 'exe');
    out.push({
      appid: appid >>> 0,
      name: typeof name === 'string' ? name : '',
      exe: typeof exe === 'string' ? exe.replace(/^"(.*)"$/s, '$1') : '',
    });
  }
  return out;
}

/** Steam library folders under a root: the root itself plus each "path" in libraryfolders.vdf. */
function libraryFolders(root: string): string[] {
  const paths = [root];
  let vdf = '';
  try { vdf = readFileSync(join(root, 'steamapps', 'libraryfolders.vdf'), 'utf8'); } catch { /* missing is normal */ }
  for (const m of vdf.matchAll(/"path"\s+"((?:[^"\\]|\\.)*)"/gi)) {
    paths.push(m[1].replace(/\\(["\\])/g, '$1'));
  }
  return paths;
}

/** Unique (by realpath) Steam roots that exist under userHome. */
function steamRoots(userHome: string): string[] {
  const seen = new Set<string>();
  const roots: string[] = [];
  for (const rel of STEAM_ROOTS) {
    const p = join(userHome, rel);
    if (!isDir(p)) continue;
    const real = realPathOrNull(p);
    if (real === null || seen.has(real)) continue;
    seen.add(real);
    roots.push(real);
  }
  return roots;
}

/** Unique (by realpath) library folders across all roots. */
function allLibraries(roots: string[]): string[] {
  const seen = new Set<string>();
  const libs: string[] = [];
  for (const root of roots) {
    for (const lib of libraryFolders(root)) {
      if (!isDir(lib)) continue;
      const real = realPathOrNull(lib);
      if (real === null || seen.has(real)) continue;
      seen.add(real);
      libs.push(real);
    }
  }
  return libs;
}

/** Compatdata ids (unsigned appid as text) of shortcuts whose exe is ersc_launcher.exe. */
function launcherIds(roots: string[]): Set<string> {
  const ids = new Set<string>();
  for (const root of roots) {
    for (const uid of listDir(join(root, 'userdata'))) {
      let buf: Buffer;
      try { buf = readFileSync(join(root, 'userdata', uid, 'config', 'shortcuts.vdf')); } catch { continue; }
      for (const s of parseShortcuts(buf)) {
        if (fileName(s.exe).toLowerCase() === LAUNCHER) ids.add(String(s.appid));
      }
    }
  }
  return ids;
}

/**
 * All ER0000.co2 files under the Steam installs in userHome (native and Flatpak).
 * Saves in the prefix of a shortcut whose exe ends in ersc_launcher.exe come first, then newest first.
 */
export function findSaves(userHome: string): FoundSave[] {
  const roots = steamRoots(userHome);
  const launchers = launcherIds(roots);
  const seen = new Set<string>();
  const saves: FoundSave[] = [];
  for (const lib of allLibraries(roots)) {
    const compat = join(lib, 'steamapps', 'compatdata');
    for (const id of listDir(compat)) {
      const elden = join(compat, id, 'pfx', 'drive_c', 'users', 'steamuser', 'AppData', 'Roaming', 'EldenRing');
      for (const sub of listDir(elden)) {
        if (!/^\d+$/.test(sub)) continue;
        const file = join(elden, sub, SAVE_FILE);
        if (seen.has(file)) continue;
        let st;
        try { st = statSync(file); } catch { continue; }
        if (!st.isFile()) continue;
        seen.add(file);
        saves.push({ path: file, source: launchers.has(id) ? 'shortcut' : 'scan', modified: st.mtimeMs });
      }
    }
  }
  const rank = (s: FoundSave) => (s.source === 'shortcut' ? 0 : 1);
  return saves.sort((a, b) => rank(a) - rank(b) || b.modified - a.modified);
}

/** True when one command-line argument names a game executable, by exact name or by a path to it. */
function argNamesGame(arg: string): boolean {
  if (GAME_EXES.has(arg.toLowerCase())) return true;
  const sep = arg.search(/[\\/]/);
  if (sep < 0) return false;
  // Absolute and drive-letter paths may contain spaces in folder names. Any other argument
  // must have no spaces before its first separator, so "sh -c eldenring.exe" never matches.
  const absolute = arg.startsWith('/') || DRIVE_PATH.test(arg);
  if (!absolute && /\s/.test(arg.slice(0, sep))) return false;
  return GAME_EXES.has(fileName(arg).toLowerCase());
}

/** True if any process has an argument whose file name is eldenring.exe or ersc_launcher.exe. */
export function isGameRunning(procDir: string = '/proc'): boolean {
  for (const pid of listDir(procDir)) {
    if (!/^\d+$/.test(pid)) continue;
    let raw: Buffer;
    try { raw = readFileSync(join(procDir, pid, 'cmdline')); } catch { continue; }
    for (const arg of raw.toString('utf8').split('\0')) {
      if (arg && argNamesGame(arg)) return true;
    }
  }
  return false;
}
