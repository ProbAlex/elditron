// Elden Ring PC save format (.sl2 / .co2). All functions are pure: inputs are never mutated.
import type { SaveInfo } from './types.ts';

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

const todo = (): never => { throw new Error('not implemented'); };

/** Throws UserError if size, magic or any MD5 (10 slots, menu, regulation) is wrong. */
export function assertValidSave(_buf: Buffer): void { todo(); }
/** Validates, then returns the Steam ID (decimal string) and the in-use slots. */
export function parseSave(_buf: Buffer): SaveInfo { return todo(); }
/** Copy a character into an empty slot of dst. Rewrites the Steam ID inside the slot if the saves differ. */
export function copyCharacter(_src: Buffer, _srcSlot: number, _dst: Buffer, _dstSlot: number): Buffer { return todo(); }
/** Clear a slot: zero its data and summary, unset its active flag, fix checksums. */
export function deleteCharacter(_buf: Buffer, _slot: number): Buffer { return todo(); }
/** Exchange two slots within one save. Either may be empty (that is a move), but not both. */
export function swapSlots(_buf: Buffer, _a: number, _b: number): Buffer { return todo(); }
/** Same save with every character cleared. Game settings are kept. */
export function emptySave(_template: Buffer): Buffer { return todo(); }
/** Re-own a save: set the menu Steam ID and replace the old ID bytes in every in-use slot. */
export function convertSteamId(_buf: Buffer, _steamId: string): Buffer { return todo(); }
