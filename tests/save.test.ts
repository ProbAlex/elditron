import { test } from 'node:test';
import assert from 'node:assert';
import { createHash } from 'node:crypto';
import {
  LAYOUT as L,
  assertValidSave,
  parseSave,
  copyCharacter,
  deleteCharacter,
  swapSlots,
  emptySave,
  convertSteamId,
} from '../src/core/save.ts';
import { UserError } from '../src/core/types.ts';
import { makeSave, sealSave } from './fixture.ts';

const ID1 = '76561190000000001';
const ID2 = '76561198000000042';
const ALPHA = { slot: 0, name: 'Alpha', level: 50, seconds: 3600 };
const BRAVO = { slot: 4, name: 'Bravo', level: 120, seconds: 99999 };
const CHARLIE = { slot: 9, name: 'Charlie', level: 1, seconds: 42 };

const slotStart = (slot: number) => L.slotStart + slot * L.slotStride;
const slotData = (buf: Buffer, slot: number) => buf.subarray(slotStart(slot) + 16, slotStart(slot) + 16 + L.slotSize);
const menuData = L.menuStart + 16;
const summaryStart = (slot: number) => menuData + L.summaryOffset + slot * L.summaryStride;
const summary = (buf: Buffer, slot: number) => buf.subarray(summaryStart(slot), summaryStart(slot) + L.summaryStride);
const active = (buf: Buffer, slot: number) => buf[menuData + L.activeOffset + slot];
const idBytes = (id: string) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(id)); return b; };
const md5 = (b: Buffer) => createHash('md5').update(b).digest();

/** Asserts that fn throws a UserError whose message matches the pattern. */
function assertUserError(fn: () => unknown, pattern: RegExp): void {
  assert.throws(fn, (err: unknown) => err instanceof UserError && pattern.test(err.message));
}

/** Asserts that `buf` is unchanged since `snapshot` was taken. */
function assertUnchanged(buf: Buffer, snapshot: Buffer): void {
  assert.ok(buf.equals(snapshot), 'input buffer was mutated');
}

/** A save with one character in slot 0 and one in slot 4, using the given Steam ID. */
const twoCharSave = (id = ID1) => makeSave([ALPHA, BRAVO], id);

// ---- assertValidSave ----------------------------------------------------

test('assertValidSave accepts a well-formed save', () => {
  assert.doesNotThrow(() => assertValidSave(makeSave([ALPHA], ID1)));
  assert.doesNotThrow(() => assertValidSave(makeSave()));
});

test('assertValidSave rejects a save of the wrong length', () => {
  const good = makeSave();
  assertUserError(() => assertValidSave(good.subarray(0, L.fileSize - 1)), /wrong size/);
  assertUserError(() => assertValidSave(Buffer.concat([good, Buffer.alloc(1)])), /wrong size/);
});

test('assertValidSave rejects a file without the BND4 signature', () => {
  const buf = makeSave();
  buf.write('XXXX', 0, 'latin1');
  assertUserError(() => assertValidSave(buf), /not an Elden Ring save/);
});

test('assertValidSave rejects a non-buffer', () => {
  assertUserError(() => assertValidSave('not a save' as unknown as Buffer), /not a file/);
});

test('assertValidSave names the slot whose data was changed', () => {
  const buf = makeSave([ALPHA]);
  buf[slotStart(4) + 16 + 1234] ^= 0xff;
  assertUserError(() => assertValidSave(buf), /slot 5/);
});

test('assertValidSave rejects a slot whose stored MD5 is wrong', () => {
  const buf = makeSave([ALPHA]);
  buf[slotStart(2)] ^= 0x01;
  assertUserError(() => assertValidSave(buf), /slot 3/);
});

test('assertValidSave rejects a changed menu section', () => {
  const buf = makeSave([ALPHA]);
  buf[menuData + L.summaryOffset + 5] ^= 0x01;
  assertUserError(() => assertValidSave(buf), /menu/);
});

test('assertValidSave rejects a changed regulation section', () => {
  const buf = makeSave([ALPHA]);
  buf[L.regulationStart + 16 + 100000] ^= 0x01;
  assertUserError(() => assertValidSave(buf), /regulation/);
});

// ---- parseSave ----------------------------------------------------------

