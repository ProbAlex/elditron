// Scrolls and their version history, stored under one folder (normally ~/Documents/Elditron):
//   library.json            order, names, notes, dates, activeId
//   scrolls/<id>.co2        one file per scroll
//   backups/<stamp>_<slug>/ER0000.co2 + info.json   (info.json holds a Version)
// Synchronous on purpose. Does not parse save files.
import type { Scroll, Version } from './types.ts';

const todo = (): never => { throw new Error('not implemented'); };

export class Library {
  readonly home: string;
  constructor(home: string, _now: () => Date = () => new Date()) { this.home = home; }

  /** Live (not deleted) scrolls in user order. */
  list(): Scroll[] { return todo(); }
  deleted(): Scroll[] { return todo(); }
  /** Finds live or deleted scrolls; throws UserError if unknown. */
  get(_id: string): Scroll { return todo(); }
  activeId(): string | null { return todo(); }
  setActive(_id: string | null): void { todo(); }
  /** Append a new scroll holding data. Blank names are rejected with UserError; names are trimmed, max 60 chars. */
  create(_name: string, _data: Buffer): Scroll { return todo(); }
  /** New scroll "<name> copy" with the same data and note, placed right after the original. */
  duplicate(_id: string): Scroll { return todo(); }
  rename(_id: string, _name: string): void { todo(); }
  setNote(_id: string, _note: string): void { todo(); }
  /** ids must be exactly the live scroll ids, in the new order. */
  reorder(_ids: string[]): void { todo(); }
  markLoaded(_id: string): void { todo(); }
  filePath(_id: string): string { return todo(); }
  read(_id: string): Buffer { return todo(); }
  write(_id: string, _data: Buffer): void { todo(); }
  /** Soft delete: the file stays so it can be restored. The active scroll cannot be removed (UserError). */
  remove(_id: string): void { todo(); }
  restoreDeleted(_id: string): void { todo(); }

  /** Store a dated copy. If the newest version of this scroll has identical bytes, return it instead. */
  backup(_data: Buffer, _info: { scrollId: string; scrollName: string; reason: string }): Version { return todo(); }
  /** Newest first. Omit scrollId for all. */
  versions(_scrollId?: string): Version[] { return todo(); }
  readVersion(_versionId: string): { version: Version; data: Buffer } { return todo(); }
  /** Bytes used by backups/. */
  storageBytes(): number { return todo(); }
  /** Delete all but the newest keepPerScroll versions of each scroll. keepPerScroll must be >= 1. */
  deleteOldVersions(_keepPerScroll: number): void { todo(); }
}
