// The one place that changes saves. Rules, in order of importance:
//  1. Nothing is overwritten or removed without a dated backup of it first. Before ANY user action that changes
//     something, sync, then back up the live save.
//  2. The live save belongs to the active scroll. Operations that write the live save refuse while the game runs.
//  3. A move writes and verifies the destination before removing from the source.
//
// sync(): if there is an active scroll and the live file exists, is valid and differs from the scroll, copy
//   live -> scroll. Back up the old scroll copy first when its character names/slots differ from the live file or its
//   newest backup is 15 minutes old or more. An invalid (half-written) or missing live file changes nothing.
// init(): back up the live save; if the library is empty, adopt it as "My first scroll" and make it active.
//   A valid live save with no active scroll is adopted the same way (see adopt()). A damaged or missing one is not.
// load(id): refuse if game running. If the live file exists but is invalid: back it up, then refuse.
//   sync; back up live; back up target; convert target to the live Steam ID if they differ; write the live file
//   and "<live>.bak" (so the game cannot fall back to the previous set); read back and compare; setActive; markLoaded.
// createEmpty(name): emptySave() of the live save, else of any scroll. Does not load it.
// transfer / deleteCharacter / restoreVersion: back up each affected scroll first. If an affected scroll is active,
//   refuse while the game runs and deploy it to live + .bak afterwards.
//   A move within one scroll is swapSlots; a copy within one scroll is copyCharacter.
// importScroll(path, name): validate, convert to the live Steam ID, create.
// exportScroll(id, path): sync, then write the scroll to path. Refuse if path is the live save or inside the library.
// tick(): called every few seconds. sync when the live file's mtime/size changed; back up the active scroll when the
//   game starts, when it stops, and every 15 minutes while running. Returns true if anything the UI shows changed.
// state(): cache parsed characters by file path + mtime + size; parsing 29 MB files every tick is too slow.
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { State, TransferRequest } from '../shared/api.ts';
import { atomicWrite } from './files.ts';
import { UNATTACHED } from './library.ts';
import type { Library } from './library.ts';
import {
  assertValidSave, convertSteamId, copyCharacter, deleteCharacter, emptySave, parseSave, swapSlots,
} from './save.ts';
import { SLOT_COUNT, UserError } from './types.ts';
import type { Character, Scroll, SaveInfo, Version } from './types.ts';

export interface ServiceOptions {
  library: Library;
  savePath: () => string | null;  // live save; may not exist yet
  isGameRunning: () => boolean;
  now?: () => Date;
}

const NO_SAVE = 'No Seamless Co-op save found. Choose your ER0000.co2 file first.';
const CLOSE_GAME = 'Close Elden Ring before changing the save you are playing.';
const CLOSE_GAME_LOAD = 'Close Elden Ring before loading a scroll.';
const ACTIVE_REMOVE = 'The active scroll cannot be removed. Make another scroll active first.';
const FIFTEEN_MINUTES = 15 * 60 * 1000;
const LIVE_LABEL = 'Live save';
const FIRST_SCROLL = 'My first scroll';
const FOUND_SCROLL = 'Save found in game';
const DEPLOYED_FILE = 'deployed.json';
const BAK_SUFFIX = '.bak';

/** Which live file the active scroll was last deployed to. Stored in library.home. */
interface Deployment { scrollId: string; path: string }

interface Inspection { characters: Character[]; error: string | null }

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function isValid(bytes: Buffer): boolean {
  try { assertValidSave(bytes); return true; } catch { return false; }
}

/** Slots are 0-based internally; the user sees 1 to 10. */
function checkSlotNumber(slot: number): void {
  if (!Number.isInteger(slot) || slot < 0 || slot >= SLOT_COUNT) {
    throw new UserError(`Pick a slot from 1 to ${SLOT_COUNT}.`);
  }
}

const occupied = (info: SaveInfo, slot: number): boolean => info.characters.some(c => c.slot === slot);

function notEmpty(scroll: Scroll, slot: number): UserError {
  return new UserError(`Slot ${slot + 1} in "${scroll.name}" is not empty. Pick an empty slot. A character is never overwritten.`);
}