test('parseSave returns the Steam ID and only the in-use slots', () => {
  const info = parseSave(makeSave([CHARLIE, ALPHA, BRAVO], ID1));
  assert.strictEqual(info.steamId, ID1);
  assert.deepStrictEqual(info.characters, [
    { slot: 0, name: 'Alpha', level: 50, seconds: 3600 },
    { slot: 4, name: 'Bravo', level: 120, seconds: 99999 },
    { slot: 9, name: 'Charlie', level: 1, seconds: 42 },
  ]);
});

test('parseSave returns no characters for an empty save', () => {
  const info = parseSave(makeSave([], ID2));
  assert.strictEqual(info.steamId, ID2);
  assert.deepStrictEqual(info.characters, []);
});

test('parseSave validates its input', () => {
  const buf = makeSave([ALPHA]);
  buf[L.fileSize - 1] ^= 0x01;
  assertUserError(() => parseSave(buf), /regulation/);
});

// ---- copyCharacter ------------------------------------------------------

test('copyCharacter copies within one save and keeps the Steam ID', () => {
  const src = twoCharSave();
  const snapshot = Buffer.from(src);
  const out = copyCharacter(src, 0, src, 2);
  assertValidSave(out);
  assertUnchanged(src, snapshot);
  assert.ok(slotData(out, 2).equals(slotData(src, 0)));
  assert.ok(summary(out, 2).equals(summary(src, 0)));
  assert.strictEqual(active(out, 2), 1);
  assert.deepStrictEqual(parseSave(out).characters.map((c) => c.slot), [0, 2, 4]);
  assert.strictEqual(parseSave(out).steamId, ID1);
});

test('copyCharacter between saves with the same Steam ID copies the slot byte for byte', () => {
  const src = makeSave([ALPHA], ID1);
  const dst = makeSave([], ID1);
  const out = copyCharacter(src, 0, dst, 3);
  assertValidSave(out);
  assert.ok(slotData(out, 3).equals(slotData(src, 0)));
  assert.ok(summary(out, 3).equals(summary(src, 0)));
});

test('copyCharacter moves a character between saves with different Steam IDs', () => {
  const src = makeSave([ALPHA], ID1);
  const dst = makeSave([BRAVO], ID2);
  const srcSnapshot = Buffer.from(src);
  const dstSnapshot = Buffer.from(dst);

  const out = copyCharacter(src, 0, dst, 1);
  assertValidSave(out);
  assertUnchanged(src, srcSnapshot);
  assertUnchanged(dst, dstSnapshot);

  const info = parseSave(out);
  assert.strictEqual(info.steamId, ID2, 'destination menu Steam ID must not change');
  assert.deepStrictEqual(info.characters, [
    { slot: 1, name: 'Alpha', level: 50, seconds: 3600 },
    { slot: 4, name: 'Bravo', level: 120, seconds: 99999 },
  ]);

  const copied = slotData(out, 1);
  assert.ok(copied.subarray(0x1000, 0x1008).equals(idBytes(ID2)), 'Steam ID at 0x1000 was not rewritten');
  assert.strictEqual(copied.indexOf(idBytes(ID1)), -1, 'old Steam ID bytes remain in the copied slot');
  assert.strictEqual(copied[0x2000], 'A'.charCodeAt(0), 'non-ID slot data was altered');
  assert.ok(summary(out, 1).equals(summary(src, 0)));
});

test('copyCharacter rewrites every occurrence of the old Steam ID, including unaligned ones', () => {
  const src = makeSave([ALPHA], ID1);
  const sData = slotStart(0) + 16;
  const old = idBytes(ID1);
  old.copy(src, sData + 0x1001); // unaligned
  old.copy(src, sData + 0x5000); // aligned, far away
  sealSave(src);

  const out = copyCharacter(src, 0, makeSave([], ID2), 0);
  const copied = slotData(out, 0);
  assert.strictEqual(copied.indexOf(old), -1);
  assert.ok(copied.subarray(0x1001, 0x1009).equals(idBytes(ID2)));
  assert.ok(copied.subarray(0x5000, 0x5008).equals(idBytes(ID2)));
});

test('copyCharacter refuses an empty source slot', () => {
  const src = makeSave([ALPHA]);
  const dst = makeSave([]);
  assertUserError(() => copyCharacter(src, 1, dst, 0), /empty/);
});

test('copyCharacter refuses to overwrite an occupied destination slot', () => {
  const src = makeSave([ALPHA], ID1);
  const dst = makeSave([BRAVO], ID1);
  const dstSnapshot = Buffer.from(dst);
  assertUserError(() => copyCharacter(src, 0, dst, 4), /not empty/);
  assertUnchanged(dst, dstSnapshot);
});

