import type { Api, State } from '../shared/api.ts';
import { button, captureFocus, el, cls, restoreFocus } from './dom.ts';
import { strings } from './strings.ts';

// What the dialogs need from the app. Dialogs live outside the re-rendered regions,
// so an open dialog is never closed or rebuilt by a state change.
export interface Host {
  api: Api;
  state(): State;
  run(task: () => Promise<State | void>): Promise<boolean>;
  select(id: string): void;
  fail(err: unknown): void;
}

interface OpenEntry {
  el: HTMLDialogElement;
  refresh?: () => void;
}

const open: OpenEntry[] = [];
let seq = 0;

export interface DialogSpec {
  title: string;
  cls?: string;
  body: Node[];
  actions: HTMLElement[]; // in order: secondary first, primary last
  refresh?: () => void;
}

export function openDialog(spec: DialogSpec): HTMLDialogElement {
  const focusKey = captureFocus();
  const titleId = `dialog-title-${++seq}`;
  const title = el('h2', { cls: 'dialog-title', text: spec.title });
  title.id = titleId;
  const form = el('form', { cls: 'dialog-form' }, [
    title,
    ...spec.body,
    el('div', { cls: 'dialog-actions' }, spec.actions),
  ]);
  form.addEventListener('submit', (e) => e.preventDefault());
  const dlg = el('dialog', { cls: cls('dialog', spec.cls) }, [form]);
  dlg.setAttribute('aria-labelledby', titleId);
  const entry: OpenEntry = { el: dlg, refresh: spec.refresh };
  open.push(entry);
  dlg.addEventListener('close', () => {
    const i = open.indexOf(entry);
    if (i >= 0) open.splice(i, 1);
    dlg.remove();
    restoreFocus(focusKey);
  });
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}

export function refreshDialogs(): void {
  for (const entry of [...open]) entry.refresh?.();
}

export function labelled(text: string, control: HTMLElement): HTMLLabelElement {
  return el('label', { cls: 'field' }, [el('span', { cls: 'field-label', text }), control]);
}

export function note(text: string, key?: string): HTMLParagraphElement {
  return el('p', { cls: 'dialog-note', text, key });
}

// Cancel on the left, the one primary action on the right.
export function actionPair(
  dlg: () => HTMLDialogElement | null,
  primary: { label: string; onClick: () => void; danger?: boolean; disabled?: boolean; key: string; autofocus?: boolean },
): { cancel: HTMLButtonElement; action: HTMLButtonElement } {
  const cancel = button(strings.app.cancel, {
    key: `${primary.key}-cancel`,
    onClick: () => dlg()?.close(),
  });
  const action = button(primary.label, {
    primary: !primary.danger,
    dangerPrimary: primary.danger,
    disabled: primary.disabled,
    key: primary.key,
    type: 'submit', // Enter in a text field runs the primary action
    onClick: primary.onClick,
  });
  if (primary.autofocus) action.setAttribute('autofocus', '');
  return { cancel, action };
}