function sameCharacters(a: Character[], b: Character[]): boolean {
  return a.length === b.length && a.every((c, i) => c.slot === b[i].slot && c.name === b[i].name);
}

function sameFile(a: string, b: string): boolean {
  const real = (p: string): string => { try { return realpathSync(p); } catch { return resolve(p); } };
  return real(a) === real(b);
}

function isInside(folder: string, target: string): boolean {
  const rel = relative(resolve(folder), target);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
}

export class Service {
  private readonly library: Library;
  private readonly savePathOf: () => string | null;
  private readonly isGameRunning: () => boolean;
  private readonly now: () => Date;
  private readonly cache = new Map<string, { key: string; characters: Character[]; error: string | null }>();
  private lastSig: string | null = null;
  private lastRunning = false;
  private lastAutoAt = 0;

  constructor(options: ServiceOptions) {
    this.library = options.library;
    this.savePathOf = options.savePath;
    this.isGameRunning = options.isGameRunning;
    this.now = options.now ?? (() => new Date());
  }

  init(): void {
    const live = this.savePathOf();
    const active = this.library.activeId();
    // The active scroll was deployed to another file: it must never be synced from or written to this one.
    if (active !== null && live !== null && !this.deployedTo(active, live)) this.library.setActive(null);

    this.backupCurrent('When Elditron starts');
    this.adopt();
    if (this.library.activeId() !== null) this.sync();

    this.lastSig = this.sigOf(live);
    this.lastRunning = this.isGameRunning();
    this.lastAutoAt = this.now().getTime();
  }

  state(): State {
    const active = this.library.activeId();
    const scrolls = this.library.list().map(s => ({ ...s, active: s.id === active, ...this.inspect(s) }));
    return {
      scrolls,
      deleted: this.library.deleted(),
      savePath: this.savePathOf(),
      gameRunning: this.isGameRunning(),
      storageBytes: this.library.storageBytes(),
    };
  }

  tick(): boolean {
    let changed = false;
    const live = this.savePathOf();
    const sig = this.sigOf(live);
    if (sig !== this.lastSig) {
      if (this.sync()) changed = true;
      this.lastSig = sig;
    }

    const running = this.isGameRunning();
    const nowMs = this.now().getTime();
    if (running !== this.lastRunning) {
      this.sync();
      this.backupCurrent(running ? 'When the game starts' : 'When the game stops');
      this.lastRunning = running;
      this.lastAutoAt = nowMs;
      changed = true;
    } else if (running && nowMs - this.lastAutoAt >= FIFTEEN_MINUTES) {
      this.backupCurrent('Every 15 minutes while the game runs');
      this.lastAutoAt = nowMs;
    }
    return changed;
  }

  load(id: string): void {
    const target = this.liveScroll(id);
    const live = this.requireLive();
    if (this.isGameRunning()) throw new UserError(CLOSE_GAME_LOAD);
    if (this.library.activeId() === target.id && this.deployedTo(target.id, live) && existsSync(live)) {
      this.sync();
      return;
    }

    this.adopt();
    this.prepare('Before loading another scroll');
    if (existsSync(live)) {
      try {
        parseSave(readFileSync(live));
      } catch (e) {
        if (e instanceof UserError) {
          throw new UserError(`The current save cannot be used, so nothing was loaded. ${e.message} A copy of it is in the backups.`);
        }
        throw e;
      }
    }
    const targetBytes = this.readScroll(target);
    this.infoOf(targetBytes, `The save for "${target.name}"`);
    const deployed = this.forLive(targetBytes);
    assertValidSave(deployed);

    const reason = 'Before loading this scroll';
    this.backupScroll(target, reason);
    if (!deployed.equals(targetBytes)) this.writeScroll(target, targetBytes, deployed);
    this.deploy(deployed, reason);
    this.library.setActive(target.id);
    this.writeDeployment(target.id, live);
    this.library.markLoaded(target.id);
  }