test('copyCharacter refuses to copy a slot onto itself in one save', () => {
  const src = makeSave([ALPHA]);
  assertUserError(() => copyCharacter(src, 0, src, 0), /not empty/);
});

test('copyCharacter refuses bad slot indices', () => {
  const src = makeSave([ALPHA]);
  const dst = makeSave([]);
  for (const bad of [-1, 10, 1.5, NaN, '0', undefined]) {
    assertUserError(() => copyCharacter(src, bad as number, dst, 0), /whole number from 1 to 10/);
    assertUserError(() => copyCharacter(src, 0, dst, bad as number), /whole number from 1 to 10/);
  }
});

test('copyCharacter refuses an invalid save', () => {
  const src = makeSave([ALPHA]);
  const dst = makeSave([]);
  src[slotStart(0) + 20] ^= 0x01;
  assertUserError(() => copyCharacter(src, 0, dst, 0), /slot 1/);
});

// ---- deleteCharacter ----------------------------------------------------

test('deleteCharacter clears the slot data, summary and active flag', () => {
  const buf = twoCharSave();
  const snapshot = Buffer.from(buf);
  const out = deleteCharacter(buf, 4);
  assertValidSave(out);
  assertUnchanged(buf, snapshot);
  assert.ok(slotData(out, 4).every((b) => b === 0), 'slot data not zeroed');
  assert.ok(summary(out, 4).every((b) => b === 0), 'summary not zeroed');
  assert.strictEqual(active(out, 4), 0);
  assert.deepStrictEqual(parseSave(out).characters.map((c) => c.slot), [0]);
  assert.ok(slotData(out, 0).equals(slotData(buf, 0)), 'other slots changed');
});

test('deleteCharacter refuses an empty slot', () => {
  const buf = twoCharSave();
  assertUserError(() => deleteCharacter(buf, 1), /empty/);
});

test('deleteCharacter refuses bad slot indices and invalid saves', () => {
  const buf = twoCharSave();
  assertUserError(() => deleteCharacter(buf, 10), /whole number/);
  assertUserError(() => deleteCharacter(buf, -1), /whole number/);
  const bad = Buffer.from(buf);
  bad[L.menuStart + 1] ^= 0x01;
  assertUserError(() => deleteCharacter(bad, 0), /menu/);
});

// ---- swapSlots ----------------------------------------------------------

test('swapSlots exchanges two in-use slots, data, summary and active flags', () => {
  const buf = twoCharSave();
  const snapshot = Buffer.from(buf);
  const out = swapSlots(buf, 0, 4);
  assertValidSave(out);
  assertUnchanged(buf, snapshot);
  assert.ok(slotData(out, 0).equals(slotData(buf, 4)));
  assert.ok(slotData(out, 4).equals(slotData(buf, 0)));
  assert.ok(summary(out, 0).equals(summary(buf, 4)));
  assert.ok(summary(out, 4).equals(summary(buf, 0)));
  assert.deepStrictEqual(parseSave(out).characters.map((c) => [c.slot, c.name]), [
    [0, 'Bravo'],
    [4, 'Alpha'],
  ]);
});

test('swapSlots moves a character into an empty slot', () => {
  const buf = makeSave([ALPHA]);
  const out = swapSlots(buf, 0, 7);
  assertValidSave(out);
  assert.strictEqual(active(out, 0), 0);
  assert.strictEqual(active(out, 7), 1);
  assert.ok(slotData(out, 7).equals(slotData(buf, 0)));
  assert.ok(summary(out, 7).equals(summary(buf, 0)));
  assert.ok(slotData(out, 0).every((b) => b === 0));
  assert.ok(summary(out, 0).every((b) => b === 0));
});

test('swapSlots refuses equal slots, two empty slots and bad indices', () => {
  const buf = twoCharSave();
  assertUserError(() => swapSlots(buf, 4, 4), /different/);
  assertUserError(() => swapSlots(buf, 1, 2), /both slots are empty/i);
  assertUserError(() => swapSlots(buf, 0, 10), /whole number/);
  assertUserError(() => swapSlots(buf, 1.5, 0), /whole number/);
});

// ---- emptySave ----------------------------------------------------------

