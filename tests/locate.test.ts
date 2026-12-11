import test from 'node:test';
import assert from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { findSaves, isGameRunning, parseShortcuts } from '../src/core/locate.ts';

// ---- binary VDF builders -------------------------------------------------

const cstr = (s: string): Buffer => Buffer.concat([Buffer.from(s, 'utf8'), Buffer.from([0])]);
const mapOf = (key: string, ...items: Buffer[]): Buffer =>
  Buffer.concat([Buffer.from([0x00]), cstr(key), ...items, Buffer.from([0x08])]);
const strOf = (key: string, value: string): Buffer =>
  Buffer.concat([Buffer.from([0x01]), cstr(key), cstr(value)]);
const intOf = (key: string, n: number): Buffer => {
  const b = Buffer.alloc(4);
  b.writeInt32LE(n);
  return Buffer.concat([Buffer.from([0x02]), cstr(key), b]);
};
const entryOf = (index: number, appid: number, name: string, nameKey: string, exeKey: string, exe: string): Buffer =>
  mapOf(String(index), intOf('appid', appid), strOf(nameKey, name), strOf(exeKey, exe));
const shortcutsFile = (...entries: Buffer[]): Buffer => mapOf('shortcuts', ...entries);

// ---- fake filesystem helpers ---------------------------------------------

function put(path: string, content: string | Buffer = ''): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

/** Fake compatdata save at <library>/steamapps/compatdata/<id>/pfx/.../EldenRing/<digits>/ER0000.co2. */
function save(library: string, id: string, digits: string, mtimeMs: number, extra: string[] = []): string {
  const dir = join(library, 'steamapps', 'compatdata', id, 'pfx', 'drive_c', 'users', 'steamuser',
    'AppData', 'Roaming', 'EldenRing', digits);
  const file = join(dir, 'ER0000.co2');
  put(file, 'save');
  for (const name of extra) put(join(dir, name), 'other');
  utimesSync(file, mtimeMs / 1000, mtimeMs / 1000);
  return file;
}

function withTempDir(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'locate-test-'));
  try { fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

// ---- parseShortcuts --------------------------------------------------------

test('parseShortcuts reads appid unsigned, name and unquoted exe, with case-insensitive keys', () => {
  const buf = shortcutsFile(
    entryOf(0, -1000000000, 'Seamless', 'AppName', 'exe', '"Z:\\games\\ersc_launcher.exe"'),
    entryOf(1, 42, 'Other', 'appname', 'EXE', '/games/eldenring.exe'),
  );
  assert.deepStrictEqual(parseShortcuts(buf), [
    { appid: 3294967296, name: 'Seamless', exe: 'Z:\\games\\ersc_launcher.exe' },
    { appid: 42, name: 'Other', exe: '/games/eldenring.exe' },
  ]);
});

test('parseShortcuts keeps the full positive int32 range and handles an entry without quotes', () => {
  const buf = shortcutsFile(entryOf(0, 0x7fffffff, 'Max', 'AppName', 'Exe', 'C:\\a b\\x.exe'));
  assert.deepStrictEqual(parseShortcuts(buf), [{ appid: 0x7fffffff, name: 'Max', exe: 'C:\\a b\\x.exe' }]);
});

test('parseShortcuts skips entries with no integer appid and tolerates missing name or exe', () => {
  const noAppid = mapOf('0', strOf('AppName', 'bad'), strOf('Exe', 'bad.exe'));
  const noName = mapOf('1', intOf('appid', 7), strOf('Exe', '"/x.exe"'));
  assert.deepStrictEqual(parseShortcuts(shortcutsFile(noAppid, noName)), [{ appid: 7, name: '', exe: '/x.exe' }]);
});

test('parseShortcuts returns [] for empty, unrelated or non-map input', () => {
  assert.deepStrictEqual(parseShortcuts(Buffer.alloc(0)), []);
  assert.deepStrictEqual(parseShortcuts(mapOf('other', intOf('appid', 1))), []);
  assert.deepStrictEqual(parseShortcuts(Buffer.from('shortcuts\0garbage', 'latin1')), []);
});

test('parseShortcuts never throws on any truncation of a valid file, and keeps complete entries', () => {
  const full = shortcutsFile(
    entryOf(0, 5, 'First', 'AppName', 'exe', '"/a/ersc_launcher.exe"'),
    entryOf(1, 6, 'Second', 'AppName', 'exe', '"/b/eldenring.exe"'),
  );
  const firstEntryEnd = shortcutsFile(entryOf(0, 5, 'First', 'AppName', 'exe', '"/a/ersc_launcher.exe"')).length - 1;
  for (let len = 0; len <= full.length; len++) {
    const parsed = parseShortcuts(full.subarray(0, len));
    if (len >= firstEntryEnd) assert.equal(parsed[0]?.appid, 5, `prefix ${len}`);
  }
  assert.equal(parseShortcuts(full).length, 2);
});

test('parseShortcuts terminates on random bytes', { timeout: 10000 }, () => {
  let seed = 12345;
  const rand = (): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed & 0xff;
  };
  for (let i = 0; i < 2000; i++) {
    const len = i % 64;
    const buf = Buffer.alloc(len);
    for (let j = 0; j < len; j++) buf[j] = rand();
    assert.ok(Array.isArray(parseShortcuts(buf)));
  }
  // A key that never ends and a map that never closes must still stop.
  assert.deepStrictEqual(parseShortcuts(Buffer.from([0x00, 0x41, 0x41])), []);
  assert.deepStrictEqual(parseShortcuts(Buffer.from([0x08, 0x08, 0x08])), []);
});

