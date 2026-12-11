// Builds synthetic saves with the real layout, so tests never need a real one.
import { createHash } from 'node:crypto';
import { LAYOUT as L } from '../src/core/save.ts';

export interface FakeChar { slot: number; name: string; level: number; seconds: number }
const md5 = (b: Buffer) => createHash('md5').update(b).digest();

export function sealSave(buf: Buffer): Buffer {
  const seal = (start: number, size: number) => md5(buf.subarray(start + 16, start + 16 + size)).copy(buf, start);
  for (let i = 0; i < 10; i++) seal(L.slotStart + i * L.slotStride, L.slotSize);
  seal(L.menuStart, L.menuSize);
  seal(L.regulationStart, L.regulationSize);
  return buf;
}

/** Each in-use slot holds the Steam ID at 0x1000 and a recognisable byte (name's first char code) at 0x2000. */
export function makeSave(chars: FakeChar[] = [], steamId = '76561190000000001'): Buffer {
  const buf = Buffer.alloc(L.fileSize);
  buf.write(L.magic, 0, 'latin1');
  const menu = L.menuStart + 16;
  buf.writeBigUInt64LE(BigInt(steamId), menu + L.steamIdOffset);
  for (const c of chars) {
    const data = L.slotStart + c.slot * L.slotStride + 16;
    buf.writeUInt32LE(262, data);
    buf.writeBigUInt64LE(BigInt(steamId), data + 0x1000);
    buf.fill(c.name.charCodeAt(0), data + 0x2000, data + 0x2100);
    buf[menu + L.activeOffset + c.slot] = 1;
    const s = menu + L.summaryOffset + c.slot * L.summaryStride;
    buf.write(c.name, s, L.summaryNameBytes - 2, 'utf16le');
    buf.writeUInt32LE(c.level, s + L.summaryLevelOffset);
    buf.writeUInt32LE(c.seconds, s + L.summarySecondsOffset);
  }
  return sealSave(buf);
}
