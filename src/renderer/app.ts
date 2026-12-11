import type { ScrollView, State } from '../shared/api.ts';
import { SLOT_COUNT } from '../core/types.ts';
import { button, captureFocus, cls, el, restoreFocus, setBusy } from './dom.ts';
import { refreshDialogs, type Host } from './dialog.ts';
import {
  deleteCharacterDialog,
  deletedDialog,
  deleteScrollDialog,
  loadDialog,
  newScrollDialog,
  noteDialog,
  renameDialog,
  transferDialog,
  versionsDialog,
} from './dialogs.ts';
import { charAt, findScroll, formatDate, formatSize, lockedBy, playTime } from './model.ts';
import { strings } from './strings.ts';

// Module state. Everything on screen is rebuilt from these by update().
let state: State | null = null;
let selectedId: string | null = null;
let compareId: string | null = null;
let banner: string | null = null;
let busy = false;
let dragScrollId: string | null = null;
let dragSlot: { scrollId: string; slot: number } | null = null;
let host: Host;

function byId(id: string): HTMLElement {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element: ${id}`);
  return node;
}

function errorText(err: unknown): string {
  return err instanceof Error && err.message !== '' ? err.message : strings.app.unknownError;
}

function normalize(): void {
  if (!state) return;
  const ids = state.scrolls.map((s) => s.id);
  if (selectedId === null || !ids.includes(selectedId)) selectedId = ids[0] ?? null;
  if (compareId !== null && (!ids.includes(compareId) || compareId === selectedId)) compareId = null;
}

// Every change of state goes through here. Focus is kept by key, and open dialogs are left alone.
function update(next?: State): void {
  const key = captureFocus();
  if (next) state = next;
  normalize();
  renderBanner();
  renderSidebar();
  renderContent();
  renderStatus();
  refreshDialogs();
  restoreFocus(key);
}

// Runs one backend action. Controls are disabled until it settles, so a double click cannot repeat it.
async function run(task: () => Promise<State | void>): Promise<boolean> {
  if (busy) return false;
  const key = captureFocus();
  busy = true;
  setBusy(true);
  let ok = true;
  try {
    const next = await task();
    if (next) state = next;
    banner = null;
  } catch (err) {
    ok = false;
    banner = errorText(err);
  } finally {
    busy = false;
    setBusy(false);
    update();
    restoreFocus(key);
  }
  return ok;
}

function makeHost(api: NonNullable<Window['elditron']>): Host {
  return {
    api,
    state: () => {
      if (!state) throw new Error(strings.app.loading);
      return state;
    },
    run,
    select: (id) => {
      selectedId = id;
      update();
    },
    fail: (err) => {
      banner = errorText(err);
      update();
    },
  };
}

// Banner

function renderBanner(): void {
  const box = byId('banner');
  box.replaceChildren();
  box.hidden = banner === null;
  if (banner === null) return;
  box.append(
    el('p', { cls: 'banner-text', text: banner }),
    button(strings.app.dismiss, {
      always: true,
      key: 'banner-dismiss',
      onClick: () => {
        banner = null;
        update();
      },
    }),
  );
}

// Left column

function renderSidebar(): void {
  const side = byId('sidebar');
  const parts: Node[] = [el('h2', { cls: 'sidebar-title', text: strings.scrolls.heading })];
  if (!state) {
    parts.push(el('p', { cls: 'note', text: strings.app.loading }));
  } else {
    const count = state.scrolls.length;
    if (count === 0) {
      parts.push(el('p', { cls: 'note', text: strings.scrolls.empty }));
    } else {
      const list = el('ul', { cls: 'scroll-list', attrs: { 'aria-label': strings.scrolls.listLabel } });
      state.scrolls.forEach((sv, index) => list.append(scrollItem(sv, index, count)));
      parts.push(list);
    }
    parts.push(
      el('div', { cls: 'sidebar-actions' }, [
        button(strings.scrolls.newScroll, { primary: true, key: 'new-scroll', onClick: () => newScrollDialog(host) }),
        button(strings.scrolls.import, { key: 'import', onClick: () => void run(() => host.api.importScroll()) }),
        button(strings.scrolls.recentlyDeleted, { key: 'recently-deleted', onClick: () => deletedDialog(host) }),
      ]),
    );
  }
  side.replaceChildren(...parts);
}

function scrollItem(sv: ScrollView, index: number, count: number): HTMLLIElement {
  const selected = sv.id === selectedId;
  const li = el('li', { cls: cls('scroll-item', selected && 'is-selected', sv.active && 'is-active') });
  li.draggable = true;
  li.addEventListener('dragstart', (e) => {
    dragScrollId = sv.id;
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', sv.id);
    }
  });
  li.addEventListener('dragend', () => {
    dragScrollId = null;
    clearDragMarks();
  });
  li.addEventListener('dragover', (e) => {
    if (dragScrollId === null || dragScrollId === sv.id) return;
    e.preventDefault();
    li.classList.add('is-drop');
  });
  li.addEventListener('dragleave', () => li.classList.remove('is-drop'));
  li.addEventListener('drop', (e) => {
    e.preventDefault();
    const from = dragScrollId;
    dragScrollId = null;
    if (from !== null && from !== sv.id) void moveScroll(from, sv.id);
  });

  const parts: Node[] = [
    el('span', { cls: 'scroll-name', text: sv.name }),
    el('span', { cls: 'scroll-meta num', text: strings.scrolls.charactersUsed(sv.characters.length) }),
    el('span', {
      cls: 'scroll-meta',
      text: sv.lastLoadedAt ? strings.scrolls.lastLoaded(formatDate(sv.lastLoadedAt)) : strings.scrolls.neverLoaded,
    }),
  ];
  if (sv.active) parts.push(el('span', { cls: 'badge', text: strings.scrolls.active }));
  if (sv.error) parts.push(el('span', { cls: 'scroll-error', text: strings.scrolls.damaged }));

  const select = button(parts, {
    cls: 'scroll-select',
    key: `select:${sv.id}`,
    onClick: () => {
      selectedId = sv.id;
      update();
    },
  });
  if (selected) select.setAttribute('aria-current', 'true');

  li.append(
    select,
    el('div', { cls: 'reorder' }, [
      button(strings.scrolls.moveUp, {
        key: `up:${sv.id}`,
        disabled: index === 0,
        onClick: () => void moveBy(sv.id, -1),
      }),
      button(strings.scrolls.moveDown, {
        key: `down:${sv.id}`,
        disabled: index === count - 1,
        onClick: () => void moveBy(sv.id, 1),
      }),
    ]),
  );
  return li;
}

function clearDragMarks(): void {
  for (const node of document.querySelectorAll('.is-drop, .is-dragging, .is-refused')) {
    node.classList.remove('is-drop', 'is-dragging', 'is-refused');
  }
}

async function moveBy(id: string, delta: number): Promise<void> {
  if (!state) return;
  const ids = state.scrolls.map((s) => s.id);
  const from = ids.indexOf(id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= ids.length) return;
  const next = [...ids];
  [next[from], next[to]] = [next[to], next[from]];
  await run(() => host.api.reorder(next));
}

async function moveScroll(fromId: string, toId: string): Promise<void> {
  if (!state) return;
  const ids = state.scrolls.map((s) => s.id);
  const from = ids.indexOf(fromId);
  const to = ids.indexOf(toId);
  if (from < 0 || to < 0 || from === to) return;
  const next = [...ids];
  next.splice(from, 1);
  next.splice(to, 0, fromId);
  await run(() => host.api.reorder(next));
}

// Right side

function renderContent(): void {
  const content = byId('content');
  // Rebuilding the DOM would otherwise jump every list back to the top.
  const scrollers = () => [content, ...content.querySelectorAll<HTMLElement>('.pane')];
  const offsets = scrollers().map((node) => node.scrollTop);
  queueMicrotask(() => scrollers().forEach((node, i) => { node.scrollTop = offsets[i] ?? 0; }));
  content.replaceChildren();
  if (!state) {
    content.append(el('p', { cls: 'placeholder', text: strings.app.loading }));
    return;
  }
  const sv = findScroll(state, selectedId);
  if (!sv) {
    content.append(el('p', { cls: 'placeholder', text: strings.detail.placeholder }));
    content.classList.remove('is-comparing');
    return;
  }
  content.append(primaryPane(state, sv));
  const other = findScroll(state, compareId);
  if (other) content.append(comparePane(state, other, sv));
  content.classList.toggle('is-comparing', other !== undefined);
}

function primaryPane(state: State, sv: ScrollView): HTMLElement {
  const loadReason = sv.active
    ? strings.detail.loadActive
    : state.gameRunning
      ? strings.detail.loadGameRunning
      : null;
  const hints: string[] = [];
  if (loadReason) hints.push(loadReason);
  if (lockedBy(state, sv)) hints.push(strings.detail.locked);
  if (sv.active) hints.push(strings.detail.deleteActive);
  if (!compareId && state.scrolls.length < 2) hints.push(strings.detail.compareNeedsTwo);

  const header = el('header', { cls: 'pane-header' }, [
    el('div', { cls: 'pane-title' }, [
      el('h1', { cls: 'pane-name', text: sv.name }),
      sv.active ? el('span', { cls: 'badge', text: strings.scrolls.active }) : null,
    ]),
    el('p', { cls: 'pane-note', text: sv.note.trim() === '' ? strings.detail.noNote : sv.note }),
    sv.error ? el('p', { cls: 'notice', text: strings.scrolls.damaged }) : null,
  ]);

  const toolbar = el('div', { cls: 'toolbar' }, [
    button(strings.detail.load, {
      primary: true,
      key: 'load',
      disabled: loadReason !== null,
      onClick: () => loadDialog(host, sv),
    }),
    button(strings.detail.rename, { key: 'rename', onClick: () => renameDialog(host, sv) }),
    button(strings.detail.editNote, { key: 'edit-note', onClick: () => noteDialog(host, sv) }),
    button(strings.detail.duplicate, { key: 'duplicate', onClick: () => void run(() => host.api.duplicate(sv.id)) }),
    button(strings.detail.export, { key: 'export', onClick: () => void run(() => host.api.exportScroll(sv.id)) }),
    button(strings.detail.versionHistory, { key: 'version-history', onClick: () => versionsDialog(host, sv) }),
    button(compareId !== null ? strings.detail.closeComparison : strings.detail.compare, {
      key: 'compare',
      disabled: compareId === null && state.scrolls.length < 2,
      onClick: toggleCompare,
    }),
    button(strings.detail.delete, { key: 'delete-scroll', danger: true, disabled: sv.active, onClick: () => deleteScrollDialog(host, sv) }),
  ]);

  const hintBox = el('div', { cls: 'hints' }, hints.map((h) => el('p', { cls: 'hint', text: h })));
  const slots = el('ol', { cls: 'slots', attrs: { 'aria-label': strings.detail.characters } });
  for (let slot = 0; slot < SLOT_COUNT; slot++) slots.append(slotRow(state, sv, slot));

  return el('section', { cls: 'pane' }, [
    header,
    toolbar,
    hintBox,
    el('h2', { cls: 'section-title', text: strings.detail.characters }),
    slots,
  ]);
}

function comparePane(state: State, other: ScrollView, sv: ScrollView): HTMLElement {
  const select = el('select', { key: 'compare-select' });
  for (const s of state.scrolls) {
    if (s.id !== sv.id) select.append(el('option', { text: s.name, attrs: { value: s.id } }));
  }
  select.value = other.id;
  select.addEventListener('change', () => {
    compareId = select.value;
    update();
  });

  const header = el('header', { cls: 'pane-header' }, [
    el('div', { cls: 'pane-title' }, [
      el('h1', { cls: 'pane-name', text: other.name }),
      other.active ? el('span', { cls: 'badge', text: strings.scrolls.active }) : null,
    ]),
    el('div', { cls: 'toolbar' }, [
      el('label', { cls: 'field field-inline' }, [
        el('span', { cls: 'field-label', text: strings.detail.compareWith }),
        select,
      ]),
    ]),
    el('p', { cls: 'hint', text: strings.detail.dropHint }),
  ]);

  const slots = el('ol', { cls: 'slots', attrs: { 'aria-label': strings.detail.characters } });
  for (let slot = 0; slot < SLOT_COUNT; slot++) slots.append(slotRow(state, other, slot));

  return el('section', { cls: 'pane pane-compare' }, [header, slots]);
}

function toggleCompare(): void {
  if (compareId !== null) {
    compareId = null;
  } else {
    compareId = state?.scrolls.find((s) => s.id !== selectedId)?.id ?? null;
  }
  update();
}

function slotRow(state: State, sv: ScrollView, slot: number): HTMLLIElement {
  const c = charAt(sv, slot);
  const comparing = compareId !== null;
  const li = el('li', { cls: cls('slot', !c && 'is-empty') });
  li.addEventListener('dragover', (e) => {
    if (dragSlot === null) return;
    e.preventDefault();
    const occupiedElsewhere = c !== undefined && dragSlot.scrollId !== sv.id;
    li.classList.add(occupiedElsewhere ? 'is-refused' : 'is-drop');
  });
  li.addEventListener('dragleave', () => li.classList.remove('is-drop', 'is-refused'));
  li.addEventListener('drop', (e) => {
    e.preventDefault();
    li.classList.remove('is-drop', 'is-refused');
    const src = dragSlot;
    dragSlot = null;
    if (src) dropOn(sv, slot, src);
  });

  const label = el('span', { cls: 'slot-number num', text: strings.detail.slotNumber(slot + 1) });
  if (!c) {
    li.append(label, el('span', { cls: 'slot-empty', text: strings.detail.emptySlot }));
    return li;
  }

  li.draggable = comparing;
  if (comparing) {
    li.addEventListener('dragstart', (e) => {
      dragSlot = { scrollId: sv.id, slot };
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', c.name);
      }
      li.classList.add('is-dragging');
    });
    li.addEventListener('dragend', () => {
      dragSlot = null;
      clearDragMarks();
    });
  }

  const locked = lockedBy(state, sv);
  li.append(
    label,
    el('div', { cls: 'slot-info' }, [
      el('span', { cls: 'slot-name', text: c.name }),
      el('span', { cls: 'num slot-level', text: strings.detail.level(c.level) }),
      el('span', { cls: 'num slot-time', text: playTime(c.seconds) }),
    ]),
    el('div', { cls: 'slot-actions' }, [
      button(strings.detail.moveOrCopy, {
        key: `move:${sv.id}:${slot}`,
        onClick: () => transferDialog(host, { fromId: sv.id, fromSlot: slot }),
      }),
      button(strings.detail.deleteCharacter, {
        key: `delete:${sv.id}:${slot}`,
        danger: true,
        disabled: locked,
        onClick: () => deleteCharacterDialog(host, sv, slot),
      }),
    ]),
  );
  return li;
}

// A character dropped from the other compared scroll. Occupied targets in another scroll are refused.
function dropOn(target: ScrollView, slot: number, src: { scrollId: string; slot: number }): void {
  if (src.scrollId !== target.id && charAt(target, slot) !== undefined) {
    banner = strings.detail.refused;
    update();
    return;
  }
  transferDialog(host, { fromId: src.scrollId, fromSlot: src.slot, toId: target.id, toSlot: slot, mode: 'move' });
}

// Status line

function renderStatus(): void {
  const bar = byId('status');
  bar.replaceChildren();
  if (!state) return;
  if (state.savePath) {
    bar.append(el('span', { cls: 'status-item num', text: strings.status.savePath(state.savePath) }));
  } else {
    bar.append(
      el('span', { cls: 'status-item status-warn', text: strings.status.noSave }),
      button(strings.status.chooseSave, {
        primary: true,
        key: 'choose-save',
        onClick: () => void run(() => host.api.chooseSaveFile()),
      }),
    );
  }
  bar.append(
    el('span', { cls: 'status-item num', text: strings.status.backups(formatSize(state.storageBytes)) }),
    el('span', { cls: 'status-item', text: state.gameRunning ? strings.status.gameRunning : strings.status.gameClosed }),
    button(strings.status.openBackups, {
      key: 'open-backups',
      onClick: () => void run(() => host.api.openBackupsFolder()),
    }),
  );
}

// Start

function main(): void {
  document.title = strings.app.title;
  const api = window.elditron;
  if (!api) {
    banner = strings.app.unreachable;
    update();
    return;
  }
  host = makeHost(api);
  api.onChange((next) => update(next));
  void run(() => api.getState());
}

main();