  createEmpty(name: string): void {
    let source: Buffer | null = null;
    const live = this.savePathOf();
    if (live !== null && existsSync(live)) {
      const bytes = readFileSync(live);
      if (isValid(bytes)) source = bytes;
    }
    if (source === null) {
      for (const s of this.library.list()) {
        if (!existsSync(this.library.filePath(s.id))) continue;
        const bytes = this.readScroll(s);
        if (isValid(bytes)) { source = bytes; break; }
      }
    }
    if (source === null) throw new UserError('There is no valid save to start from. Choose your ER0000.co2 file first.');
    const empty = emptySave(source);
    this.prepare('Before creating a scroll');
    this.library.create(name, empty);
  }

  duplicate(id: string): void {
    this.liveScroll(id);
    this.prepare('Before copying a scroll');
    this.library.duplicate(id);
  }

  rename(id: string, name: string): void {
    this.liveScroll(id);
    this.prepare('Before renaming a scroll');
    this.library.rename(id, name);
  }

  setNote(id: string, note: string): void {
    this.liveScroll(id);
    this.prepare('Before changing a note');
    this.library.setNote(id, note);
  }

  reorder(ids: string[]): void {
    this.prepare('Before reordering scrolls');
    this.library.reorder(ids);
  }

  remove(id: string): void {
    const scroll = this.liveScroll(id);
    if (this.library.activeId() === id) throw new UserError(ACTIVE_REMOVE);
    this.prepare('Before removing a scroll');
    this.backupScroll(scroll, 'Before removing a scroll');
    this.library.remove(id);
  }

  restoreDeleted(id: string): void {
    this.prepare('Before restoring a scroll');
    this.library.restoreDeleted(id);
  }

  importScroll(path: string, name: string): void {
    let bytes: Buffer;
    try {
      bytes = readFileSync(path);
    } catch {
      throw new UserError('That file could not be read.');
    }
    this.infoOf(bytes, 'That file');
    this.prepare('Before importing a scroll');
    this.library.create(name, this.forLive(bytes));
  }

  exportScroll(id: string, path: string): void {
    const scroll = this.liveScroll(id);
    const live = this.savePathOf();
    const target = resolve(path);
    if (live !== null && sameFile(target, live)) {
      throw new UserError('Choose another place. An export cannot replace your live save.');
    }
    if (isInside(this.library.home, target)) {
      throw new UserError('Choose a place outside the Elditron folder.');
    }
    this.prepare('Before exporting a scroll');
    const bytes = this.readScroll(scroll);
    if (existsSync(target)) {
      this.library.backup(readFileSync(target), {
        scrollId: scroll.id, scrollName: scroll.name, reason: 'Before exporting over this file',
      });
    }
    atomicWrite(target, bytes);
    if (!readFileSync(target).equals(bytes)) {
      throw new UserError('The exported file could not be verified after writing.');
    }
  }

  transfer(request: TransferRequest): void {
    const { fromId, fromSlot, toId, toSlot, mode } = request;
    if (mode !== 'move' && mode !== 'copy') throw new UserError('Choose move or copy.');
    const from = this.liveScroll(fromId);
    const to = this.liveScroll(toId);
    checkSlotNumber(fromSlot);
    checkSlotNumber(toSlot);
    const sameScroll = from.id === to.id;
    if (sameScroll && fromSlot === toSlot) throw new UserError('Pick two different slots.');

    // A move changes the source; a copy changes only the destination.
    const fromAffected = mode === 'move' && this.library.activeId() === from.id;
    const toAffected = this.library.activeId() === to.id;
    if (fromAffected || toAffected) {
      this.requireLive();
      if (this.isGameRunning()) throw new UserError(CLOSE_GAME);
    }

    const reason = mode === 'move' ? 'Before moving a character' : 'Before copying a character';
    this.prepare(reason);
    const fromBytes = this.readScroll(from);
    const fromInfo = this.infoOf(fromBytes, `The save for "${from.name}"`);
    const toBytes = sameScroll ? fromBytes : this.readScroll(to);
    const toInfo = sameScroll ? fromInfo : this.infoOf(toBytes, `The save for "${to.name}"`);
    if (!occupied(fromInfo, fromSlot)) {
      throw new UserError(`Slot ${fromSlot + 1} in "${from.name}" is empty, so there is no character to ${mode}.`);
    }

    if (sameScroll) {
      // Within one scroll a move swaps (the target may be empty); a copy needs an empty target.
      if (mode === 'copy' && occupied(fromInfo, toSlot)) throw notEmpty(from, toSlot);
      const next = mode === 'move'
        ? swapSlots(fromBytes, fromSlot, toSlot)
        : copyCharacter(fromBytes, fromSlot, fromBytes, toSlot);
      assertValidSave(next);
      this.backupScroll(from, reason);
      this.commitScroll(from, fromBytes, next, reason);
      return;
    }

    if (occupied(toInfo, toSlot)) throw notEmpty(to, toSlot);
    const newTo = copyCharacter(fromBytes, fromSlot, toBytes, toSlot);
    const newFrom = mode === 'move' ? deleteCharacter(fromBytes, fromSlot) : null;
    assertValidSave(newTo);
    if (newFrom !== null) assertValidSave(newFrom);

    this.backupScroll(to, reason);
    if (newFrom !== null) this.backupScroll(from, reason);
    // Destination first: once it is verified, the character exists in two places. Only then remove it from the source.
    this.commitScroll(to, toBytes, newTo, reason);
    if (newFrom !== null) this.commitScroll(from, fromBytes, newFrom, reason);
  }