// ---- findSaves -------------------------------------------------------------

test('findSaves orders shortcut saves first, then newest first, and skips .sl2, .bak and non-digit dirs', () => {
  withTempDir((tmp) => {
    const home = join(tmp, 'home');
    const native = join(home, '.local', 'share', 'Steam');
    const extraLib = join(tmp, 'ExtraLib');
    const flatpak = join(home, '.var', 'app', 'com.valvesoftware.Steam', '.local', 'share', 'Steam');

    // Native root, with an extra library that the Flatpak install also lists (must not duplicate).
    const libsVdf = `"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t"${native}"\n\t}\n\t"1"\n\t{\n\t\t"path"\t\t"${extraLib}"\n\t}\n}\n`;
    put(join(native, 'steamapps', 'libraryfolders.vdf'), libsVdf);
    put(join(flatpak, 'steamapps', 'libraryfolders.vdf'), libsVdf);

    // Shortcut: the launcher, with the unsigned appid 3294967296 as compatdata id.
    put(join(native, 'userdata', '1234', 'config', 'shortcuts.vdf'), shortcutsFile(
      entryOf(0, -1000000000, 'Seamless', 'AppName', 'exe', '"Z:\\games\\ersc_launcher.exe"'),
      entryOf(1, 42, 'Plain', 'AppName', 'exe', '"/games/eldenring.exe"'),
    ));

    const shortcutSave = save(native, '3294967296', '76561190000000001', 1e12, ['ER0000.sl2', 'ER0000.co2.bak']);
    const plain42 = save(native, '42', '1', 2e12);
    const plain77 = save(native, '77', '2', 1.5e12);
    save(native, '78', 'notdigits', 9e12);
    const extra = save(extraLib, '99', '3', 3e12);
    const fp = save(flatpak, '55', '4', 2.5e12);

    const found = findSaves(home);
    assert.deepStrictEqual(found, [
      { path: shortcutSave, source: 'shortcut', modified: 1e12 },
      { path: extra, source: 'scan', modified: 3e12 },
      { path: fp, source: 'scan', modified: 2.5e12 },
      { path: plain42, source: 'scan', modified: 2e12 },
      { path: plain77, source: 'scan', modified: 1.5e12 },
    ]);
  });
});

test('findSaves deduplicates a root reached through a symlink', () => {
  withTempDir((tmp) => {
    const home = join(tmp, 'home');
    const native = join(home, '.local', 'share', 'Steam');
    const file = save(native, '10', '1', 5e12);
    mkdirSync(join(home, '.steam'), { recursive: true });
    symlinkSync(native, join(home, '.steam', 'steam'));
    assert.deepStrictEqual(findSaves(home).map((s) => s.path), [file]);
  });
});

