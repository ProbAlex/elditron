// Tests for src/core/library.ts. Each test gets its own temp folder; data is tiny Buffers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Library } from '../src/core/library.ts';
import { UserError } from '../src/core/types.ts';
import { sha256 } from '../src/core/files.ts';
import type { Scroll } from '../src/core/types.ts';

interface Env { dir: string; clock: { t: Date }; lib: Library }

/** A fresh library in a temp folder with a clock the test can move (or freeze by not moving it). */
function setup(t: { after: (fn: () => void) => void }): Env {
  const dir = mkdtempSync(join(tmpdir(), 'library-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const clock = { t: new Date(2026, 0, 2, 3, 4, 5) };
  const lib = new Library(dir, () => new Date(clock.t.getTime()));
  return { dir, clock, lib };
}

const bytes = (s: string): Buffer => Buffer.from(s, 'utf8');
const libraryJson = (dir: string): string => readFileSync(join(dir, 'library.json'), 'utf8');
const backupFolders = (dir: string): string[] => readdirSync(join(dir, 'backups')).sort();
const scrollNames = (lib: Library): string[] => lib.list().map(s => s.name);

// ---- reading an empty or missing library ----

test('a missing library.json behaves as an empty library', t => {
  const { lib, dir } = setup(t);
  assert.deepEqual(lib.list(), []);
  assert.deepEqual(lib.deleted(), []);
  assert.equal(lib.activeId(), null);
  assert.deepEqual(lib.versions(), []);
  assert.equal(lib.storageBytes(), 0);
  assert.equal(existsSync(join(dir, 'library.json')), false, 'reading must not create files');
  assert.throws(() => lib.get('nope'), UserError);
});

test('setActive(null) is allowed on an empty library', t => {
  const { lib } = setup(t);
  lib.setActive(null);
  assert.equal(lib.activeId(), null);
});

// ---- create, get, list ----

test('create trims the name, stores the data, and appends in order', t => {
  const { lib, dir, clock } = setup(t);
  const a = lib.create('  Alpha  ', bytes('one'));
  const b = lib.create('Beta', bytes('two'));
  assert.equal(a.name, 'Alpha');
  assert.equal(a.note, '');
  assert.equal(a.lastLoadedAt, null);
  assert.equal(a.createdAt, clock.t.toISOString());
  assert.match(a.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, 'id comes from randomUUID');
  assert.notEqual(a.id, b.id);
  assert.deepEqual(scrollNames(lib), ['Alpha', 'Beta']);
  assert.equal(lib.read(a.id).toString(), 'one');
  assert.equal(readFileSync(join(dir, 'scrolls', `${a.id}.co2`)).toString(), 'one');
});

test('create cuts names longer than 60 characters', t => {
  const { lib } = setup(t);
  const s = lib.create('x'.repeat(80), bytes('d'));
  assert.equal(s.name, 'x'.repeat(60));
  const emoji = lib.create('😀'.repeat(61), bytes('d'));
  assert.equal(emoji.name, '😀'.repeat(60), 'cuts by character, not by UTF-16 unit');
});

test('create refuses a blank name and writes nothing', t => {
  const { lib, dir } = setup(t);
  assert.throws(() => lib.create('', bytes('d')), UserError);
  assert.throws(() => lib.create('   \n\t ', bytes('d')), UserError);
  assert.equal(existsSync(join(dir, 'library.json')), false);
  assert.equal(existsSync(join(dir, 'scrolls')), false);
});

test('get and list return copies that callers cannot use to change the library', t => {
  const { lib } = setup(t);
  const a = lib.create('Alpha', bytes('d'));
  lib.get(a.id).name = 'changed';
  lib.list()[0].name = 'changed';
  assert.equal(lib.get(a.id).name, 'Alpha');
});

test('get finds deleted scrolls too; unknown ids are refused', t => {
  const { lib } = setup(t);
  const a = lib.create('Alpha', bytes('d'));
  lib.remove(a.id);
  assert.equal(lib.get(a.id).name, 'Alpha');
  assert.throws(() => lib.get('00000000-0000-0000-0000-000000000000'), UserError);
  assert.throws(() => lib.get('../../etc/passwd'), UserError);
});

test('the library is re-read from disk on each call', t => {
  const { lib, dir } = setup(t);
  const a = lib.create('Alpha', bytes('d'));
  const other = new Library(dir);
  other.rename(a.id, 'Renamed elsewhere');
  assert.equal(lib.get(a.id).name, 'Renamed elsewhere');
  other.create('Second', bytes('d'));
  assert.deepEqual(scrollNames(lib), ['Renamed elsewhere', 'Second']);
});

// ---- duplicate, rename, note, reorder, markLoaded ----

test('duplicate makes "<name> copy" with the same data and note, right after the original', t => {
  const { lib } = setup(t);
  const a = lib.create('Alpha', bytes('payload'));
  lib.setNote(a.id, 'keep me');
  lib.create('Beta', bytes('b'));
  const copy = lib.duplicate(a.id);
  assert.equal(copy.name, 'Alpha copy');
  assert.equal(copy.note, 'keep me');
  assert.notEqual(copy.id, a.id);
  assert.equal(lib.read(copy.id).toString(), 'payload');
  assert.deepEqual(scrollNames(lib), ['Alpha', 'Alpha copy', 'Beta']);
});

test('duplicate cuts the "copy" name to 60 characters and refuses unknown or deleted scrolls', t => {
  const { lib } = setup(t);
  const long = lib.create('y'.repeat(60), bytes('d'));
  assert.equal(lib.duplicate(long.id).name.length, 60);
  assert.throws(() => lib.duplicate('missing'), UserError);
  lib.remove(long.id);
  assert.throws(() => lib.duplicate(long.id), UserError);
});

test('rename trims and cuts, and refuses blank names, unknown and deleted scrolls', t => {
  const { lib } = setup(t);
  const a = lib.create('Alpha', bytes('d'));
  lib.rename(a.id, '  Gamma  ');
  assert.equal(lib.get(a.id).name, 'Gamma');
  lib.rename(a.id, 'z'.repeat(99));
  assert.equal(lib.get(a.id).name, 'z'.repeat(60));
  assert.throws(() => lib.rename(a.id, '  '), UserError);
  assert.equal(lib.get(a.id).name, 'z'.repeat(60), 'a refused rename changes nothing');
  assert.throws(() => lib.rename('missing', 'x'), UserError);
  lib.remove(a.id);
  assert.throws(() => lib.rename(a.id, 'x'), UserError);
});

test('setNote stores the note, cuts it at 500 characters, and refuses unknown and deleted scrolls', t => {
  const { lib } = setup(t);
  const a = lib.create('Alpha', bytes('d'));
  lib.setNote(a.id, 'n'.repeat(700));
  assert.equal(lib.get(a.id).note, 'n'.repeat(500));
  lib.setNote(a.id, '');
  assert.equal(lib.get(a.id).note, '');
  assert.throws(() => lib.setNote('missing', 'x'), UserError);
  lib.remove(a.id);
  assert.throws(() => lib.setNote(a.id, 'x'), UserError);
});

test('reorder applies the new order and persists it', t => {
  const { lib, dir } = setup(t);
  const a = lib.create('A', bytes('d'));
  const b = lib.create('B', bytes('d'));
  const c = lib.create('C', bytes('d'));
  lib.reorder([c.id, a.id, b.id]);
  assert.deepEqual(scrollNames(lib), ['C', 'A', 'B']);
  assert.deepEqual(scrollNames(new Library(dir)), ['C', 'A', 'B']);
});

test('reorder refuses a list that is not exactly the live ids', t => {
  const { lib } = setup(t);
  const a = lib.create('A', bytes('d'));
  const b = lib.create('B', bytes('d'));
  const c = lib.create('C', bytes('d'));
  lib.remove(c.id);
  assert.throws(() => lib.reorder([a.id]), UserError, 'missing an id');
  assert.throws(() => lib.reorder([a.id, b.id, c.id]), UserError, 'includes a deleted id');
  assert.throws(() => lib.reorder([a.id, a.id]), UserError, 'duplicate id');
  assert.throws(() => lib.reorder([a.id, 'missing']), UserError, 'unknown id');
  assert.throws(() => lib.reorder([a.id, b.id, b.id]), UserError, 'too long with a duplicate');
  assert.deepEqual(scrollNames(lib), ['A', 'B'], 'a refused reorder changes nothing');
});

test('markLoaded sets lastLoadedAt from the injected clock', t => {
  const { lib, clock } = setup(t);
  const a = lib.create('A', bytes('d'));
  clock.t = new Date(2027, 5, 7, 8, 9, 10);
  lib.markLoaded(a.id);
  assert.equal(lib.get(a.id).lastLoadedAt, clock.t.toISOString());
  assert.throws(() => lib.markLoaded('missing'), UserError);
  lib.remove(a.id);
  assert.throws(() => lib.markLoaded(a.id), UserError);
});

// ---- active scroll ----

test('setActive sets and clears the active scroll', t => {
  const { lib, dir } = setup(t);
  const a = lib.create('A', bytes('d'));
  lib.setActive(a.id);
  assert.equal(lib.activeId(), a.id);
  assert.equal(new Library(dir).activeId(), a.id);
  lib.setActive(null);
  assert.equal(lib.activeId(), null);
});

test('setActive refuses unknown and deleted ids', t => {
  const { lib } = setup(t);
  const a = lib.create('A', bytes('d'));
  assert.throws(() => lib.setActive('missing'), UserError);
  lib.remove(a.id);
  assert.throws(() => lib.setActive(a.id), UserError);
  assert.equal(lib.activeId(), null);
});

// ---- file access ----

test('filePath points inside scrolls/ and refuses unknown ids and traversal', t => {
  const { lib, dir } = setup(t);
  const a = lib.create('A', bytes('d'));
  assert.equal(lib.filePath(a.id), join(dir, 'scrolls', `${a.id}.co2`));
  assert.throws(() => lib.filePath('../library'), UserError);
  assert.throws(() => lib.filePath('../../x'), UserError);
  assert.throws(() => lib.filePath(''), UserError);
});

test('write replaces the bytes of a live scroll; read returns them', t => {
  const { lib } = setup(t);
  const a = lib.create('A', bytes('old'));
  lib.write(a.id, bytes('new bytes'));
  assert.equal(lib.read(a.id).toString(), 'new bytes');
  assert.throws(() => lib.write('missing', bytes('x')), UserError);
  assert.throws(() => lib.read('missing'), UserError);
});

test('read and write refuse deleted scrolls', t => {
  const { lib } = setup(t);
  const a = lib.create('A', bytes('keep'));
  lib.remove(a.id);
  assert.throws(() => lib.read(a.id), UserError);
  assert.throws(() => lib.write(a.id, bytes('x')), UserError);
});

test('read reports a missing save file as UserError', t => {
  const { lib, dir } = setup(t);
  const a = lib.create('A', bytes('d'));
  rmSync(join(dir, 'scrolls', `${a.id}.co2`));
  assert.throws(() => lib.read(a.id), UserError);
});

// ---- soft delete and restore ----

test('remove is a soft delete: the file stays and the scroll moves to deleted()', t => {
  const { lib, dir } = setup(t);
  const a = lib.create('A', bytes('d'));
  const b = lib.create('B', bytes('d'));
  lib.remove(a.id);
  assert.deepEqual(scrollNames(lib), ['B']);
  assert.deepEqual(lib.deleted().map(s => s.id), [a.id]);
  assert.equal(existsSync(join(dir, 'scrolls', `${a.id}.co2`)), true);
  assert.equal(lib.read(b.id).toString(), 'd');
});

test('the active scroll cannot be removed', t => {
  const { lib } = setup(t);
  const a = lib.create('A', bytes('d'));
  lib.setActive(a.id);
  assert.throws(() => lib.remove(a.id), UserError);
  assert.deepEqual(scrollNames(lib), ['A']);
  lib.setActive(null);
  lib.remove(a.id);
  assert.deepEqual(scrollNames(lib), []);
});

test('remove refuses unknown and already deleted ids', t => {
  const { lib } = setup(t);
  const a = lib.create('A', bytes('d'));
  assert.throws(() => lib.remove('missing'), UserError);
  lib.remove(a.id);
  assert.throws(() => lib.remove(a.id), UserError);
});

test('restoreDeleted brings a scroll back to the end of the live list', t => {
  const { lib, dir } = setup(t);
  const a = lib.create('A', bytes('d'));
  lib.create('B', bytes('d'));
  lib.remove(a.id);
  lib.restoreDeleted(a.id);
  assert.deepEqual(scrollNames(lib), ['B', 'A']);
  assert.deepEqual(lib.deleted(), []);
  assert.deepEqual(scrollNames(new Library(dir)), ['B', 'A']);
});

test('restoreDeleted refuses live and unknown ids', t => {
  const { lib } = setup(t);
  const a = lib.create('A', bytes('d'));
  assert.throws(() => lib.restoreDeleted(a.id), UserError);
  assert.throws(() => lib.restoreDeleted('missing'), UserError);
});

// ---- library.json safety ----

test('a corrupt library.json is refused and never overwritten', t => {
  const { lib, dir } = setup(t);
  lib.create('A', bytes('d'));
  const path = join(dir, 'library.json');
  writeFileSync(path, '{ this is not json');
  const before = readFileSync(path);
  assert.throws(() => lib.list(), UserError);
  assert.throws(() => lib.create('B', bytes('d')), UserError);
  assert.throws(() => lib.setActive(null), UserError);
  assert.throws(() => lib.remove('x'), UserError);
  assert.deepEqual(readFileSync(path), before);
});

test('library.json with the wrong shape is refused and never overwritten', t => {
  const { lib, dir } = setup(t);
  const path = join(dir, 'library.json');
  const id = '11111111-1111-4111-8111-111111111111';
  const scroll = { id, name: 'A', note: '', createdAt: '2026-01-01T00:00:00.000Z', lastLoadedAt: null };
  const shapes: unknown[] = [
    [],
    'text',
    null,
    { format: 2, activeId: null, scrolls: [], deleted: [] },
    { format: 1, activeId: null, scrolls: 'nope', deleted: [] },
    { format: 1, activeId: null, scrolls: [], deleted: null },
    { format: 1, activeId: null, scrolls: [{ ...scroll, id: '../escape' }], deleted: [] },
    { format: 1, activeId: null, scrolls: [{ ...scroll, name: 5 }], deleted: [] },
    { format: 1, activeId: null, scrolls: [{ ...scroll, createdAt: 'not a date' }], deleted: [] },
    { format: 1, activeId: null, scrolls: [scroll, scroll], deleted: [] },
    { format: 1, activeId: null, scrolls: [scroll], deleted: [{ ...scroll }] },
    { format: 1, activeId: 'unknown-id', scrolls: [scroll], deleted: [] },
    { format: 1, activeId: id, scrolls: [], deleted: [scroll] },
    { format: 1, activeId: 7, scrolls: [scroll], deleted: [] },
  ];
  for (const shape of shapes) {
    const text = JSON.stringify(shape);
    writeFileSync(path, text);
    assert.throws(() => lib.list(), UserError, text);
    assert.throws(() => lib.create('B', bytes('d')), UserError, text);
    assert.equal(readFileSync(path, 'utf8'), text, 'the file is left as it was');
  }
});

test('library.json that cannot be read is refused without changes', t => {
  const { lib, dir } = setup(t);
  // A directory where library.json should be: reading it fails with EISDIR.
  mkdirSync(join(dir, 'library.json'));
  assert.throws(() => lib.list(), UserError);
});

// ---- backups ----

test('backup names the folder by local time and the reason slug, and writes the save then info.json', t => {
  const { lib, dir } = setup(t);
  const a = lib.create('Alpha', bytes('d'));
  const v = lib.backup(bytes('save bytes'), { scrollId: a.id, scrollName: 'Alpha', reason: 'Before loading another scroll!' });
  assert.equal(v.id, '2026-01-02_03-04-05_before-loading-another-scroll');
  assert.equal(v.scrollId, a.id);
  assert.equal(v.scrollName, 'Alpha');
  assert.equal(v.reason, 'Before loading another scroll!');
  assert.equal(v.createdAt, new Date(2026, 0, 2, 3, 4, 5).toISOString());
  assert.equal(v.sha256, sha256(bytes('save bytes')));
  assert.equal(v.size, 10);
  const folder = join(dir, 'backups', v.id);
  assert.equal(readFileSync(join(folder, 'ER0000.co2')).toString(), 'save bytes');
  const info = JSON.parse(readFileSync(join(folder, 'info.json'), 'utf8'));
  assert.equal(info.id, v.id);
  assert.equal(info.sha256, v.sha256);
  assert.deepEqual(readdirSync(folder).sort(), ['ER0000.co2', 'info.json']);
});

test('backup with an empty or punctuation-only reason uses the slug "backup"', t => {
  const { lib } = setup(t);
  const a = lib.create('Alpha', bytes('d'));
  const v1 = lib.backup(bytes('one'), { scrollId: a.id, scrollName: 'Alpha', reason: '' });
  const v2 = lib.backup(bytes('two'), { scrollId: a.id, scrollName: 'Alpha', reason: '  ?!  ' });
  assert.equal(v1.id, '2026-01-02_03-04-05_backup');
  assert.equal(v2.id, '2026-01-02_03-04-05_backup-2');
});

test('backup never overwrites: taken folder names get -2, -3, ...', t => {
  const { lib, dir } = setup(t);
  const a = lib.create('Alpha', bytes('d'));
  const info = { scrollId: a.id, scrollName: 'Alpha', reason: 'manual' };
  const ids = [lib.backup(bytes('1'), info).id, lib.backup(bytes('2'), info).id, lib.backup(bytes('3'), info).id];
  assert.deepEqual(ids, [
    '2026-01-02_03-04-05_manual',
    '2026-01-02_03-04-05_manual-2',
    '2026-01-02_03-04-05_manual-3',
  ]);
  assert.equal(readFileSync(join(dir, 'backups', ids[0], 'ER0000.co2')).toString(), '1');
});

test('a folder left without info.json still blocks its name; the backup takes the next one', t => {
  const { lib, dir } = setup(t);
  const a = lib.create('Alpha', bytes('d'));
  mkdirSync(join(dir, 'backups', '2026-01-02_03-04-05_manual'), { recursive: true });
  const v = lib.backup(bytes('x'), { scrollId: a.id, scrollName: 'Alpha', reason: 'manual' });
  assert.equal(v.id, '2026-01-02_03-04-05_manual-2');
  assert.deepEqual(lib.versions().map(x => x.id), [v.id], 'the folder without info.json is not a version');
});

test('backup dedupes: identical bytes as the newest version return it without a new folder', t => {
  const { lib, clock, dir } = setup(t);
  const a = lib.create('Alpha', bytes('d'));
  const info = { scrollId: a.id, scrollName: 'Alpha', reason: 'auto' };
  const first = lib.backup(bytes('same'), info);
  clock.t = new Date(2026, 0, 2, 4, 0, 0);
  const again = lib.backup(bytes('same'), info);
  assert.deepEqual(again, first);
  assert.equal(backupFolders(dir).length, 1);
  assert.equal(lib.versions().length, 1);
});

test('dedupe looks only at the newest version of the same scroll', t => {
  const { lib, clock } = setup(t);
  const a = lib.create('Alpha', bytes('d'));
  const b = lib.create('Beta', bytes('d'));
  const infoA = { scrollId: a.id, scrollName: 'Alpha', reason: 'auto' };
  const infoB = { scrollId: b.id, scrollName: 'Beta', reason: 'auto' };
  const a1 = lib.backup(bytes('A'), infoA);
  clock.t = new Date(2026, 0, 2, 3, 4, 6);
  const b1 = lib.backup(bytes('A'), infoB);
  assert.notEqual(b1.id, a1.id, 'same bytes for another scroll is a new version');
  clock.t = new Date(2026, 0, 2, 3, 4, 7);
  lib.backup(bytes('changed'), infoA);
  clock.t = new Date(2026, 0, 2, 3, 4, 8);
  const a3 = lib.backup(bytes('A'), infoA);
  assert.notEqual(a3.id, a1.id, 'an older identical version is not reused once a newer one exists');
  assert.equal(lib.versions(a.id).length, 3);
});

test('backup refuses an unknown scroll', t => {
  const { lib } = setup(t);
  assert.throws(() => lib.backup(bytes('d'), { scrollId: 'missing', scrollName: 'x', reason: 'r' }), UserError);
  assert.throws(() => lib.backup(bytes('d'), { scrollId: '../x', scrollName: 'x', reason: 'r' }), UserError);
});

test('backups of deleted scrolls are still allowed', t => {
  const { lib } = setup(t);
  const a = lib.create('Alpha', bytes('d'));
  lib.remove(a.id);
  const v = lib.backup(bytes('last'), { scrollId: a.id, scrollName: 'Alpha', reason: 'before delete' });
  assert.equal(lib.versions(a.id)[0].id, v.id);
});

test('versions sort newest first by createdAt, and the later backup wins a tie on a frozen clock', t => {
  const { lib, clock } = setup(t);
  const a = lib.create('Alpha', bytes('d'));
  const info = { scrollId: a.id, scrollName: 'Alpha', reason: 'tie' };
  const older = lib.backup(bytes('1'), info);
  clock.t = new Date(2026, 0, 1, 0, 0, 0);
  const earlier = lib.backup(bytes('2'), info);
  clock.t = new Date(2026, 0, 3, 0, 0, 0);
  const newest = lib.backup(bytes('3'), info);
  const frozen = lib.backup(bytes('4'), info);
  assert.deepEqual(lib.versions(a.id).map(v => v.sha256), [frozen, newest, older, earlier].map(v => v.sha256));
  assert.deepEqual(lib.versions(a.id).map(v => v.id)[0], frozen.id);
});

test('versions(scrollId) filters, and versions() lists all scrolls newest first', t => {
  const { lib, clock } = setup(t);
  const a = lib.create('Alpha', bytes('d'));
  const b = lib.create('Beta', bytes('d'));
  const va = lib.backup(bytes('a'), { scrollId: a.id, scrollName: 'Alpha', reason: 'x' });
  clock.t = new Date(2026, 0, 2, 3, 5, 0);
  const vb = lib.backup(bytes('b'), { scrollId: b.id, scrollName: 'Beta', reason: 'x' });
  assert.deepEqual(lib.versions().map(v => v.id), [vb.id, va.id]);
  assert.deepEqual(lib.versions(a.id).map(v => v.id), [va.id]);
  assert.deepEqual(lib.versions('missing'), []);
});

test('readVersion returns the verified bytes and the Version', t => {
  const { lib } = setup(t);
  const a = lib.create('Alpha', bytes('d'));
  const v = lib.backup(bytes('restore me'), { scrollId: a.id, scrollName: 'Alpha', reason: 'r' });
  const got = lib.readVersion(v.id);
  assert.deepEqual(got.version, v);
  assert.equal(got.data.toString(), 'restore me');
});

test('readVersion refuses unknown and traversal ids', t => {
  const { lib } = setup(t);
  const a = lib.create('Alpha', bytes('d'));
  lib.backup(bytes('x'), { scrollId: a.id, scrollName: 'Alpha', reason: 'r' });
  assert.throws(() => lib.readVersion('missing'), UserError);
  assert.throws(() => lib.readVersion('../scrolls'), UserError);
  assert.throws(() => lib.readVersion('../../library.json'), UserError);
});

test('readVersion detects a damaged backup by its sha256', t => {
  const { lib, dir } = setup(t);
  const a = lib.create('Alpha', bytes('d'));
  const v = lib.backup(bytes('precious'), { scrollId: a.id, scrollName: 'Alpha', reason: 'r' });
  writeFileSync(join(dir, 'backups', v.id, 'ER0000.co2'), bytes('PRECIOUS'));
  assert.throws(() => lib.readVersion(v.id), UserError, 'same size, different bytes');
  writeFileSync(join(dir, 'backups', v.id, 'ER0000.co2'), bytes('pre'));
  assert.throws(() => lib.readVersion(v.id), UserError, 'truncated');
  rmSync(join(dir, 'backups', v.id, 'ER0000.co2'));
  assert.throws(() => lib.readVersion(v.id), UserError, 'missing');
});

test('folders without a readable info.json are ignored everywhere', t => {
  const { lib, dir } = setup(t);
  const a = lib.create('Alpha', bytes('d'));
  const good = lib.backup(bytes('g'), { scrollId: a.id, scrollName: 'Alpha', reason: 'good' });
  const bare = join(dir, 'backups', '2020-01-01_00-00-00_bare');
  const broken = join(dir, 'backups', '2020-01-01_00-00-00_broken');
  const mismatch = join(dir, 'backups', '2020-01-01_00-00-00_mismatch');
  mkdirSync(bare, { recursive: true });
  mkdirSync(broken, { recursive: true });
  mkdirSync(mismatch, { recursive: true });
  writeFileSync(join(bare, 'ER0000.co2'), 'orphan');
  writeFileSync(join(broken, 'info.json'), '{ not json');
  writeFileSync(join(mismatch, 'info.json'), JSON.stringify({ ...good, id: 'someone-else' }));
  assert.deepEqual(lib.versions().map(v => v.id), [good.id]);
  assert.throws(() => lib.readVersion('2020-01-01_00-00-00_bare'), UserError);
  assert.throws(() => lib.readVersion('2020-01-01_00-00-00_broken'), UserError);
});

test('storageBytes counts every byte under backups/', t => {
  const { lib } = setup(t);
  const a = lib.create('Alpha', bytes('d'));
  assert.equal(lib.storageBytes(), 0);
  lib.backup(bytes('12345'), { scrollId: a.id, scrollName: 'Alpha', reason: 'r' });
  const withInfo = lib.storageBytes();
  assert.ok(withInfo > 5, 'includes info.json as well as the save');
  lib.backup(bytes('12345678'), { scrollId: a.id, scrollName: 'Alpha', reason: 'r' });
  assert.ok(lib.storageBytes() > withInfo + 8 - 1);
});

test('deleteOldVersions keeps the newest n per scroll and removes the rest', t => {
  const { lib, clock, dir } = setup(t);
  const a = lib.create('Alpha', bytes('d'));
  const b = lib.create('Beta', bytes('d'));
  const infoA = { scrollId: a.id, scrollName: 'Alpha', reason: 'r' };
  const infoB = { scrollId: b.id, scrollName: 'Beta', reason: 'r' };
  const aVersions = [1, 2, 3, 4].map(i => {
    clock.t = new Date(2026, 0, i, 0, 0, 0);
    return lib.backup(bytes(`a${i}`), infoA);
  });
  const bVersions = [1, 2].map(i => {
    clock.t = new Date(2026, 1, i, 0, 0, 0);
    return lib.backup(bytes(`b${i}`), infoB);
  });
  lib.deleteOldVersions(2);
  assert.deepEqual(lib.versions(a.id).map(v => v.id), [aVersions[3].id, aVersions[2].id]);
  assert.deepEqual(lib.versions(b.id).map(v => v.id), [bVersions[1].id, bVersions[0].id]);
  assert.equal(existsSync(join(dir, 'backups', aVersions[0].id)), false);
  assert.equal(existsSync(join(dir, 'backups', aVersions[3].id, 'ER0000.co2')), true);
});

test('deleteOldVersions with keep 1 keeps the single newest of each scroll', t => {
  const { lib, clock } = setup(t);
  const a = lib.create('Alpha', bytes('d'));
  const info = { scrollId: a.id, scrollName: 'Alpha', reason: 'r' };
  clock.t = new Date(2026, 0, 1);
  lib.backup(bytes('old'), info);
  clock.t = new Date(2026, 0, 5);
  const newest = lib.backup(bytes('new'), info);
  lib.deleteOldVersions(1);
  assert.deepEqual(lib.versions().map(v => v.id), [newest.id]);
});

test('deleteOldVersions refuses a keep count below 1 or not a whole number', t => {
  const { lib } = setup(t);
  const a = lib.create('Alpha', bytes('d'));
  const v = lib.backup(bytes('d'), { scrollId: a.id, scrollName: 'Alpha', reason: 'r' });
  for (const n of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '2' as unknown as number]) {
    assert.throws(() => lib.deleteOldVersions(n), UserError, String(n));
  }
  assert.deepEqual(lib.versions().map(x => x.id), [v.id]);
});

test('deleteOldVersions never touches folders without a valid info.json or anything outside backups/', t => {
  const { lib, dir } = setup(t);
  const a = lib.create('Alpha', bytes('d'));
  lib.backup(bytes('x'), { scrollId: a.id, scrollName: 'Alpha', reason: 'r' });
  const orphan = join(dir, 'backups', '2019-01-01_00-00-00_orphan');
  mkdirSync(orphan, { recursive: true });
  writeFileSync(join(orphan, 'ER0000.co2'), 'keep');
  lib.deleteOldVersions(1);
  assert.equal(readFileSync(join(orphan, 'ER0000.co2'), 'utf8'), 'keep');
  assert.equal(existsSync(join(dir, 'scrolls')), true, 'scroll files are untouched');
});

test('a deleted scroll keeps its backups and they are still pruned by deleteOldVersions', t => {
  const { lib, clock } = setup(t);
  const a = lib.create('Alpha', bytes('d'));
  const info = { scrollId: a.id, scrollName: 'Alpha', reason: 'r' };
  clock.t = new Date(2026, 0, 1);
  lib.backup(bytes('1'), info);
  clock.t = new Date(2026, 0, 2);
  lib.backup(bytes('2'), info);
  lib.remove(a.id);
  assert.equal(lib.versions(a.id).length, 2);
  lib.deleteOldVersions(1);
  assert.equal(lib.versions(a.id).length, 1);
});

test('a save that belongs to no scroll can be backed up', async () => {
  const { UNATTACHED, Library } = await import('../src/core/library.ts');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const lib = new Library(mkdtempSync(join(tmpdir(), 'elditron-')));
  const v = lib.backup(Buffer.from('x'), { scrollId: UNATTACHED, scrollName: 'Live save', reason: 'At startup' });
  if (lib.readVersion(v.id).data.toString() !== 'x') throw new Error('backup unreadable');
});