  deleteCharacter(id: string, slot: number): void {
    const scroll = this.liveScroll(id);
    checkSlotNumber(slot);
    if (this.library.activeId() === scroll.id) {
      this.requireLive();
      if (this.isGameRunning()) throw new UserError(CLOSE_GAME);
    }
    const reason = 'Before deleting a character';
    this.prepare(reason);
    const bytes = this.readScroll(scroll);
    const info = this.infoOf(bytes, `The save for "${scroll.name}"`);
    if (!occupied(info, slot)) {
      throw new UserError(`Slot ${slot + 1} in "${scroll.name}" is empty, so there is no character to delete.`);
    }
    const next = deleteCharacter(bytes, slot);
    assertValidSave(next);
    this.backupScroll(scroll, reason);
    this.commitScroll(scroll, bytes, next, reason);
  }

  versions(scrollId: string): Version[] {
    return this.library.versions(scrollId);
  }

  restoreVersion(versionId: string): void {
    const { version, data } = this.library.readVersion(versionId);
    if (version.scrollId === UNATTACHED) {
      throw new UserError('This backup is not part of a scroll, so it cannot be restored here. Import it as a scroll instead.');
    }
    const scroll = this.liveScroll(version.scrollId);
    if (this.library.activeId() === scroll.id) {
      this.requireLive();
      if (this.isGameRunning()) throw new UserError(CLOSE_GAME);
    }
    this.infoOf(data, 'That backup');
    const reason = 'Before restoring a backup';
    this.prepare(reason);
    const bytes = this.readScroll(scroll);
    this.backupScroll(scroll, reason);
    this.commitScroll(scroll, bytes, data, reason);
  }

  deleteOldVersions(keepPerScroll: number): void {
    if (!Number.isInteger(keepPerScroll) || keepPerScroll < 1) {
      throw new UserError('Keep at least one backup for each scroll.');
    }
    this.prepare('Before deleting old backups');
    this.library.deleteOldVersions(keepPerScroll);
  }

  // ---- internals ----

  /**
   * A valid live save that no scroll owns (first run, or the user picked another file) must stay visible in the
   * app: make the identical scroll active if there is one, otherwise add it as a new scroll.
   */
  private adopt(): void {
    const live = this.savePathOf();
    if (this.library.activeId() !== null || live === null || !existsSync(live)) return;
    const bytes = readFileSync(live);
    if (!isValid(bytes)) return;
    const scrolls = this.library.list();
    const scroll = scrolls.find(s => existsSync(this.library.filePath(s.id)) && this.readScroll(s).equals(bytes))
      ?? this.library.create(scrolls.length === 0 ? FIRST_SCROLL : FOUND_SCROLL, bytes);
    this.library.setActive(scroll.id);
    this.writeDeployment(scroll.id, live);
  }

  /** Every user action that changes something starts here: sync, then back up the live save. */
  private prepare(reason: string): void {
    this.sync();
    this.backupCurrent(reason);
  }

