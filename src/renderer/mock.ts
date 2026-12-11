// In-memory stand-in for window.elditron. Used by the preview build and tests only.
// Not imported by app.ts. Query flags for previews: ?game=running shows the game as running,
// ?nosave shows the state with no save file found.
import type { Api, ScrollView, State, TransferRequest } from '../shared/api.ts';
import type { Character, Scroll, Version } from '../core/types.ts';
import { SLOT_COUNT, UserError } from '../core/types.ts';
import { strings } from './strings.ts';

interface Slot {
  name: string;
  level: number;
  seconds: number;
}

interface Backup {
  version: Version;
  slots: (Slot | null)[];
}

interface Entry {
  scroll: Scroll;
  slots: (Slot | null)[];
  backups: Backup[]; // newest first
}

const DAY = 86_400_000;
const params = new URLSearchParams(window.location.search);

let seq = 0;
let activeId = '';
let running = params.get('game') === 'running';
let savePath: string | null = params.has('nosave') ? null : strings.samples.savePath;
const order: string[] = [];
const trashed: string[] = [];
const entries = new Map<string, Entry>();
const listeners: ((s: State) => void)[] = [];

function iso(daysAgo = 0): string {
  return new Date(Date.now() - daysAgo * DAY).toISOString();
}

function newId(): string {
  seq += 1;
  return `s${seq}`;
}

function empty(): (Slot | null)[] {
  return Array.from({ length: SLOT_COUNT }, () => null);
}

function copySlots(slots: (Slot | null)[]): (Slot | null)[] {
  return slots.map((s) => (s ? { ...s } : null));
}

function need(id: string): Entry {
  const e = entries.get(id);
  if (!e) throw new UserError(strings.errors.scrollMissing);
  return e;
}

function sizeOf(slots: (Slot | null)[]): number {
  return 1_100_000 + slots.filter(Boolean).length * 120_000;
}

function backup(entry: Entry, reason: string, daysAgo = 0): void {
  seq += 1;
  const version: Version = {
    id: `b${seq}`,
    scrollId: entry.scroll.id,
    scrollName: entry.scroll.name,
    reason,
    createdAt: iso(daysAgo),
    sha256: seq.toString(16).padStart(64, '0'),
    size: sizeOf(entry.slots),
  };
  entry.backups.unshift({ version, slots: copySlots(entry.slots) });
}

function addScroll(name: string, note: string, slots: (Slot | null)[], lastLoadedDaysAgo: number | null): string {
  const id = newId();
  order.push(id);
  entries.set(id, {
    scroll: {
      id,
      name,
      note,
      createdAt: iso(40),
      lastLoadedAt: lastLoadedDaysAgo === null ? null : iso(lastLoadedDaysAgo),
    },
    slots,
    backups: [],
  });
  return id;
}

function seed(): void {
  const s = strings.samples.scrolls;
  const main = addScroll(
    s.main,
    'Main progression. Co-op friends join from the other scroll.',
    [
      { name: 'Tarnished', level: 84, seconds: 213_480 },
      { name: 'Ashen', level: 61, seconds: 98_400 },
      null,
      { name: 'Mirrah', level: 120, seconds: 402_000 },
      { name: 'Kindred', level: 45, seconds: 60_000 },
      null, null, null, null, null,
    ],
    1,
  );
  const coop = addScroll(
    s.coop,
    '',
    [
      { name: 'Cinder', level: 33, seconds: 45_120 },
      { name: 'Hollow', level: 27, seconds: 30_120 },
      null,
      { name: 'Wayfarer', level: 50, seconds: 130_000 },
      null, null, null, null, null, null,
    ],
    9,
  );
  const full = addScroll(
    s.full,
    '',
    [
      { name: 'Ember', level: 150, seconds: 900_000 },
      { name: 'Sentry', level: 96, seconds: 420_000 },
      { name: 'Wanderer', level: 72, seconds: 260_000 },
      { name: 'Ruin', level: 18, seconds: 40_000 },
      { name: 'Stray', level: 44, seconds: 88_000 },
      { name: 'Vigil', level: 88, seconds: 310_000 },
      { name: 'Ashen', level: 61, seconds: 98_400 },
      { name: 'Kindred', level: 45, seconds: 60_000 },
      { name: 'Cinder', level: 33, seconds: 45_120 },
      { name: 'Hollow', level: 27, seconds: 30_120 },
    ],
    3,
  );
  addScroll(s.dlc, 'Saved before the expansion update. Not loaded since.', empty(), null);

  activeId = main;
  const main0 = entries.get(main);
  if (main0) {
    backup(main0, strings.samples.backupReasons.restore, 6);
    backup(main0, strings.samples.backupReasons.transfer, 3);
    backup(main0, strings.samples.backupReasons.load, 1);
  }
  const coop0 = entries.get(coop);
  if (coop0) backup(coop0, strings.samples.backupReasons.load, 9);
  const full0 = entries.get(full);
  if (full0) backup(full0, strings.samples.backupReasons.delete, 3);

  const old = addScroll(strings.samples.deleted, '', empty(), null);
  trashed.push(old);
  const oldEntry = entries.get(old);
  if (oldEntry) oldEntry.scroll.createdAt = iso(30);
}

seed();

function view(e: Entry): ScrollView {
  const characters: Character[] = [];
  e.slots.forEach((c, slot) => {
    if (c) characters.push({ slot, name: c.name, level: c.level, seconds: c.seconds });
  });
  return { ...e.scroll, characters, active: e.scroll.id === activeId, error: null };
}