test('emptySave clears all ten slots and keeps the rest of the save', () => {
  const buf = makeSave([ALPHA, BRAVO, CHARLIE], ID2);
  const snapshot = Buffer.from(buf);
  const out = emptySave(buf);
  assertValidSave(out);
  assertUnchanged(buf, snapshot);

  const info = parseSave(out);
  assert.strictEqual(info.steamId, ID2);
  assert.deepStrictEqual(info.characters, []);
  for (let slot = 0; slot < 10; slot++) {
    assert.ok(slotData(out, slot).every((b) => b === 0), `slot ${slot} data not zeroed`);
    assert.ok(summary(out, slot).every((b) => b === 0), `slot ${slot} summary not zeroed`);
  }

  // Menu bytes outside the active flags and summaries (settings, Steam ID) are untouched.
  const expectedMenu = Buffer.from(buf.subarray(menuData, menuData + L.menuSize));
  expectedMenu.fill(0, L.activeOffset, L.activeOffset + 10);
  expectedMenu.fill(0, L.summaryOffset, L.summaryOffset + 10 * L.summaryStride);
  assert.ok(out.subarray(menuData, menuData + L.menuSize).equals(expectedMenu));

  const regulation = (b: Buffer) => b.subarray(L.regulationStart, L.regulationStart + 16 + L.regulationSize);
  assert.ok(regulation(out).equals(regulation(buf)));
});

test('emptySave validates its input', () => {
  const buf = makeSave([ALPHA]);
  buf.write('BAD!', 0, 'latin1');
  assertUserError(() => emptySave(buf), /not an Elden Ring save/);
});

// ---- convertSteamId -----------------------------------------------------

test('convertSteamId sets the menu ID and rewrites the ID in every in-use slot', () => {
  const buf = makeSave([ALPHA, BRAVO], ID1);
  const snapshot = Buffer.from(buf);
  const out = convertSteamId(buf, ID2);
  assertValidSave(out);
  assertUnchanged(buf, snapshot);
  assert.strictEqual(parseSave(out).steamId, ID2);
  for (const slot of [0, 4]) {
    const data = slotData(out, slot);
    assert.strictEqual(data.indexOf(idBytes(ID1)), -1, `slot ${slot} still has the old ID`);
    assert.ok(data.subarray(0x1000, 0x1008).equals(idBytes(ID2)), `slot ${slot} has no new ID`);
    assert.strictEqual(data[0x2000], slot === 0 ? 'A'.charCodeAt(0) : 'B'.charCodeAt(0), 'non-ID slot data was altered');
  }
  assert.deepStrictEqual(parseSave(out).characters.map((c) => c.name), ['Alpha', 'Bravo']);
});

test('convertSteamId accepts the same ID and leaves a save valid', () => {
  const buf = makeSave([ALPHA], ID1);
  const out = convertSteamId(buf, ID1);
  assertValidSave(out);
  assert.ok(out.equals(buf));
});

test('convertSteamId refuses anything that is not a decimal Steam ID', () => {
  const buf = makeSave([ALPHA], ID1);
  for (const bad of ['', '7656119x', '-1', '1.5', ' 76561190000000001', '0x10', '18446744073709551616']) {
    assertUserError(() => convertSteamId(buf, bad), /Steam ID/);
  }
});

test('convertSteamId validates its input save', () => {
  const buf = makeSave([ALPHA], ID1);
  buf[L.regulationStart + 16] ^= 0x01;
  assertUserError(() => convertSteamId(buf, ID2), /regulation/);
});

// ---- cross-cutting: every output is a valid save with untouched sections ----

test('outputs pass assertValidSave and keep the unchanged sections byte-identical', () => {
  const buf = twoCharSave();
  const regulation = (b: Buffer) => b.subarray(L.regulationStart, L.regulationStart + 16 + L.regulationSize);
  const outputs = [
    copyCharacter(buf, 0, buf, 7),
    deleteCharacter(buf, 0),
    swapSlots(buf, 4, 9),
    emptySave(buf),
    convertSteamId(buf, ID2),
  ];
  for (const out of outputs) {
    assert.doesNotThrow(() => assertValidSave(out));
    assert.ok(regulation(out).equals(regulation(buf)));
    assert.strictEqual(out.length, L.fileSize);
  }
  // Slot 4 is untouched by deleting slot 0, so its stored MD5 is unchanged too.
  assert.ok(outputs[1].subarray(slotStart(4), slotStart(4) + 16).equals(buf.subarray(slotStart(4), slotStart(4) + 16)));
  assert.ok(md5(slotData(outputs[1], 4)).equals(buf.subarray(slotStart(4), slotStart(4) + 16)));
});
