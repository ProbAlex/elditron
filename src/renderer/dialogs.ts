import type { ScrollView, State } from '../shared/api.ts';
import type { Version } from '../core/types.ts';
import { SLOT_COUNT } from '../core/types.ts';
import { button, el, setDisabled } from './dom.ts';
import { actionPair, labelled, note, openDialog, type Host } from './dialog.ts';
import { charAt, findScroll, formatDate, formatSize, lockedBy } from './model.ts';
import { strings } from './strings.ts';

export type { Host };

interface ConfirmSpec {
  title: string;
  body: string;
  action: string;
  key: string;
  danger?: boolean;
  locked?: string;
  task: () => Promise<State | void>;
}

// A dialog with one body note and a single action. The action closes the dialog on success.
function confirmDialog(host: Host, spec: ConfirmSpec): void {
  let d: HTMLDialogElement | null = null;
  const { cancel, action } = actionPair(() => d, {
    label: spec.action,
    danger: spec.danger,
    disabled: spec.locked !== undefined,
    key: spec.key,
    autofocus: !spec.danger,
    onClick: async () => {
      if (await host.run(spec.task)) d?.close();
    },
  });
  const body: Node[] = [note(spec.body)];
  if (spec.locked) body.push(note(spec.locked, `${spec.key}-reason`));
  d = openDialog({ title: spec.title, body, actions: [cancel, action] });
}

export function newScrollDialog(host: Host): void {
  let d: HTMLDialogElement | null = null;
  const input = el('input', { attrs: { type: 'text', autocomplete: 'off', autofocus: '' }, key: 'new-scroll-name' });
  const { cancel, action } = actionPair(() => d, {
    label: strings.dialogs.newScrollAction,
    disabled: true,
    key: 'new-scroll-create',
    onClick: async () => {
      const name = input.value.trim();
      if (!name) return;
      const before = new Set(host.state().scrolls.map((s) => s.id));
      if (await host.run(() => host.api.createEmpty(name))) {
        const added = host.state().scrolls.find((s) => !before.has(s.id));
        if (added) host.select(added.id);
        d?.close();
      }
    },
  });
  input.addEventListener('input', () => setDisabled(action, input.value.trim() === ''));
  d = openDialog({
    title: strings.dialogs.newScrollTitle,
    body: [labelled(strings.dialogs.newScrollLabel, input)],
    actions: [cancel, action],
  });
}

export function renameDialog(host: Host, sv: ScrollView): void {
  let d: HTMLDialogElement | null = null;
  const input = el('input', { attrs: { type: 'text', autocomplete: 'off', autofocus: '' }, key: 'rename-name' });
  input.value = sv.name;
  const { cancel, action } = actionPair(() => d, {
    label: strings.dialogs.renameAction,
    disabled: sv.name.trim() === '',
    key: 'rename-save',
    onClick: async () => {
      const name = input.value.trim();
      if (!name) return;
      if (await host.run(() => host.api.rename(sv.id, name))) d?.close();
    },
  });
  input.addEventListener('input', () => setDisabled(action, input.value.trim() === ''));
  d = openDialog({
    title: strings.dialogs.renameTitle,
    body: [labelled(strings.dialogs.renameLabel, input)],
    actions: [cancel, action],
  });
}

export function noteDialog(host: Host, sv: ScrollView): void {
  let d: HTMLDialogElement | null = null;
  const area = el('textarea', { attrs: { rows: '5', autofocus: '' }, key: 'note-text' });
  area.value = sv.note;
  const { cancel, action } = actionPair(() => d, {
    label: strings.dialogs.noteAction,
    key: 'note-save',
    onClick: async () => {
      if (await host.run(() => host.api.setNote(sv.id, area.value))) d?.close();
    },
  });
  d = openDialog({
    title: strings.dialogs.noteTitle,
    body: [labelled(strings.dialogs.noteLabel, area)],
    actions: [cancel, action],
  });
}

export function loadDialog(host: Host, sv: ScrollView): void {
  const state = host.state();
  const locked = sv.active ? strings.detail.loadActive : state.gameRunning ? strings.detail.loadGameRunning : undefined;
  confirmDialog(host, {
    title: strings.dialogs.loadTitle(sv.name),
    body: strings.dialogs.loadBody,
    action: strings.dialogs.loadAction,
    key: 'load-confirm',
    locked,
    task: () => host.api.load(sv.id),
  });
}

export function deleteScrollDialog(host: Host, sv: ScrollView): void {
  confirmDialog(host, {
    title: strings.dialogs.deleteTitle(sv.name),
    body: strings.dialogs.deleteBody,
    action: strings.dialogs.deleteAction,
    key: 'delete-scroll-confirm',
    danger: true,
    task: () => host.api.remove(sv.id),
  });
}

export function deleteCharacterDialog(host: Host, sv: ScrollView, slot: number): void {
  const c = charAt(sv, slot);
  if (!c) {
    host.fail(new Error(strings.errors.noCharacter));
    return;
  }
  const locked = lockedBy(host.state(), sv) ? strings.detail.locked : undefined;
  confirmDialog(host, {
    title: strings.dialogs.deleteCharacterTitle(c.name),
    body: strings.dialogs.deleteCharacterBody(slot + 1, sv.name),
    action: strings.dialogs.deleteCharacterAction,
    key: 'delete-character-confirm',
    danger: true,
    locked,
    task: () => host.api.deleteCharacter(sv.id, slot),
  });
}