function snapshot(): State {
  const storageBytes = [...entries.values()].reduce(
    (sum, e) => sum + e.backups.reduce((inner, b) => inner + b.version.size, 0),
    0,
  );
  return {
    scrolls: order.map((id) => view(need(id))),
    deleted: trashed.map((id) => need(id).scroll),
    savePath,
    gameRunning: running,
    storageBytes,
  };
}

function emit(): void {
  const s = snapshot();
  for (const listener of listeners) listener(s);
}

const wait = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 150));

// Applies a change after a short delay, like the real main process would. Throws UserError on rejection.
async function change(fn: () => void): Promise<State> {
  await wait();
  fn();
  const next = snapshot();
  emit();
  return next;
}

function assertNotLocked(e: Entry, changesActive: boolean): void {
  if (running && changesActive && e.scroll.id === activeId) {
    throw new UserError(strings.errors.activeLocked);
  }
}

const api: Api = {
  async getState() {
    await wait();
    return snapshot();
  },

  load(id) {
    return change(() => {
      const target = need(id);
      if (target.scroll.id === activeId) throw new UserError(strings.detail.loadActive);
      if (running) throw new UserError(strings.detail.loadGameRunning);
      backup(need(activeId), strings.samples.backupReasons.load);
      activeId = id;
      target.scroll.lastLoadedAt = iso();
    });
  },

  createEmpty(name) {
    return change(() => {
      const id = newId();
      order.push(id);
      entries.set(id, {
        scroll: { id, name: name.trim(), note: '', createdAt: iso(), lastLoadedAt: null },
        slots: empty(),
        backups: [],
      });
    });
  },

  duplicate(id) {
    return change(() => {
      const src = need(id);
      const copy = newId();
      const at = order.indexOf(id);
      order.splice(at + 1, 0, copy);
      entries.set(copy, {
        scroll: {
          id: copy,
          name: strings.errors.duplicateSuffix(src.scroll.name),
          note: src.scroll.note,
          createdAt: iso(),
          lastLoadedAt: null,
        },
        slots: copySlots(src.slots),
        backups: [],
      });
    });
  },

  rename(id, name) {
    return change(() => {
      need(id).scroll.name = name.trim();
    });
  },

  setNote(id, note) {
    return change(() => {
      need(id).scroll.note = note;
    });
  },

  reorder(ids) {
    return change(() => {
      if (ids.length !== order.length || ids.some((id) => !order.includes(id))) {
        throw new UserError(strings.errors.scrollMissing);
      }
      order.splice(0, order.length, ...ids);
    });
  },

  remove(id) {
    return change(() => {
      need(id);
      order.splice(order.indexOf(id), 1);
      trashed.unshift(id);
    });
  },

  restoreDeleted(id) {
    return change(() => {
      const at = trashed.indexOf(id);
      if (at < 0) throw new UserError(strings.errors.scrollMissing);
      trashed.splice(at, 1);
      order.push(id);
    });
  },

  importScroll() {
    return change(() => {
      addScroll(
        strings.errors.importedName,
        '',
        [{ name: 'Tarnished', level: 1, seconds: 0 }, null, null, null, null, null, null, null, null, null],
        null,
      );
    });
  },

  async exportScroll(id) {
    await wait();
    need(id);
    return snapshot();
  },

  transfer(req: TransferRequest) {
    return change(() => {
      const from = need(req.fromId);
      const to = need(req.toId);
      const moving = req.mode === 'move';
      assertNotLocked(to, true);
      if (moving) assertNotLocked(from, true);

      const src = from.slots[req.fromSlot];
      if (!src) throw new UserError(strings.errors.noCharacter);
      const same = from === to;
      if (same && req.fromSlot === req.toSlot) throw new UserError(strings.errors.sameSlot);

      const occupant = to.slots[req.toSlot] ?? null;
      const swaps = same && moving;
      if (occupant && !swaps) throw new UserError(strings.errors.slotOccupied);
      backup(from, strings.samples.backupReasons.transfer);
      if (swaps) {
        // A move within one scroll swaps with whatever is in the target slot.
        to.slots[req.toSlot] = { ...src };
        from.slots[req.fromSlot] = occupant;
        return;
      }
      to.slots[req.toSlot] = { ...src };
      if (moving) from.slots[req.fromSlot] = null;
    });
  },

  deleteCharacter(id, slot) {
    return change(() => {
      const e = need(id);
      if (!e.slots[slot]) throw new UserError(strings.errors.noCharacter);
      assertNotLocked(e, true);
      backup(e, strings.samples.backupReasons.delete);
      e.slots[slot] = null;
    });
  },

  async versions(scrollId) {
    await wait();
    return need(scrollId).backups.map((b) => ({ ...b.version }));
  },

  restoreVersion(versionId) {
    return change(() => {
      for (const e of entries.values()) {
        const found = e.backups.find((b) => b.version.id === versionId);
        if (!found) continue;
        assertNotLocked(e, true);
        backup(e, strings.samples.backupReasons.restore);
        e.slots = copySlots(found.slots);
        return;
      }
      throw new UserError(strings.errors.versionMissing);
    });
  },

  deleteOldVersions(keepPerScroll) {
    return change(() => {
      for (const e of entries.values()) e.backups = e.backups.slice(0, keepPerScroll);
    });
  },

  chooseSaveFile() {
    return change(() => {
      savePath = strings.samples.savePath;
    });
  },

  async openBackupsFolder() {
    await wait();
  },

  onChange(listener) {
    listeners.push(listener);
  },
};

if (!window.elditron) window.elditron = api;