  private requireLive(): string {
    const live = this.savePathOf();
    if (live === null) throw new UserError(NO_SAVE);
    return live;
  }

  /** A scroll that exists and is not soft-deleted. */
  private liveScroll(id: string): Scroll {
    const found = this.library.list().find(s => s.id === id);
    if (found) return found;
    if (this.library.deleted().some(s => s.id === id)) throw new UserError('Restore this scroll before using it.');
    throw new UserError('That scroll does not exist.');
  }

  private readScroll(scroll: Scroll): Buffer {
    return this.library.read(scroll.id);
  }

  private backupScroll(scroll: Scroll, reason: string): void {
    this.library.backup(this.readScroll(scroll), { scrollId: scroll.id, scrollName: scroll.name, reason });
  }

  private infoOf(bytes: Buffer, label: string): SaveInfo {
    try {
      return parseSave(bytes);
    } catch (e) {
      if (e instanceof UserError) throw new UserError(`${label} cannot be used. ${e.message}`);
      throw e;
    }
  }

  private inspect(scroll: Scroll): Inspection {
    const path = this.library.filePath(scroll.id);
    let key: string;
    try {
      const st = statSync(path);
      key = `${st.mtimeMs}:${st.size}`;
    } catch {
      return { characters: [], error: `The save file for "${scroll.name}" is missing from the library.` };
    }
    const hit = this.cache.get(path);
    if (hit && hit.key === key) return { characters: [...hit.characters], error: hit.error };

    let view: Inspection;
    try {
      view = { characters: parseSave(readFileSync(path)).characters, error: null };
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      view = { characters: [], error: `The save file for "${scroll.name}" is damaged. ${why}` };
    }
    this.cache.set(path, { key, ...view });
    return { characters: [...view.characters], error: view.error };
  }

  private sigOf(live: string | null): string | null {
    if (live === null) return null;
    try {
      const st = statSync(live);
      return `${live}|${st.mtimeMs}|${st.size}`;
    } catch {
      return `${live}|missing`;
    }
  }

  private readDeployment(): Deployment | null {
    try {
      const raw: unknown = JSON.parse(readFileSync(join(this.library.home, DEPLOYED_FILE), 'utf8'));
      if (isRecord(raw) && typeof raw.scrollId === 'string' && typeof raw.path === 'string') {
        return { scrollId: raw.scrollId, path: raw.path };
      }
    } catch {
      // missing or damaged: treated as unknown, which keeps the active scroll away from the live file
    }
    return null;
  }

  private writeDeployment(scrollId: string, path: string): void {
    const record: Deployment = { scrollId, path };
    atomicWrite(join(this.library.home, DEPLOYED_FILE), `${JSON.stringify(record, null, 2)}\n`);
  }

  /** True when scrollId is the active scroll and was deployed to this live file. */
  private deployedTo(scrollId: string, live: string): boolean {
    const record = this.readDeployment();
    return record !== null && record.scrollId === scrollId && resolve(record.path) === resolve(live);
  }

  /** Owner of a backup of the live file: the active scroll when it is deployed there, else "Live save". */
  private ownerOf(live: string | null): { id: string; name: string } {
    const active = this.library.activeId();
    if (active !== null && live !== null && this.deployedTo(active, live)) {
      return { id: active, name: this.library.get(active).name };
    }
    return { id: UNATTACHED, name: LIVE_LABEL };
  }

  private backupBytes(bytes: Buffer, reason: string, live: string | null): Version {
    const owner = this.ownerOf(live);
    return this.library.backup(bytes, { scrollId: owner.id, scrollName: owner.name, reason });
  }

  /** Backs up the live file's raw bytes, valid or not. If there is no live file, backs up the active scroll. */
  private backupCurrent(reason: string): void {
    const live = this.savePathOf();
    if (live !== null && existsSync(live)) {
      this.backupBytes(readFileSync(live), reason, live);
      return;
    }
    const active = this.library.activeId();
    if (active === null) return;
    const scroll = this.library.get(active);
    if (!existsSync(this.library.filePath(active))) return;
    this.backupScroll(scroll, reason);
  }

