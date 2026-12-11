// Scrolls and their version history, stored under one folder (normally ~/Documents/Elditron):
//   library.json            order, names, notes, dates, activeId
//   scrolls/<id>.co2        one file per scroll
//   backups/<stamp>_<slug>/ER0000.co2 + info.json   (info.json holds a Version)
// Synchronous on purpose. Does not parse save files.
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWrite, sha256 } from './files.ts';
import { UserError } from './types.ts';
import type { Scroll, Version } from './types.ts';

/** scrollId for a backup of a save that belongs to no scroll yet. */
export const UNATTACHED = 'live';

const NAME_MAX = 60;
const NOTE_MAX = 500;
const SLUG_MAX = 40;
const LIBRARY_FILE = 'library.json';
const SCROLLS_DIR = 'scrolls';
const BACKUPS_DIR = 'backups';
const SAVE_FILE = 'ER0000.co2';
const INFO_FILE = 'info.json';
const ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

/** A backup as stored in info.json: the Version plus a monotonic sequence number used as a tie-break. */
interface StoredVersion extends Version { seq: number }

/** The whole of library.json. `scrolls` is live scrolls in user order; `deleted` is soft-deleted ones. */
interface LibraryData {
  scrolls: Scroll[];
  deleted: Scroll[];
  activeId: string | null;
}

const fail = (message: string): never => { throw new UserError(message); };
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isDate = (s: string): boolean => !Number.isNaN(Date.parse(s));
const isNotFound = (e: unknown): boolean => isRecord(e) && e.code === 'ENOENT';
const pad = (n: number): string => String(n).padStart(2, '0');

/** Trim, cut to NAME_MAX characters (code points), reject blank. */
function cleanName(name: string): string {
  const cut = [...name.trim()].slice(0, NAME_MAX).join('').trim();
  if (cut === '') fail('A scroll needs a name.');
  return cut;
}

function cleanNote(note: string): string {
  return [...note].slice(0, NOTE_MAX).join('');
}

function parseScroll(v: unknown, where: string): Scroll {
  const bad = (): never => fail(`library.json is damaged (${where}). It was left untouched.`);
  if (!isRecord(v)) return bad();
  const { id, name, note, createdAt, lastLoadedAt } = v;
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) return bad();
  if (typeof name !== 'string' || typeof note !== 'string') return bad();
  if (typeof createdAt !== 'string' || !isDate(createdAt)) return bad();
  if (lastLoadedAt !== null && (typeof lastLoadedAt !== 'string' || !isDate(lastLoadedAt))) return bad();
  return { id, name, note, createdAt, lastLoadedAt };
}

function parseLibrary(text: string): LibraryData {
  const bad = (why: string): never => fail(`library.json is not a valid library (${why}). It was left untouched.`);
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return bad('not valid JSON'); }
  if (!isRecord(raw) || raw.format !== 1) return bad('unknown format');
  if (!Array.isArray(raw.scrolls) || !Array.isArray(raw.deleted)) return bad('missing scroll lists');
  const scrolls = raw.scrolls.map((v, i) => parseScroll(v, `scrolls[${i}]`));
  const deleted = raw.deleted.map((v, i) => parseScroll(v, `deleted[${i}]`));
  const ids = new Set<string>();
  for (const s of [...scrolls, ...deleted]) {
    if (ids.has(s.id)) bad(`duplicate id ${s.id}`);
    ids.add(s.id);
  }
  const activeId = raw.activeId;
  if (activeId !== null && typeof activeId !== 'string') return bad('activeId is not a string or null');
  if (activeId !== null && !scrolls.some(s => s.id === activeId)) return bad('activeId is not a live scroll');
  return { scrolls, deleted, activeId };
}

function liveOf(data: LibraryData, id: string): Scroll {
  return data.scrolls.find(s => s.id === id) ?? fail('Unknown scroll.');
}

function anyOf(data: LibraryData, id: string): Scroll {
  return data.scrolls.find(s => s.id === id) ?? data.deleted.find(s => s.id === id) ?? fail('Unknown scroll.');
}

/** Local time as YYYY-MM-DD_HH-MM-SS. */
function stampOf(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
}

/** Lowercase, hyphen-separated, ASCII letters and digits only. */
function slugOf(reason: string): string {
  const slug = reason.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, SLUG_MAX).replace(/-+$/, '');
  return slug || 'backup';
}

function toVersion(s: StoredVersion): Version {
  return { id: s.id, scrollId: s.scrollId, scrollName: s.scrollName, reason: s.reason, createdAt: s.createdAt, sha256: s.sha256, size: s.size };
}

/** Newest first by createdAt; ties go to the higher sequence number, then to the later folder name. */
function sortNewestFirst(list: StoredVersion[]): StoredVersion[] {
  return [...list].sort((a, b) =>
    (Date.parse(b.createdAt) - Date.parse(a.createdAt)) || (b.seq - a.seq) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
}

/** Total size of every regular file under dir; 0 if dir does not exist. */
function treeBytes(dir: string): number {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch (e) { if (isNotFound(e)) return 0; throw e; }
  let total = 0;
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) total += treeBytes(p);
    else if (e.isFile()) total += statSync(p).size;
  }
  return total;
}