export interface TransferStart {
  fromId: string;
  fromSlot: number;
  toId?: string;
  toSlot?: number;
  mode?: 'move' | 'copy';
}

export function transferDialog(host: Host, start: TransferStart): void {
  const from0 = findScroll(host.state(), start.fromId);
  const char0 = from0 ? charAt(from0, start.fromSlot) : undefined;
  if (!from0 || !char0) {
    host.fail(new Error(strings.errors.noCharacter));
    return;
  }

  let d: HTMLDialogElement | null = null;
  let mode: 'move' | 'copy' = start.mode ?? 'move';
  let destId = start.toId ?? start.fromId;
  let slotChoice: number | null = start.toSlot ?? null;

  const destSelect = el('select', { key: 'transfer-dest' });
  const slotSelect = el('select', { key: 'transfer-slot' });
  const moveInput = el('input', { attrs: { type: 'radio', name: 'transfer-mode', value: 'move' }, key: 'transfer-move' });
  const copyInput = el('input', { attrs: { type: 'radio', name: 'transfer-mode', value: 'copy' }, key: 'transfer-copy' });
  moveInput.checked = mode === 'move';
  copyInput.checked = mode === 'copy';
  const hint = el('p', { cls: 'dialog-note', key: 'transfer-hint' });
  const noSlots = el('p', { cls: 'dialog-note', text: strings.transfer.noSlots });
  const reason = el('p', { cls: 'dialog-note dialog-reason', key: 'transfer-reason' });

  const update = (): void => {
    const state = host.state();
    const from = findScroll(state, start.fromId);
    if (!from) {
      d?.close();
      return;
    }
    destSelect.replaceChildren(
      ...state.scrolls.map((s) =>
        el('option', { text: s.name + (s.active ? strings.detail.activeSuffix : ''), attrs: { value: s.id } }),
      ),
    );
    if (!state.scrolls.some((s) => s.id === destId)) destId = start.fromId;
    destSelect.value = destId;
    const dest = findScroll(state, destId) ?? from;

    const same = dest.id === from.id;
    const swap = same && mode === 'move';
    const options: HTMLOptionElement[] = [];
    for (let slot = 0; slot < SLOT_COUNT; slot++) {
      if (same && slot === start.fromSlot) continue;
      const occupant = charAt(dest, slot);
      if (occupant && !swap) continue;
      options.push(
        el('option', {
          text: occupant ? strings.transfer.slotSwap(slot + 1, occupant.name) : strings.transfer.slotEmpty(slot + 1),
          attrs: { value: String(slot) },
        }),
      );
    }
    slotSelect.replaceChildren(...options);
    if (slotChoice !== null && options.some((o) => o.value === String(slotChoice))) {
      slotSelect.value = String(slotChoice);
    }
    slotChoice = slotSelect.value === '' ? null : Number(slotSelect.value);

    const hintLines = [mode === 'move' ? strings.transfer.moveHint : strings.transfer.copyHint];
    if (swap) hintLines.push(strings.transfer.swapHint);
    hint.textContent = hintLines.join(' ');
    noSlots.hidden = options.length > 0;

    const locked = state.gameRunning && (dest.active || (from.active && mode === 'move'));
    reason.textContent = locked ? strings.detail.locked : '';
    reason.hidden = !locked;

    action.textContent = mode === 'move' ? strings.transfer.moveAction : strings.transfer.copyAction;
    setDisabled(action, locked || options.length === 0 || charAt(from, start.fromSlot) === undefined);
  };

  moveInput.addEventListener('change', () => {
    mode = 'move';
    update();
  });
  copyInput.addEventListener('change', () => {
    mode = 'copy';
    update();
  });
  destSelect.addEventListener('change', () => {
    destId = destSelect.value;
    slotChoice = null;
    update();
  });
  slotSelect.addEventListener('change', () => {
    slotChoice = slotSelect.value === '' ? null : Number(slotSelect.value);
  });

  const { cancel, action } = actionPair(() => d, {
    label: strings.transfer.moveAction,
    key: 'transfer-submit',
    onClick: async () => {
      if (slotChoice === null) return;
      const req = { fromId: start.fromId, fromSlot: start.fromSlot, toId: destId, toSlot: slotChoice, mode };
      if (await host.run(() => host.api.transfer(req))) d?.close();
    },
  });

  d = openDialog({
    title: strings.transfer.title,
    body: [
      note(strings.transfer.from(char0.name, from0.name)),
      labelled(strings.transfer.destScroll, destSelect),
      el('fieldset', { cls: 'choices' }, [
        el('legend', { text: strings.transfer.mode }),
        el('label', { cls: 'choice' }, [moveInput, el('span', { text: strings.transfer.move })]),
        el('label', { cls: 'choice' }, [copyInput, el('span', { text: strings.transfer.copy })]),
      ]),
      hint,
      labelled(strings.transfer.destSlot, slotSelect),
      noSlots,
      reason,
    ],
    actions: [cancel, action],
    refresh: update,
  });
  update();
}

