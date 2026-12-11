// Tests for src/core/service.ts. Each test gets a temp folder, an injected clock and an injected game flag.
// Saves come from makeSave (tests/fixture.ts). They are 29 MB, so buffers are compared with .equals() only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Library, UNATTACHED } from '../src/core/library.ts';
import { Service } from '../src/core/service.ts';
import { convertSteamId, parseSave } from '../src/core/save.ts';
import { UserError } from '../src/core/types.ts';
import type { Scroll } from '../src/core/types.ts';
import { makeSave } from './fixture.ts';

const ID_A = '76561190000000001';
const ID_B = '76561190000000002';
const MINUTE = 60 * 1000;

interface Env {
  dir: string;
  home: string;
  live: string;                  // the game's ER0000.co2
  livePath: { v: string | null }; // what savePath() returns
  clock: { t: Date };
  now: () => Date;
  running: { v: boolean };
  lib: Library;
  stamp: number;
}

function setup(t: { after: (fn: () => void) => void }): Env {
  const dir = mkdtempSync(join(tmpdir(), 'service-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const clock = { t: new Date(2026, 2, 1, 10, 0, 0) };
  const now = (): Date => new Date(clock.t.getTime());
  const home = join(dir, 'elditron');
  const live = join(dir, 'game', 'ER0000.co2');
  mkdirSync(dirname(live), { recursive: true });
  return { dir, home, live, livePath: { v: live }, clock, now, running: { v: false }, lib: new Library(home, now), stamp: 0 };
}

function service(env: Env): Service {
  return new Service({
    library: env.lib,
    savePath: () => env.livePath.v,
    isGameRunning: () => env.running.v,
    now: env.now,
  });
}

/** Writes the live file as the game would, with a distinct mtime so the service sees the change. */
function setLive(env: Env, bytes: Buffer): void {
  writeFileSync(env.live, bytes);
  env.stamp += 1;
  const when = new Date(env.clock.t.getTime() + env.stamp * 1000);
  utimesSync(env.live, when, when);
}

function advance(env: Env, ms: number): void {
  env.clock.t = new Date(env.clock.t.getTime() + ms);
}

function refuses(fn: () => unknown, pattern: RegExp): void {
  assert.throws(fn, (e: unknown) => e instanceof UserError && pattern.test(e.message), `expected a refusal matching ${pattern}`);
}

const saveA = (): Buffer => makeSave([
  { slot: 0, name: 'Alpha', level: 10, seconds: 100 },
  { slot: 2, name: 'Beta', level: 20, seconds: 200 },
], ID_A);
const saveB = (): Buffer => makeSave([{ slot: 0, name: 'Gamma', level: 30, seconds: 300 }], ID_A);
const saveEmpty = (): Buffer => makeSave([], ID_A);
const names = (bytes: Buffer): string[] => parseSave(bytes).characters.map(c => c.name);
const slotsOf = (bytes: Buffer): number[] => parseSave(bytes).characters.map(c => c.slot);

/** Library holds a scroll with these bytes; returns it. */
function scrollWith(env: Env, name: string, bytes: Buffer): Scroll {
  return env.lib.create(name, bytes);
}

/** Starts with a valid live save and adopts it as the active "My first scroll". */
function adopted(env: Env, bytes: Buffer = saveA()): { svc: Service; active: Scroll } {
  setLive(env, bytes);
  const svc = service(env);
  svc.init();
  const active = env.lib.list()[0];
  assert.equal(env.lib.activeId(), active.id);
  return { svc, active };
}

// ---------------------------------------------------------------- init

test('init adopts a valid live save as My first scroll, makes it active and backs up the live bytes', t => {
  const env = setup(t);
  const bytes = saveA();
  setLive(env, bytes);
  service(env).init();

  const scrolls = env.lib.list();
  assert.equal(scrolls.length, 1);
  assert.equal(scrolls[0].name, 'My first scroll');
  assert.equal(env.lib.activeId(), scrolls[0].id);
  assert.equal(env.lib.read(scrolls[0].id).equals(bytes), true);
  const backups = env.lib.versions(UNATTACHED);
  assert.equal(backups.length, 1);
  assert.equal(env.lib.readVersion(backups[0].id).data.equals(bytes), true);
});

test('init on a fresh library with no live save leaves the library empty and writes nothing', t => {
  const env = setup(t);
  env.livePath.v = join(env.dir, 'nowhere', 'ER0000.co2');
  service(env).init();
  assert.deepEqual(env.lib.list(), []);
  assert.deepEqual(env.lib.versions(), []);
  assert.equal(env.lib.activeId(), null);
});

test('init backs up a damaged live save but does not adopt it', t => {
  const env = setup(t);
  const junk = Buffer.from('half written');
  setLive(env, junk);
  service(env).init();
  assert.deepEqual(env.lib.list(), []);
  const backups = env.lib.versions(UNATTACHED);
  assert.equal(backups.length, 1);
  assert.equal(env.lib.readVersion(backups[0].id).data.equals(junk), true);
});

test('init refuses a damaged library.json and leaves it untouched', t => {
  const env = setup(t);
  mkdirSync(env.home, { recursive: true });
  writeFileSync(join(env.home, 'library.json'), '{ not json');
  setLive(env, saveA());
  assert.throws(() => service(env).init(), UserError);
  assert.equal(readFileSync(join(env.home, 'library.json'), 'utf8'), '{ not json');
});

test('init clears the active scroll when the live path now points at another file, and never overwrites it', t => {
  const env = setup(t);
  const { active } = adopted(env, saveA());
  const other = join(env.dir, 'other', 'ER0000.co2');
  mkdirSync(dirname(other), { recursive: true });
  const otherBytes = saveB();
  writeFileSync(other, otherBytes);

  env.livePath.v = other;
  service(env).init();

  assert.notEqual(env.lib.activeId(), active.id, 'the old scroll must not own the new file');
  assert.equal(env.lib.read(env.lib.activeId()!).equals(otherBytes), true, 'the chosen file becomes its own scroll');
  assert.equal(env.lib.read(active.id).equals(saveA()), true, 'the scroll must keep its own bytes');
  assert.equal(readFileSync(other).equals(otherBytes), true, 'the chosen file must not be touched by sync');
});

test('init clears the active scroll when deployed.json is missing', t => {
  const env = setup(t);
  adopted(env);
  const before = env.lib.activeId();
  rmSync(join(env.home, 'deployed.json'));
  service(env).init();
  assert.equal(env.lib.list().length, 1, 'an identical scroll is reused, not duplicated');
  assert.equal(env.lib.activeId(), before);
});

test('init can run again after a save is chosen and then adopts it when the library is still empty', t => {
  const env = setup(t);
  env.livePath.v = null;
  service(env).init();
  assert.deepEqual(env.lib.list(), []);
  env.livePath.v = env.live;
  setLive(env, saveA());
  service(env).init();
  assert.equal(env.lib.list().length, 1);
  assert.equal(env.lib.list()[0].name, 'My first scroll');
});

// ---------------------------------------------------------------- sync, tick and the 15 minute rule

test('tick syncs changed live bytes into the active scroll and backs up the old copy first', t => {
  const env = setup(t);
  const { svc, active } = adopted(env);
  setLive(env, saveB());
  assert.equal(svc.tick(), true);
  assert.equal(env.lib.read(active.id).equals(saveB()), true);
  const old = env.lib.versions(active.id);
  assert.equal(old.length, 1);
  assert.equal(env.lib.readVersion(old[0].id).data.equals(saveA()), true);
});

test('a sync with the same characters within 15 minutes adds no backup; after 15 minutes it does', t => {
  const env = setup(t);
  const { svc, active } = adopted(env);
  const level = (n: number): Buffer => makeSave([
    { slot: 0, name: 'Alpha', level: n, seconds: 100 },
    { slot: 2, name: 'Beta', level: 20, seconds: 200 },
  ], ID_A);

  setLive(env, level(11));
  svc.tick();
  assert.equal(env.lib.versions(active.id).length, 1, 'first sync backs up the old copy');

  advance(env, MINUTE);
  setLive(env, level(12));
  svc.tick();
  assert.equal(env.lib.versions(active.id).length, 1, 'same characters and a recent backup: no new backup');
  assert.equal(env.lib.read(active.id).equals(level(12)), true);

  advance(env, 15 * MINUTE);
  setLive(env, level(13));
  svc.tick();
  assert.equal(env.lib.versions(active.id).length, 2, 'backup is 15 minutes old: back up before overwriting');
});

test('sync refuses a live save whose Steam ID differs from the active scroll', t => {
  const env = setup(t);
  const { svc, active } = adopted(env);
  setLive(env, makeSave([{ slot: 0, name: 'Other', level: 1, seconds: 1 }], ID_B));
  assert.equal(svc.tick(), false);
  assert.equal(env.lib.read(active.id).equals(saveA()), true);
});

test('sync ignores an invalid half-written live file', t => {
  const env = setup(t);
  const { svc, active } = adopted(env);
  const partial = saveB().subarray(0, 1000);
  setLive(env, partial);
  assert.equal(svc.tick(), false);
  assert.equal(env.lib.read(active.id).equals(saveA()), true);
  assert.equal(readFileSync(env.live).equals(partial), true);
});

test('game start and stop each back up the live save under the active scroll', t => {
  const env = setup(t);
  const { svc, active } = adopted(env);
  env.running.v = true;
  assert.equal(svc.tick(), true);
  assert.ok(env.lib.versions(active.id).some(v => v.reason === 'When the game starts'));

  setLive(env, saveB());            // the game saves while it runs (the sync copies it into the scroll)
  svc.tick();
  env.running.v = false;
  assert.equal(svc.tick(), true);
  assert.ok(env.lib.versions(active.id).some(v => v.reason === 'When the game stops'));
  assert.equal(env.lib.read(active.id).equals(saveB()), true);
});

test('while the game runs a backup is taken every 15 minutes and not sooner', t => {
  const env = setup(t);
  const { svc, active } = adopted(env);
  env.running.v = true;
  svc.tick();                       // game start backup, and the 15 minute timer starts now
  setLive(env, saveB());            // the game saves
  svc.tick();                       // sync

  advance(env, 14 * MINUTE);
  svc.tick();
  assert.equal(env.lib.versions(active.id).some(v => v.reason.startsWith('Every 15 minutes')), false);

  advance(env, MINUTE);
  svc.tick();
  assert.equal(env.lib.versions(active.id).some(v => v.reason.startsWith('Every 15 minutes')), true);
});

test('no operation changes the live file while the game runs', t => {
  const env = setup(t);
  const { svc, active } = adopted(env);
  const other = scrollWith(env, 'Other', saveEmpty());
  env.lib.backup(saveB(), { scrollId: active.id, scrollName: active.name, reason: 'manual' });
  const backupId = env.lib.versions(active.id)[0].id;
  env.running.v = true;
  const before = readFileSync(env.live);

  const ops: Array<[string, () => unknown]> = [
    ['load', () => svc.load(other.id)],
    ['move out of the active scroll', () => svc.transfer({ fromId: active.id, fromSlot: 0, toId: other.id, toSlot: 0, mode: 'move' })],
    ['copy into the active scroll', () => svc.transfer({ fromId: other.id, fromSlot: 0, toId: active.id, toSlot: 5, mode: 'copy' })],
    ['delete in the active scroll', () => svc.deleteCharacter(active.id, 0)],
    ['restore into the active scroll', () => svc.restoreVersion(backupId)],
    ['rename', () => svc.rename(active.id, 'Renamed')],
    ['tick', () => svc.tick()],
    ['create empty', () => svc.createEmpty('Empty')],
  ];
  for (const [name, op] of ops) {
    try { op(); } catch (e) { assert.ok(e instanceof UserError, `${name}: ${String(e)}`); }
    assert.equal(readFileSync(env.live).equals(before), true, `${name} changed the live file while the game runs`);
  }
});

// ---------------------------------------------------------------- state

test('state lists characters, marks the active scroll and reports the live path and game flag', t => {
  const env = setup(t);
  const { active } = adopted(env);
  const other = scrollWith(env, 'Second', saveB());
  const state = service(env).state();

  assert.equal(state.savePath, env.live);
  assert.equal(state.gameRunning, false);
  assert.deepEqual(state.scrolls.map(s => s.name), ['My first scroll', 'Second']);
  const first = state.scrolls.find(s => s.id === active.id);
  const second = state.scrolls.find(s => s.id === other.id);
  assert.equal(first?.active, true);
  assert.equal(second?.active, false);
  assert.deepEqual(first?.characters.map(c => c.name), ['Alpha', 'Beta']);
  assert.deepEqual(second?.characters.map(c => c.name), ['Gamma']);
  assert.equal(first?.error, null);
  assert.ok(state.storageBytes > 0);
});

test('state sets the error of a damaged or missing scroll file and does not throw', t => {
  const env = setup(t);
  const damaged = scrollWith(env, 'Damaged', saveA());
  const missing = scrollWith(env, 'Missing', saveB());
  writeFileSync(env.lib.filePath(damaged.id), 'junk');
  rmSync(env.lib.filePath(missing.id));

  const state = service(env).state();
  const d = state.scrolls.find(s => s.id === damaged.id);
  const m = state.scrolls.find(s => s.id === missing.id);
  assert.match(d?.error ?? '', /damaged/);
  assert.deepEqual(d?.characters, []);
  assert.match(m?.error ?? '', /missing/);
  assert.deepEqual(m?.characters, []);
});

test('state works with no live save and reports savePath as null', t => {
  const env = setup(t);
  scrollWith(env, 'Only', saveA());
  env.livePath.v = null;
  const state = service(env).state();
  assert.equal(state.savePath, null);
  assert.equal(state.scrolls.length, 1);
});

test('state throws for a damaged library.json', t => {
  const env = setup(t);
  mkdirSync(env.home, { recursive: true });
  writeFileSync(join(env.home, 'library.json'), '[]');
  assert.throws(() => service(env).state(), UserError);
});

// ---------------------------------------------------------------- load

test('load deploys a scroll to live and .bak, converts its Steam ID and backs up the previous live save', t => {
  const env = setup(t);
  const { svc, active } = adopted(env);
  const target = scrollWith(env, 'Other account', makeSave([{ slot: 1, name: 'Delta', level: 5, seconds: 5 }], ID_B));

  svc.load(target.id);

  const expected = convertSteamId(makeSave([{ slot: 1, name: 'Delta', level: 5, seconds: 5 }], ID_B), ID_A);
  assert.equal(readFileSync(env.live).equals(expected), true);
  assert.equal(readFileSync(`${env.live}.bak`).equals(expected), true);
  assert.equal(env.lib.read(target.id).equals(expected), true, 'the target scroll is converted too, so sync agrees');
  assert.equal(env.lib.activeId(), target.id);
  assert.notEqual(env.lib.get(target.id).lastLoadedAt, null);
  assert.equal(env.lib.read(active.id).equals(saveA()), true);
  assert.ok(env.lib.versions(active.id).some(v => env.lib.readVersion(v.id).data.equals(saveA())),
    'the previous live save is backed up under the old scroll');
});

test('load refuses while the game runs and changes nothing', t => {
  const env = setup(t);
  const { svc } = adopted(env);
  const target = scrollWith(env, 'Other', saveB());
  env.running.v = true;
  const before = readFileSync(env.live);
  refuses(() => svc.load(target.id), /Close Elden Ring/);
  assert.equal(readFileSync(env.live).equals(before), true);
  assert.notEqual(env.lib.activeId(), target.id);
});

test('load of an invalid live save backs it up and refuses', t => {
  const env = setup(t);
  scrollWith(env, 'Keep', saveA());
  const target = env.lib.list()[0];
  const junk = Buffer.from('damaged live file');
  setLive(env, junk);
  const svc = service(env);
  refuses(() => svc.load(target.id), /cannot be used|nothing was loaded/i);
  assert.equal(readFileSync(env.live).equals(junk), true);
  const backups = env.lib.versions(UNATTACHED);
  assert.ok(backups.some(v => env.lib.readVersion(v.id).data.equals(junk)));
});

test('load of the active scroll only syncs: live and .bak are not redeployed', t => {
  const env = setup(t);
  const { svc, active } = adopted(env);
  const sentinel = Buffer.from('sentinel bak');
  writeFileSync(`${env.live}.bak`, sentinel);
  setLive(env, saveB());
  svc.load(active.id);
  assert.equal(env.lib.read(active.id).equals(saveB()), true);
  assert.equal(readFileSync(env.live).equals(saveB()), true);
  assert.equal(readFileSync(`${env.live}.bak`).equals(sentinel), true);
});

test('load throws the no save message when there is no live save path', t => {
  const env = setup(t);
  const target = scrollWith(env, 'Other', saveA());
  env.livePath.v = null;
  refuses(() => service(env).load(target.id), /No Seamless Co-op save found\. Choose your ER0000\.co2 file first\./);
});

test('load refuses a damaged scroll before writing anything', t => {
  const env = setup(t);
  const { svc } = adopted(env);
  const bad = scrollWith(env, 'Bad', saveA());
  writeFileSync(env.lib.filePath(bad.id), 'junk');
  const before = readFileSync(env.live);
  assert.throws(() => svc.load(bad.id), UserError);
  assert.equal(readFileSync(env.live).equals(before), true);
});

test('load refuses a deleted scroll', t => {
  const env = setup(t);
  const { svc } = adopted(env);
  const gone = scrollWith(env, 'Gone', saveB());
  env.lib.remove(gone.id);
  refuses(() => svc.load(gone.id), /Restore this scroll/);
});

// ---------------------------------------------------------------- createEmpty

test('createEmpty makes a scroll with no characters from the live save and does not load it', t => {
  const env = setup(t);
  const { svc, active } = adopted(env);
  svc.createEmpty('Fresh');
  const fresh = env.lib.list().find(s => s.name === 'Fresh');
  assert.ok(fresh);
  assert.deepEqual(parseSave(env.lib.read(fresh.id)).characters, []);
  assert.equal(env.lib.activeId(), active.id);
  assert.equal(readFileSync(env.live).equals(saveA()), true);
});

test('createEmpty uses a scroll when the live save is invalid, and refuses when nothing valid exists', t => {
  const env = setup(t);
  env.livePath.v = null;
  refuses(() => service(env).createEmpty('Nothing'), /Choose your ER0000\.co2/);
  scrollWith(env, 'Source', saveA());
  service(env).createEmpty('FromScroll');
  assert.equal(env.lib.list().length, 2);
});

// ---------------------------------------------------------------- library-only operations and live backups

test('duplicate, rename, setNote, reorder, remove and restoreDeleted work with no live save', t => {
  const env = setup(t);
  env.livePath.v = null;
  const svc = service(env);
  const x = scrollWith(env, 'X', saveA());
  const y = scrollWith(env, 'Y', saveB());
  svc.rename(x.id, 'Renamed X');
  svc.setNote(x.id, 'note');
  svc.reorder([y.id, x.id]);
  svc.duplicate(y.id);
  const copy = env.lib.list().find(s => s.name === 'Y copy');
  assert.ok(copy);
  svc.remove(copy.id);
  assert.deepEqual(env.lib.deleted().map(s => s.id), [copy.id]);
  svc.restoreDeleted(copy.id);
  assert.equal(env.lib.list().length, 3);
  assert.equal(env.lib.get(x.id).name, 'Renamed X');
  assert.equal(env.lib.get(x.id).note, 'note');
});

test('remove refuses the active scroll', t => {
  const env = setup(t);
  const { svc, active } = adopted(env);
  refuses(() => svc.remove(active.id), /active scroll cannot be removed/);
});

test('rename, setNote and reorder back up an invalid live save first', t => {
  const env = setup(t);
  const x = scrollWith(env, 'X', saveA());
  const junk = Buffer.from('torn write');
  setLive(env, junk);
  const svc = service(env);
  svc.rename(x.id, 'Renamed');
  assert.ok(env.lib.versions(UNATTACHED).some(v => env.lib.readVersion(v.id).data.equals(junk)));
  svc.setNote(x.id, 'n');
  svc.reorder([x.id]);
  assert.equal(readFileSync(env.live).equals(junk), true);
});

test('rename refuses a blank name with the library message', t => {
  const env = setup(t);
  const x = scrollWith(env, 'X', saveA());
  refuses(() => service(env).rename(x.id, '   '), /needs a name/);
});

test('an unknown scroll id is refused', t => {
  const env = setup(t);
  refuses(() => service(env).rename('nope', 'x'), /does not exist/);
});

// ---------------------------------------------------------------- import and export

test('importScroll converts the file to the live Steam ID and creates a scroll', t => {
  const env = setup(t);
  adopted(env);
  const file = join(env.dir, 'friend.co2');
  const other = makeSave([{ slot: 3, name: 'Eve', level: 7, seconds: 7 }], ID_B);
  writeFileSync(file, other);
  service(env).importScroll(file, 'Imported');
  const created = env.lib.list().find(s => s.name === 'Imported');
  assert.ok(created);
  assert.equal(env.lib.read(created.id).equals(convertSteamId(other, ID_A)), true);
  assert.equal(readFileSync(file).equals(other), true, 'the source file is not changed');
});

test('importScroll refuses a file that is not a save and leaves the library alone', t => {
  const env = setup(t);
  const { svc } = adopted(env);
  const file = join(env.dir, 'junk.co2');
  writeFileSync(file, 'not a save');
  const before = env.lib.list().length;
  assert.throws(() => svc.importScroll(file, 'Bad'), UserError);
  assert.equal(env.lib.list().length, before);
  assert.throws(() => svc.importScroll(join(env.dir, 'missing.co2'), 'Bad'), UserError);
});

test('exportScroll writes the scroll bytes and refuses the live save and any place inside the library', t => {
  const env = setup(t);
  const { svc, active } = adopted(env);
  const out = join(env.dir, 'out', 'export.co2');
  mkdirSync(dirname(out), { recursive: true });
  svc.exportScroll(active.id, out);
  assert.equal(readFileSync(out).equals(saveA()), true);
  refuses(() => svc.exportScroll(active.id, env.live), /cannot replace your live save/);
  refuses(() => svc.exportScroll(active.id, join(env.home, 'inside.co2')), /outside the Elditron folder/);
});

test('exportScroll backs up an existing file it replaces', t => {
  const env = setup(t);
  const { svc, active } = adopted(env);
  const out = join(env.dir, 'existing.co2');
  const old = Buffer.from('previous export');
  writeFileSync(out, old);
  svc.exportScroll(active.id, out);
  assert.equal(readFileSync(out).equals(saveA()), true);
  assert.ok(env.lib.versions(active.id).some(v => env.lib.readVersion(v.id).data.equals(old)));
});

// ---------------------------------------------------------------- transfer

test('copy into an empty slot of another scroll leaves the source unchanged', t => {
  const env = setup(t);
  const x = scrollWith(env, 'X', saveA());
  const y = scrollWith(env, 'Y', saveEmpty());
  service(env).transfer({ fromId: x.id, fromSlot: 0, toId: y.id, toSlot: 4, mode: 'copy' });
  assert.deepEqual(names(env.lib.read(y.id)), ['Alpha']);
  assert.deepEqual(slotsOf(env.lib.read(y.id)), [4]);
  assert.equal(env.lib.read(x.id).equals(saveA()), true);
});

test('move between scrolls writes the destination first and then removes the character from the source', t => {
  const env = setup(t);
  const x = scrollWith(env, 'X', saveA());
  const y = scrollWith(env, 'Y', saveEmpty());
  service(env).transfer({ fromId: x.id, fromSlot: 0, toId: y.id, toSlot: 4, mode: 'move' });
  assert.deepEqual(names(env.lib.read(y.id)), ['Alpha']);
  assert.deepEqual(names(env.lib.read(x.id)), ['Beta']);
});

test('a failed destination write leaves the character in the source', t => {
  const env = setup(t);
  const x = scrollWith(env, 'X', saveA());
  const y = scrollWith(env, 'Y', saveEmpty());
  const realWrite = env.lib.write.bind(env.lib);
  env.lib.write = (id, data) => { if (id === y.id) throw new Error('disk full'); realWrite(id, data); };
  assert.throws(() => service(env).transfer({ fromId: x.id, fromSlot: 0, toId: y.id, toSlot: 4, mode: 'move' }), /disk full/);
  assert.equal(env.lib.read(x.id).equals(saveA()), true);
  assert.equal(env.lib.read(y.id).equals(saveEmpty()), true);
});

test('a failed source write leaves the character in the destination', t => {
  const env = setup(t);
  const x = scrollWith(env, 'X', saveA());
  const y = scrollWith(env, 'Y', saveEmpty());
  const realWrite = env.lib.write.bind(env.lib);
  env.lib.write = (id, data) => { if (id === x.id) throw new Error('disk full'); realWrite(id, data); };
  assert.throws(() => service(env).transfer({ fromId: x.id, fromSlot: 0, toId: y.id, toSlot: 4, mode: 'move' }), /disk full/);
  assert.deepEqual(names(env.lib.read(y.id)), ['Alpha'], 'the character must still exist somewhere');
  assert.equal(env.lib.read(x.id).equals(saveA()), true);
});

test('transfer refuses bad slots, occupied targets and empty sources before writing', t => {
  const env = setup(t);
  const x = scrollWith(env, 'X', saveA());
  const y = scrollWith(env, 'Y', saveB());
  const svc = service(env);
  refuses(() => svc.transfer({ fromId: x.id, fromSlot: 0, toId: y.id, toSlot: 0, mode: 'copy' }), /Slot 1 in "Y" is not empty/);
  refuses(() => svc.transfer({ fromId: x.id, fromSlot: 1, toId: y.id, toSlot: 4, mode: 'move' }), /Slot 2 in "X" is empty/);
  refuses(() => svc.transfer({ fromId: x.id, fromSlot: 10, toId: y.id, toSlot: 4, mode: 'move' }), /from 1 to 10/);
  refuses(() => svc.transfer({ fromId: x.id, fromSlot: 0, toId: y.id, toSlot: -1, mode: 'move' }), /from 1 to 10/);
  refuses(() => svc.transfer({ fromId: x.id, fromSlot: 0, toId: x.id, toSlot: 0, mode: 'move' }), /different slots/);
  refuses(() => svc.transfer({ fromId: x.id, fromSlot: 0, toId: 'nope', toSlot: 4, mode: 'move' }), /does not exist/);
  assert.equal(env.lib.read(x.id).equals(saveA()), true);
  assert.equal(env.lib.read(y.id).equals(saveB()), true);
});

test('transfer while the game runs refuses a move out of the active scroll but allows a copy from it', t => {
  const env = setup(t);
  const { svc, active } = adopted(env);
  const y = scrollWith(env, 'Y', saveEmpty());
  env.running.v = true;
  const before = readFileSync(env.live);
  refuses(() => svc.transfer({ fromId: active.id, fromSlot: 0, toId: y.id, toSlot: 4, mode: 'move' }), /Close Elden Ring/);
  refuses(() => svc.transfer({ fromId: y.id, fromSlot: 0, toId: active.id, toSlot: 4, mode: 'copy' }), /Close Elden Ring/);
  svc.transfer({ fromId: active.id, fromSlot: 0, toId: y.id, toSlot: 4, mode: 'copy' });
  assert.deepEqual(names(env.lib.read(y.id)), ['Alpha']);
  assert.equal(readFileSync(env.live).equals(before), true);
});

test('a move into the active scroll deploys it to live and .bak', t => {
  const env = setup(t);
  const { svc, active } = adopted(env);
  const y = scrollWith(env, 'Y', makeSave([{ slot: 0, name: 'Gamma', level: 30, seconds: 300 }], ID_A));
  svc.transfer({ fromId: y.id, fromSlot: 0, toId: active.id, toSlot: 5, mode: 'move' });
  assert.deepEqual(names(env.lib.read(active.id)), ['Alpha', 'Beta', 'Gamma']);
  assert.equal(readFileSync(env.live).equals(env.lib.read(active.id)), true);
  assert.equal(readFileSync(`${env.live}.bak`).equals(env.lib.read(active.id)), true);
  assert.deepEqual(names(env.lib.read(y.id)), [], 'the source gives the character up only after the destination is verified');
});

test('a move within one scroll swaps slots, and a copy within one scroll needs an empty target', t => {
  const env = setup(t);
  const x = scrollWith(env, 'X', saveA());
  const svc = service(env);
  svc.transfer({ fromId: x.id, fromSlot: 0, toId: x.id, toSlot: 2, mode: 'move' });
  assert.deepEqual(names(env.lib.read(x.id)), ['Beta', 'Alpha']);
  svc.transfer({ fromId: x.id, fromSlot: 0, toId: x.id, toSlot: 5, mode: 'copy' });
  assert.deepEqual(slotsOf(env.lib.read(x.id)), [0, 2, 5]);
  refuses(() => svc.transfer({ fromId: x.id, fromSlot: 0, toId: x.id, toSlot: 2, mode: 'copy' }), /not empty/);
});

// ---------------------------------------------------------------- deleteCharacter

test('deleteCharacter backs up the scroll first and removes the character', t => {
  const env = setup(t);
  const x = scrollWith(env, 'X', saveA());
  const svc = service(env);
  svc.deleteCharacter(x.id, 0);
  assert.deepEqual(names(env.lib.read(x.id)), ['Beta']);
  const backup = env.lib.versions(x.id);
  assert.equal(backup.length, 1);
  assert.equal(env.lib.readVersion(backup[0].id).data.equals(saveA()), true);
});

test('deleteCharacter refuses empty slots and bad slot numbers with 1 based messages', t => {
  const env = setup(t);
  const x = scrollWith(env, 'X', saveA());
  const svc = service(env);
  refuses(() => svc.deleteCharacter(x.id, 5), /Slot 6 in "X" is empty/);
  refuses(() => svc.deleteCharacter(x.id, 10), /from 1 to 10/);
  refuses(() => svc.deleteCharacter(x.id, 1.5), /from 1 to 10/);
});

test('deleteCharacter on the active scroll refuses while the game runs and deploys otherwise', t => {
  const env = setup(t);
  const { svc, active } = adopted(env);
  env.running.v = true;
  refuses(() => svc.deleteCharacter(active.id, 0), /Close Elden Ring/);
  env.running.v = false;
  svc.deleteCharacter(active.id, 0);
  assert.deepEqual(names(readFileSync(env.live)), ['Beta']);
  assert.equal(readFileSync(env.live).equals(env.lib.read(active.id)), true);
  assert.equal(readFileSync(`${env.live}.bak`).equals(env.lib.read(active.id)), true);
});

// ---------------------------------------------------------------- versions, restoreVersion, deleteOldVersions

test('versions lists a scroll backups newest first', t => {
  const env = setup(t);
  const x = scrollWith(env, 'X', saveA());
  const svc = service(env);
  svc.deleteCharacter(x.id, 0);
  advance(env, MINUTE);
  svc.deleteCharacter(x.id, 2);
  const list = svc.versions(x.id);
  assert.equal(list.length, 2);
  assert.ok(list[0].createdAt >= list[1].createdAt);
  assert.equal(list[0].scrollId, x.id);
});

test('restoreVersion puts a backup back into its scroll', t => {
  const env = setup(t);
  const x = scrollWith(env, 'X', saveA());
  const svc = service(env);
  svc.deleteCharacter(x.id, 0);
  const backup = svc.versions(x.id)[0];
  svc.restoreVersion(backup.id);
  assert.equal(env.lib.read(x.id).equals(saveA()), true);
});

test('restoreVersion on the active scroll deploys to live and .bak, and refuses while the game runs', t => {
  const env = setup(t);
  const { svc, active } = adopted(env);
  svc.deleteCharacter(active.id, 0);
  const backup = svc.versions(active.id)[0];
  env.running.v = true;
  refuses(() => svc.restoreVersion(backup.id), /Close Elden Ring/);
  env.running.v = false;
  svc.restoreVersion(backup.id);
  assert.equal(readFileSync(env.live).equals(saveA()), true);
  assert.equal(readFileSync(`${env.live}.bak`).equals(saveA()), true);
});

test('restoreVersion refuses a backup that belongs to no scroll', t => {
  const env = setup(t);
  setLive(env, Buffer.from('torn'));
  const svc = service(env);
  svc.init();
  const unattached = env.lib.versions(UNATTACHED)[0];
  refuses(() => svc.restoreVersion(unattached.id), /not part of a scroll/);
});

test('deleteOldVersions keeps the newest backup of each scroll and rejects a keep count below one', t => {
  const env = setup(t);
  const x = scrollWith(env, 'X', saveA());
  const svc = service(env);
  svc.deleteCharacter(x.id, 0);
  advance(env, MINUTE);
  svc.deleteCharacter(x.id, 2);
  assert.equal(svc.versions(x.id).length, 2);
  refuses(() => svc.deleteOldVersions(0), /at least one backup/);
  svc.deleteOldVersions(1);
  assert.equal(svc.versions(x.id).length, 1);
});

test('a different live save becomes its own visible scroll', async () => {
  const { mkdtempSync, writeFileSync, rmSync, existsSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { Library } = await import('../src/core/library.ts');
  const { Service } = await import('../src/core/service.ts');
  const { makeSave } = await import('./fixture.ts');
  const dir = mkdtempSync(join(tmpdir(), 'elditron-adopt-'));
  const a = join(dir, 'a.co2'), b = join(dir, 'b.co2');
  writeFileSync(a, makeSave([{ slot: 0, name: 'Alpha', level: 1, seconds: 1 }]));
  writeFileSync(`${a}.bak`, makeSave([{ slot: 0, name: 'Older', level: 1, seconds: 1 }]));
  writeFileSync(b, makeSave([{ slot: 0, name: 'Bravo', level: 2, seconds: 2 }]));
  let path = a;
  const service = new Service({ library: new Library(join(dir, 'lib')), savePath: () => path, isGameRunning: () => false });
  service.init();
  path = b;
  service.init();
  const names = service.state().scrolls.map(s => [s.name, s.active, s.characters[0].name]);
  if (JSON.stringify(names) !== JSON.stringify([['My first scroll', false, 'Alpha'], ['Save found in game', true, 'Bravo']])) throw new Error(JSON.stringify(names));

  // Loading the active scroll puts a missing live file back.
  const active = service.state().scrolls[1].id;
  rmSync(b);
  service.load(active);
  if (!existsSync(b)) throw new Error('live save was not restored');

  // The older .bak never shows up as a version of a scroll.
  const first = service.state().scrolls[0].id;
  path = a;
  service.init();
  service.load(active);
  for (const v of service.versions(first)) {
    if (v.scrollName === "Game's .bak file") throw new Error('bak listed under a scroll');
  }
});