export class Library {
  readonly home: string;
  private readonly now: () => Date;

  constructor(home: string, now: () => Date = () => new Date()) { this.home = home; this.now = now; }

  /** Live (not deleted) scrolls in user order. */
  list(): Scroll[] { return this.load().scrolls.map(s => ({ ...s })); }
  deleted(): Scroll[] { return this.load().deleted.map(s => ({ ...s })); }
  /** Finds live or deleted scrolls; throws UserError if unknown. */
  get(id: string): Scroll { return { ...anyOf(this.load(), id) }; }
  activeId(): string | null { return this.load().activeId; }
  setActive(id: string | null): void {
    const data = this.load();
    if (id !== null) liveOf(data, id);
    data.activeId = id;
    this.save(data);
  }

  /** Append a new scroll holding data. Blank names are rejected with UserError; names are trimmed, max 60 chars. */
  create(name: string, data: Buffer): Scroll {
    const lib = this.load();
    const scroll: Scroll = { id: randomUUID(), name: cleanName(name), note: '', createdAt: this.now().toISOString(), lastLoadedAt: null };
    atomicWrite(this.scrollPath(scroll.id), data);
    lib.scrolls.push(scroll);
    this.save(lib);
    return { ...scroll };
  }

  /** New scroll "<name> copy" with the same data and note, placed right after the original. */
  duplicate(id: string): Scroll {
    const lib = this.load();
    const index = lib.scrolls.findIndex(s => s.id === id);
    if (index < 0) fail('Unknown scroll.');
    const src = lib.scrolls[index];
    const bytes = this.readFile(src);
    const copy: Scroll = { id: randomUUID(), name: cleanName(`${src.name} copy`), note: src.note, createdAt: this.now().toISOString(), lastLoadedAt: null };
    atomicWrite(this.scrollPath(copy.id), bytes);
    lib.scrolls.splice(index + 1, 0, copy);
    this.save(lib);
    return { ...copy };
  }

  rename(id: string, name: string): void {
    const lib = this.load();
    liveOf(lib, id).name = cleanName(name);
    this.save(lib);
  }

  setNote(id: string, note: string): void {
    const lib = this.load();
    liveOf(lib, id).note = cleanNote(note);
    this.save(lib);
  }

  /** ids must be exactly the live scroll ids, in the new order. */
  reorder(ids: string[]): void {
    const lib = this.load();
    if (!Array.isArray(ids) || ids.length !== lib.scrolls.length || new Set(ids).size !== ids.length) {
      fail('The new order must list every live scroll exactly once.');
    }
    const byId = new Map(lib.scrolls.map(s => [s.id, s] as const));
    lib.scrolls = ids.map(id => byId.get(id) ?? fail('The new order must list every live scroll exactly once.'));
    this.save(lib);
  }

  markLoaded(id: string): void {
    const lib = this.load();
    liveOf(lib, id).lastLoadedAt = this.now().toISOString();
    this.save(lib);
  }

  filePath(id: string): string { return this.scrollPath(anyOf(this.load(), id).id); }
  read(id: string): Buffer { return this.readFile(liveOf(this.load(), id)); }
  write(id: string, data: Buffer): void { atomicWrite(this.scrollPath(liveOf(this.load(), id).id), data); }

  /** Soft delete: the file stays so it can be restored. The active scroll cannot be removed (UserError). */
  remove(id: string): void {
    const lib = this.load();
    const scroll = liveOf(lib, id);
    if (lib.activeId === id) fail('The active scroll cannot be removed. Make another scroll active first.');
    lib.scrolls = lib.scrolls.filter(s => s !== scroll);
    lib.deleted.push(scroll);
    this.save(lib);
  }

  restoreDeleted(id: string): void {
    const lib = this.load();
    const scroll = lib.deleted.find(s => s.id === id) ?? fail('No deleted scroll has that id.');
    lib.deleted = lib.deleted.filter(s => s !== scroll);
    lib.scrolls.push(scroll);
    this.save(lib);
  }

  /** Store a dated copy. If the newest version of this scroll has identical bytes, return it instead. */
  backup(data: Buffer, info: { scrollId: string; scrollName: string; reason: string }): Version {
    // UNATTACHED covers the live save before any scroll owns it.
    if (info.scrollId !== UNATTACHED) anyOf(this.load(), info.scrollId);
    const all = this.allVersions();
    const newest = sortNewestFirst(all.filter(v => v.scrollId === info.scrollId))[0];
    const hash = sha256(data);
    if (newest && newest.sha256 === hash) return toVersion(newest);

    const now = this.now();
    const folder = this.claimBackupFolder(`${stampOf(now)}_${slugOf(info.reason)}`);
    const version: Version = {
      id: folder, scrollId: info.scrollId, scrollName: info.scrollName, reason: info.reason.trim(),
      createdAt: now.toISOString(), sha256: hash, size: data.length,
    };
    const seq = all.reduce((max, v) => Math.max(max, v.seq), 0) + 1;
    atomicWrite(join(this.backupsDir(), folder, SAVE_FILE), data);
    atomicWrite(join(this.backupsDir(), folder, INFO_FILE), `${JSON.stringify({ ...version, seq }, null, 2)}\n`);
    return version;
  }