  /** Converts bytes to the live Steam ID when a valid live save exists and the IDs differ. */
  private forLive(bytes: Buffer): Buffer {
    const live = this.savePathOf();
    if (live === null || !existsSync(live)) return bytes;
    let liveId: string;
    try {
      liveId = parseSave(readFileSync(live)).steamId;
    } catch (e) {
      if (e instanceof UserError) return bytes;
      throw e;
    }
    const own = parseSave(bytes).steamId;
    return own === liveId ? bytes : convertSteamId(bytes, liveId);
  }

  /** Copies live into the active scroll when it is safe to do so. Returns true if the scroll changed. */
  private sync(): boolean {
    const active = this.library.activeId();
    const live = this.savePathOf();
    if (active === null || live === null || !existsSync(live)) return false;
    if (!this.deployedTo(active, live)) return false;

    const liveBytes = readFileSync(live);
    let liveInfo: SaveInfo;
    try {
      liveInfo = parseSave(liveBytes);
    } catch (e) {
      if (e instanceof UserError) return false;
      throw e;
    }

    const scrollPath = this.library.filePath(active);
    const oldBytes = existsSync(scrollPath) ? readFileSync(scrollPath) : null;
    if (oldBytes !== null && oldBytes.equals(liveBytes)) return false;

    let oldInfo: SaveInfo | null = null;
    if (oldBytes !== null) {
      try {
        oldInfo = parseSave(oldBytes);
      } catch (e) {
        if (!(e instanceof UserError)) throw e;
      }
    }
    if (oldInfo !== null && oldInfo.steamId !== liveInfo.steamId) return false;

    const scroll = this.library.get(active);
    if (oldBytes !== null) {
      const newest: Version | undefined = this.library.versions(active)[0];
      const stale = newest === undefined || this.now().getTime() - Date.parse(newest.createdAt) >= FIFTEEN_MINUTES;
      const differs = oldInfo === null || !sameCharacters(oldInfo.characters, liveInfo.characters);
      if (differs || stale) {
        this.library.backup(oldBytes, { scrollId: active, scrollName: scroll.name, reason: 'Before syncing from the game' });
      }
    }
    this.writeScroll(scroll, oldBytes, liveBytes);
    return true;
  }

  /** Writes a scroll file, reads it back and compares. On a mismatch the previous bytes are put back. */
  private writeScroll(scroll: Scroll, previous: Buffer | null, next: Buffer): void {
    assertValidSave(next);
    this.library.write(scroll.id, next);
    if (!this.library.read(scroll.id).equals(next)) {
      if (previous !== null) this.library.write(scroll.id, previous);
      throw new UserError(`The save for "${scroll.name}" could not be verified after writing. The previous version was put back.`);
    }
  }

  /** Writes a changed scroll. If it is the active scroll, its bytes go to live as well. */
  private commitScroll(scroll: Scroll, previous: Buffer, next: Buffer, reason: string): void {
    const live = this.savePathOf();
    const deployed = live !== null && this.deployedTo(scroll.id, live);
    const bytes = deployed ? this.forLive(next) : next;
    this.writeScroll(scroll, previous, bytes);
    if (deployed) this.deploy(bytes, reason);
  }

  /** Writes bytes to the live file and to "<live>.bak", reads both back and compares. */
  private deploy(bytes: Buffer, reason: string): void {
    const live = this.requireLive();
    assertValidSave(bytes);
    const bak = `${live}${BAK_SUFFIX}`;
    if (existsSync(live)) this.backupBytes(readFileSync(live), reason, live);
    if (existsSync(bak)) {
      const old = readFileSync(bak);
      // Kept apart from scroll history: it is older than the live save and must not look like the latest version.
      if (!old.equals(bytes)) {
        this.library.backup(old, { scrollId: UNATTACHED, scrollName: "Game's .bak file", reason });
      }
    }
    atomicWrite(live, bytes);
    atomicWrite(bak, bytes);
    if (!readFileSync(live).equals(bytes) || !readFileSync(bak).equals(bytes)) {
      throw new UserError('The save could not be verified after writing. A copy of the previous save is in the backups.');
    }
  }
}