export function versionsDialog(host: Host, sv: ScrollView): void {
  let d: HTMLDialogElement | null = null;
  let versions: Version[] | null = null;
  const lockedNote = el('p', { cls: 'dialog-note', key: 'versions-locked' });
  const list = el('ul', { cls: 'version-list' });

  const render = (): void => {
    const current = findScroll(host.state(), sv.id);
    const locked = current !== undefined && lockedBy(host.state(), current);
    lockedNote.textContent = locked ? strings.dialogs.versionsLocked : '';
    lockedNote.hidden = !locked;
    if (versions === null) {
      list.replaceChildren(el('li', { cls: 'empty', text: strings.dialogs.versionsLoading }));
      return;
    }
    if (versions.length === 0) {
      list.replaceChildren(el('li', { cls: 'empty', text: strings.dialogs.versionsEmpty }));
      return;
    }
    list.replaceChildren(
      ...versions.map((v) =>
        el('li', { cls: 'version-row' }, [
          el('div', { cls: 'version-main' }, [
            el('span', { cls: 'num', text: formatDate(v.createdAt) }),
            el('span', { cls: 'version-reason', text: v.reason }),
            el('span', { cls: 'num version-size', text: formatSize(v.size) }),
          ]),
          button(strings.dialogs.restore, {
            key: `restore-version-${v.id}`,
            disabled: locked,
            onClick: () =>
              confirmDialog(host, {
                title: strings.dialogs.restoreVersionTitle,
                body: strings.dialogs.restoreVersionBody,
                action: strings.dialogs.restoreVersionAction,
                key: 'restore-version-confirm',
                task: () => host.api.restoreVersion(v.id),
              }),
          }),
        ]),
      ),
    );
  };

  const load = async (): Promise<void> => {
    try {
      versions = await host.api.versions(sv.id);
    } catch (err) {
      host.fail(err);
      versions = [];
    }
    render();
  };

  const cleanup = button(strings.dialogs.versionsCleanup, {
    key: 'versions-cleanup',
    onClick: () => cleanupDialog(host),
  });
  const close = button(strings.app.close, { primary: true, key: 'versions-close', onClick: () => d?.close() });
  d = openDialog({
    title: strings.dialogs.versionsTitle(sv.name),
    cls: 'dialog-wide',
    body: [lockedNote, list],
    actions: [cleanup, close],
    refresh: () => void load(),
  });
  render();
  void load();
}

export function cleanupDialog(host: Host): void {
  let d: HTMLDialogElement | null = null;
  const input = el('input', {
    attrs: { type: 'number', min: '1', step: '1', value: '5', autofocus: '' },
    key: 'cleanup-keep',
  });
  const text = el('p', { cls: 'dialog-note', key: 'cleanup-text' });
  const keepValue = (): number | null => {
    const n = Number(input.value);
    return input.value !== '' && Number.isInteger(n) && n >= 1 ? n : null;
  };
  const { cancel, action } = actionPair(() => d, {
    label: strings.dialogs.cleanupAction,
    danger: true,
    key: 'cleanup-confirm',
    onClick: async () => {
      const keep = keepValue();
      if (keep === null) return;
      if (await host.run(() => host.api.deleteOldVersions(keep))) d?.close();
    },
  });
  const update = (): void => {
    const keep = keepValue();
    text.textContent = keep === null ? strings.dialogs.cleanupInvalid : strings.dialogs.cleanupBody(keep);
    setDisabled(action, keep === null);
  };
  input.addEventListener('input', update);
  d = openDialog({
    title: strings.dialogs.cleanupTitle,
    body: [labelled(strings.dialogs.cleanupLabel, input), text],
    actions: [cancel, action],
  });
  update();
}

export function deletedDialog(host: Host): void {
  let d: HTMLDialogElement | null = null;
  const list = el('ul', { cls: 'version-list', key: 'deleted-list' });
  const render = (): void => {
    const items = host.state().deleted;
    if (items.length === 0) {
      list.replaceChildren(el('li', { cls: 'empty', text: strings.dialogs.deletedEmpty }));
      return;
    }
    list.replaceChildren(
      ...items.map((s) =>
        el('li', { cls: 'version-row' }, [
          el('div', { cls: 'version-main' }, [
            el('span', { cls: 'scroll-name', text: s.name }),
            el('span', { cls: 'num version-size', text: strings.dialogs.deletedCreated(formatDate(s.createdAt)) }),
          ]),
          button(strings.dialogs.restore, {
            key: `restore-deleted-${s.id}`,
            onClick: () => void host.run(() => host.api.restoreDeleted(s.id)),
          }),
        ]),
      ),
    );
  };
  const close = button(strings.app.close, { primary: true, key: 'deleted-close', onClick: () => d?.close() });
  d = openDialog({
    title: strings.dialogs.deletedTitle,
    cls: 'dialog-wide',
    body: [list],
    actions: [close],
    refresh: render,
  });
  render();
}