  /** Newest first. Omit scrollId for all. */
  versions(scrollId?: string): Version[] {
    return sortNewestFirst(this.allVersions())
      .filter(v => scrollId === undefined || v.scrollId === scrollId)
      .map(toVersion);
  }

  readVersion(versionId: string): { version: Version; data: Buffer } {
    const found = this.allVersions().find(v => v.id === versionId) ?? fail('Unknown backup.');
    let data: Buffer;
    try {
      data = readFileSync(join(this.backupsDir(), found.id, SAVE_FILE));
    } catch {
      return fail('The backup file is missing or unreadable. Nothing was changed.');
    }
    if (data.length !== found.size || sha256(data) !== found.sha256) {
      fail('The backup is damaged: its contents do not match the recorded checksum.');
    }
    return { version: toVersion(found), data };
  }

  /** Bytes used by backups/. */
  storageBytes(): number { return treeBytes(this.backupsDir()); }

  /** Delete all but the newest keepPerScroll versions of each scroll. keepPerScroll must be >= 1. */
  deleteOldVersions(keepPerScroll: number): void {
    if (!Number.isInteger(keepPerScroll) || keepPerScroll < 1) fail('keepPerScroll must be a whole number, 1 or more.');
    const kept = new Map<string, number>();
    for (const v of sortNewestFirst(this.allVersions())) {
      const count = kept.get(v.scrollId) ?? 0;
      kept.set(v.scrollId, count + 1);
      if (count >= keepPerScroll) rmSync(join(this.backupsDir(), v.id), { recursive: true, force: false });
    }
  }

  // ---- internals ----

  private libraryPath(): string { return join(this.home, LIBRARY_FILE); }
  private scrollPath(id: string): string { return join(this.home, SCROLLS_DIR, `${id}.co2`); }
  private backupsDir(): string { return join(this.home, BACKUPS_DIR); }

  /** Re-reads library.json on every call. A missing file is an empty library. */
  private load(): LibraryData {
    let text: string;
    try {
      text = readFileSync(this.libraryPath(), 'utf8');
    } catch (e) {
      if (isNotFound(e)) return { scrolls: [], deleted: [], activeId: null };
      return fail('library.json could not be read. Nothing was changed.');
    }
    return parseLibrary(text);
  }

  private save(data: LibraryData): void {
    const out = { format: 1, activeId: data.activeId, scrolls: data.scrolls, deleted: data.deleted };
    atomicWrite(this.libraryPath(), `${JSON.stringify(out, null, 2)}\n`);
  }

  private readFile(scroll: Scroll): Buffer {
    try {
      return readFileSync(this.scrollPath(scroll.id));
    } catch {
      return fail(`The save file for "${scroll.name}" is missing from the library. Nothing was changed.`);
    }
  }

  /** Creates backups/<base> exclusively, or <base>-2, <base>-3, ... if taken. Never reuses a folder. */
  private claimBackupFolder(base: string): string {
    mkdirSync(this.backupsDir(), { recursive: true });
    for (let n = 1; ; n++) {
      const name = n === 1 ? base : `${base}-${n}`;
      try {
        mkdirSync(join(this.backupsDir(), name));
        return name;
      } catch (e) {
        if (!(isRecord(e) && e.code === 'EEXIST')) throw e;
      }
    }
  }

  /** Every valid backup: a folder whose info.json is readable and matches the folder name. Others are ignored. */
  private allVersions(): StoredVersion[] {
    let entries;
    try { entries = readdirSync(this.backupsDir(), { withFileTypes: true }); } catch (e) { if (isNotFound(e)) return []; throw e; }
    const out: StoredVersion[] = [];
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const v = this.readInfo(e.name);
      if (v) out.push(v);
    }
    return out;
  }

  private readInfo(folder: string): StoredVersion | null {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(join(this.backupsDir(), folder, INFO_FILE), 'utf8'));
    } catch {
      return null;
    }
    if (!isRecord(raw)) return null;
    const { id, scrollId, scrollName, reason, createdAt, sha256: hash, size, seq } = raw;
    if (typeof id !== 'string' || id !== folder) return null;
    if (typeof scrollId !== 'string' || typeof scrollName !== 'string' || typeof reason !== 'string') return null;
    if (typeof createdAt !== 'string' || !isDate(createdAt)) return null;
    if (typeof hash !== 'string' || !SHA256_PATTERN.test(hash)) return null;
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) return null;
    const n = typeof seq === 'number' && Number.isSafeInteger(seq) ? seq : 0;
    return { id, scrollId, scrollName, reason, createdAt, sha256: hash, size, seq: n };
  }
}
