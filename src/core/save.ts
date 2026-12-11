// Elden Ring PC save format (.sl2 / .co2). All functions are pure: inputs are never mutated.
import { createHash } from 'node:crypto';
import { SLOT_COUNT, UserError } from './types.ts';
import type { Character, SaveInfo } from './types.ts';

export const LAYOUT = {
  fileSize: 28967888,
  magic: 'BND4',
  slotStart: 0x300,        // slot i: 16-byte MD5 at slotStart + i*slotStride, then slotSize bytes of data
  slotStride: 0x280010,
  slotSize: 0x280000,
  menuStart: 0x19003a0,    // USER_DATA010: 16-byte MD5, then menuSize bytes
  menuSize: 0x60000,
  regulationStart: 0x19603b0, // USER_DATA011: 16-byte MD5, then regulationSize bytes
  regulationSize: 0x240010,
  // offsets inside the USER_DATA010 data
  steamIdOffset: 4,        // u64 LE
  activeOffset: 0x1954,    // 10 bytes, 1 = slot in use
  summaryOffset: 0x195e,   // 10 entries of summaryStride
  summaryStride: 0x24c,
  summaryNameBytes: 34,    // UTF-16LE, NUL terminated
  summaryLevelOffset: 0x22,   // u32 LE
  summarySecondsOffset: 0x26, // u32 LE
} as const;

const HEADER = 16; // every section starts with its 16-byte MD5
const MENU_DATA = LAYOUT.menuStart + HEADER;

// ---- helpers: positions -------------------------------------------------

const slotHeader = (slot: number): number => LAYOUT.slotStart + slot * LAYOUT.slotStride;
const slotData = (slot: number): number => slotHeader(slot) + HEADER;
const summaryAt = (slot: number): number => MENU_DATA + LAYOUT.summaryOffset + slot * LAYOUT.summaryStride;
const activeAt = (slot: number): number => MENU_DATA + LAYOUT.activeOffset + slot;

// ---- helpers: checksums -------------------------------------------------

function md5(data: Uint8Array): Buffer {
  return createHash('md5').update(data).digest();
}

/** Writes the MD5 of a section's data into its 16-byte header. */
function sealSection(buf: Buffer, start: number, size: number): void {
  md5(buf.subarray(start + HEADER, start + HEADER + size)).copy(buf, start);
}

function sealSlot(buf: Buffer, slot: number): void {
  sealSection(buf, slotHeader(slot), LAYOUT.slotSize);
}

function sealMenu(buf: Buffer): void {
  sealSection(buf, LAYOUT.menuStart, LAYOUT.menuSize);
}

function checkSection(buf: Buffer, start: number, size: number, what: string): void {
  const stored = buf.subarray(start, start + HEADER);
  const actual = md5(buf.subarray(start + HEADER, start + HEADER + size));
  if (!stored.equals(actual)) {
    throw new UserError(`The ${what} checksum does not match its data, so the save is corrupted or was edited outside the game.`);
  }
}

// ---- helpers: reading and writing ---------------------------------------

function checkSlot(slot: number): void {
  if (!Number.isInteger(slot) || slot < 0 || slot >= SLOT_COUNT) {
    throw new UserError(`A slot must be a whole number from 0 to ${SLOT_COUNT - 1}, not ${String(slot)}.`);
  }
}

function isInUse(buf: Buffer, slot: number): boolean {
  return buf[activeAt(slot)] === 1;
}

function steamIdBytes(buf: Buffer): Buffer {
  return Buffer.from(buf.subarray(MENU_DATA + LAYOUT.steamIdOffset, MENU_DATA + LAYOUT.steamIdOffset + 8));
}

function readName(buf: Buffer, at: number): string {
  const maxUnits = (LAYOUT.summaryNameBytes - 2) / 2; // room for the NUL terminator
  let units = 0;
  while (units < maxUnits && buf.readUInt16LE(at + units * 2) !== 0) units++;
  return buf.toString('utf16le', at, at + units * 2);
}

/** Parses a decimal Steam ID string into its 8-byte little-endian form. */
function steamIdToBytes(steamId: string): Buffer {
  if (typeof steamId !== 'string' || !/^\d+$/.test(steamId)) {
    throw new UserError(`A Steam ID must be a string of digits, such as 76561190000000001, not ${JSON.stringify(steamId)}.`);
  }
  const value = BigInt(steamId);
  if (value > BigInt('0xffffffffffffffff')) {
    throw new UserError('That Steam ID is too large to fit in 64 bits.');
  }
  const out = Buffer.alloc(8);
  out.writeBigUInt64LE(value);
  return out;
}

/** Replaces every occurrence of `from` in `data` with `to`. Occurrences are found before any write. */
function replaceSteamId(data: Buffer, from: Buffer, to: Buffer): void {
  const hits: number[] = [];
  for (let at = data.indexOf(from); at !== -1; at = data.indexOf(from, at + 1)) hits.push(at);
  for (const at of hits) to.copy(data, at);
}

/** Empties one slot: data, summary and active flag. Does not reseal. */
function clearSlot(buf: Buffer, slot: number): void {
  buf.fill(0, slotData(slot), slotData(slot) + LAYOUT.slotSize);
  buf.fill(0, summaryAt(slot), summaryAt(slot) + LAYOUT.summaryStride);
  buf[activeAt(slot)] = 0;
}

// ---- public API ---------------------------------------------------------