test('findSaves marks a shortcut as "scan" when its exe is not the launcher', () => {
  withTempDir((tmp) => {
    const home = join(tmp, 'home');
    const native = join(home, '.steam', 'steam');
    put(join(native, 'userdata', '1', 'config', 'shortcuts.vdf'), shortcutsFile(
      entryOf(0, 8, 'Game', 'AppName', 'exe', '"/games/eldenring.exe"'),
    ));
    const file = save(native, '8', '1', 1e12);
    assert.deepStrictEqual(findSaves(home), [{ path: file, source: 'scan', modified: 1e12 }]);
  });
});

test('findSaves matches the launcher exe name case-insensitively', () => {
  withTempDir((tmp) => {
    const home = join(tmp, 'home');
    const native = join(home, '.local', 'share', 'Steam');
    put(join(native, 'userdata', '1', 'config', 'shortcuts.vdf'), shortcutsFile(
      entryOf(0, 9, 'L', 'AppName', 'exe', '"C:\\X\\ERSC_LAUNCHER.EXE"'),
    ));
    const file = save(native, '9', '1', 1e12);
    assert.deepStrictEqual(findSaves(home), [{ path: file, source: 'shortcut', modified: 1e12 }]);
  });
});

test('findSaves returns [] for a missing home and for a home without Steam', () => {
  withTempDir((tmp) => {
    assert.deepStrictEqual(findSaves(join(tmp, 'does-not-exist')), []);
    mkdirSync(join(tmp, 'empty'));
    assert.deepStrictEqual(findSaves(join(tmp, 'empty')), []);
  });
});

// ---- isGameRunning ---------------------------------------------------------

/** Writes <procDir>/<pid>/cmdline per entry; a null value makes a pid dir with no cmdline (vanished). */
function fakeProc(procDir: string, procs: Record<string, string[] | null>): void {
  for (const [pid, args] of Object.entries(procs)) {
    mkdirSync(join(procDir, pid), { recursive: true });
    if (args !== null) writeFileSync(join(procDir, pid, 'cmdline'), args.map((a) => a + '\0').join(''));
  }
}

function running(procs: Record<string, string[] | null>): boolean {
  let result = false;
  withTempDir((tmp) => {
    const procDir = join(tmp, 'proc');
    mkdirSync(procDir);
    fakeProc(procDir, procs);
    result = isGameRunning(procDir);
  });
  return result;
}

test('isGameRunning matches exact names and is case-insensitive', () => {
  assert.equal(running({ '100': ['eldenring.exe'] }), true);
  assert.equal(running({ '100': ['wine', 'ELDENRING.EXE'] }), true);
  assert.equal(running({ '100': ['ersc_launcher.exe'] }), true);
});

test('isGameRunning matches paths, including folders with spaces', () => {
  assert.equal(running({ '100': ['Z:\\SteamLibrary\\steamapps\\common\\ELDEN RING\\Game\\eldenring.exe'] }), true);
  assert.equal(running({ '100': ['/home/u/.local/share/Steam/steamapps/common/ELDEN RING/Game/ersc_launcher.exe'] }), true);
  assert.equal(running({ '100': ['Game/eldenring.exe'] }), true);
});

test('isGameRunning ignores shell command lines that only mention the name', () => {
  assert.equal(running({ '100': ['sh', '-c', 'pgrep eldenring.exe'] }), false);
  assert.equal(running({ '100': ['bash', '-c', 'cd /games; ls eldenring.exe'] }), false);
  assert.equal(running({ '100': ['pgrep eldenring.exe'] }), false);
  assert.equal(running({ '100': ['/usr/bin/grep', 'eldenring.exe.log'] }), false);
});

test('isGameRunning skips vanished processes and non-numeric proc entries', () => {
  assert.equal(running({ '100': null, '101': null }), false);
  assert.equal(running({ '100': null, '102': ['eldenring.exe'] }), true);
  assert.equal(running({ self: ['eldenring.exe'] }), false);
});

test('isGameRunning returns false for a missing proc directory', () => {
  withTempDir((tmp) => {
    assert.equal(isGameRunning(join(tmp, 'no-proc')), false);
  });
});