/** Throws UserError if size, magic or any MD5 (10 slots, menu, regulation) is wrong. */
export function assertValidSave(buf: Buffer): void {
  if (!Buffer.isBuffer(buf)) {
    throw new UserError('The save data is not a file.');
  }
  if (buf.length !== LAYOUT.fileSize) {
    throw new UserError(`The save is ${buf.length} bytes, but an Elden Ring save must be exactly ${LAYOUT.fileSize} bytes. The file may be truncated or not a save.`);
  }
  if (buf.toString('latin1', 0, 4) !== LAYOUT.magic) {
    throw new UserError('The file does not start with the BND4 signature, so it is not an Elden Ring save.');
  }
  for (let slot = 0; slot < SLOT_COUNT; slot++) {
    checkSection(buf, slotHeader(slot), LAYOUT.slotSize, `slot ${slot}`);
  }
  checkSection(buf, LAYOUT.menuStart, LAYOUT.menuSize, 'menu (USER_DATA010)');
  checkSection(buf, LAYOUT.regulationStart, LAYOUT.regulationSize, 'regulation (USER_DATA011)');
}

/** Validates, then returns the Steam ID (decimal string) and the in-use slots. */
export function parseSave(buf: Buffer): SaveInfo {
  assertValidSave(buf);
  const steamId = buf.readBigUInt64LE(MENU_DATA + LAYOUT.steamIdOffset).toString();
  const characters: Character[] = [];
  for (let slot = 0; slot < SLOT_COUNT; slot++) {
    if (!isInUse(buf, slot)) continue;
    const at = summaryAt(slot);
    characters.push({
      slot,
      name: readName(buf, at),
      level: buf.readUInt32LE(at + LAYOUT.summaryLevelOffset),
      seconds: buf.readUInt32LE(at + LAYOUT.summarySecondsOffset),
    });
  }
  return { steamId, characters };
}

/** Copy a character into an empty slot of dst. Rewrites the Steam ID inside the slot if the saves differ. */
export function copyCharacter(src: Buffer, srcSlot: number, dst: Buffer, dstSlot: number): Buffer {
  assertValidSave(src);
  assertValidSave(dst);
  checkSlot(srcSlot);
  checkSlot(dstSlot);
  if (!isInUse(src, srcSlot)) {
    throw new UserError(`Slot ${srcSlot} in the source save is empty, so there is no character to copy.`);
  }
  if (dst[activeAt(dstSlot)] !== 0) {
    throw new UserError(`Slot ${dstSlot} in the destination save is not empty. Delete the character there first; copying will not overwrite it.`);
  }

  const out = Buffer.from(dst);
  src.copy(out, slotData(dstSlot), slotData(srcSlot), slotData(srcSlot) + LAYOUT.slotSize);
  src.copy(out, summaryAt(dstSlot), summaryAt(srcSlot), summaryAt(srcSlot) + LAYOUT.summaryStride);
  out[activeAt(dstSlot)] = 1;

  const fromId = steamIdBytes(src);
  const toId = steamIdBytes(dst);
  if (!fromId.equals(toId)) {
    replaceSteamId(out.subarray(slotData(dstSlot), slotData(dstSlot) + LAYOUT.slotSize), fromId, toId);
  }

  sealSlot(out, dstSlot);
  sealMenu(out);
  return out;
}

/** Clear a slot: zero its data and summary, unset its active flag, fix checksums. */
export function deleteCharacter(buf: Buffer, slot: number): Buffer {
  assertValidSave(buf);
  checkSlot(slot);
  if (!isInUse(buf, slot)) {
    throw new UserError(`Slot ${slot} is empty, so there is no character to delete.`);
  }
  const out = Buffer.from(buf);
  clearSlot(out, slot);
  sealSlot(out, slot);
  sealMenu(out);
  return out;
}

/** Exchange two slots within one save. Either may be empty (that is a move), but not both. */
export function swapSlots(buf: Buffer, a: number, b: number): Buffer {
  assertValidSave(buf);
  checkSlot(a);
  checkSlot(b);
  if (a === b) {
    throw new UserError('Pick two different slots to swap.');
  }
  if (!isInUse(buf, a) && !isInUse(buf, b)) {
    throw new UserError('Both slots are empty, so there is nothing to swap.');
  }

  const out = Buffer.from(buf);
  const exchange = (x: number, y: number, len: number): void => {
    const saved = Buffer.from(out.subarray(x, x + len));
    out.copy(out, x, y, y + len);
    saved.copy(out, y);
  };
  exchange(slotData(a), slotData(b), LAYOUT.slotSize);
  exchange(summaryAt(a), summaryAt(b), LAYOUT.summaryStride);
  const activeA = out[activeAt(a)];
  out[activeAt(a)] = out[activeAt(b)];
  out[activeAt(b)] = activeA;

  sealSlot(out, a);
  sealSlot(out, b);
  sealMenu(out);
  return out;
}

/** Same save with every character cleared. Game settings are kept. */
export function emptySave(template: Buffer): Buffer {
  assertValidSave(template);
  const out = Buffer.from(template);
  for (let slot = 0; slot < SLOT_COUNT; slot++) {
    clearSlot(out, slot);
    sealSlot(out, slot);
  }
  sealMenu(out);
  return out;
}

/** Re-own a save: set the menu Steam ID and replace the old ID bytes in every in-use slot. */
export function convertSteamId(buf: Buffer, steamId: string): Buffer {
  assertValidSave(buf);
  const newId = steamIdToBytes(steamId);
  const oldId = steamIdBytes(buf);
  const out = Buffer.from(buf);
  newId.copy(out, MENU_DATA + LAYOUT.steamIdOffset);
  for (let slot = 0; slot < SLOT_COUNT; slot++) {
    if (!isInUse(out, slot)) continue;
    replaceSteamId(out.subarray(slotData(slot), slotData(slot) + LAYOUT.slotSize), oldId, newId);
    sealSlot(out, slot);
  }
  sealMenu(out);
  return out;
}
