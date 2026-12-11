// Small DOM helpers. Text always goes in through textContent or text nodes, never innerHTML.

export type Child = Node | string | null | undefined | false;

export interface ElOpts {
  cls?: string;
  text?: string;
  attrs?: Record<string, string>;
  key?: string; // focus key, used to restore focus after a re-render
}

export function cls(...names: (string | false | null | undefined)[]): string {
  return names.filter((n): n is string => typeof n === 'string' && n !== '').join(' ');
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  opts: ElOpts = {},
  children: Child[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (opts.cls) node.className = opts.cls;
  if (opts.text !== undefined) node.textContent = opts.text;
  for (const [name, value] of Object.entries(opts.attrs ?? {})) node.setAttribute(name, value);
  if (opts.key) node.dataset.focusKey = opts.key;
  for (const child of children) {
    if (child !== null && child !== undefined && child !== false) node.append(child);
  }
  return node;
}

// Buttons. Every button made here is disabled while an action is pending,
// unless it is marked always (for example Dismiss).
export interface BtnOpts {
  cls?: string;
  primary?: boolean;
  danger?: boolean;        // Dried blood outline
  dangerPrimary?: boolean; // Dried blood fill, for destructive confirms
  disabled?: boolean;
  always?: boolean;
  key?: string;
  type?: 'button' | 'submit';
  onClick?: () => void;
}

interface BtnState {
  disabled: boolean;
  always: boolean;
}

let busy = false;
const buttonState = new WeakMap<HTMLButtonElement, BtnState>();

function applyBusy(b: HTMLButtonElement): void {
  const s = buttonState.get(b);
  b.disabled = (s?.disabled ?? false) || (busy && !(s?.always ?? false));
}

export function button(label: string | Child[], o: BtnOpts = {}): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = o.type ?? 'button';
  b.className = cls('btn', o.primary && 'btn-primary', o.danger && 'btn-danger', o.dangerPrimary && 'btn-danger-primary', o.cls);
  if (typeof label === 'string') {
    b.textContent = label;
  } else {
    for (const child of label) if (child !== null && child !== undefined && child !== false) b.append(child);
  }
  if (o.key) b.dataset.focusKey = o.key;
  if (o.onClick) {
    const handler = o.onClick;
    b.addEventListener('click', () => handler());
  }
  buttonState.set(b, { disabled: o.disabled ?? false, always: o.always ?? false });
  applyBusy(b);
  return b;
}

export function setDisabled(b: HTMLButtonElement, disabled: boolean): void {
  const s = buttonState.get(b) ?? { disabled: false, always: false };
  s.disabled = disabled;
  buttonState.set(b, s);
  applyBusy(b);
}

export function setBusy(value: boolean): void {
  busy = value;
  for (const b of document.querySelectorAll('button')) applyBusy(b);
}

export function isBusy(): boolean {
  return busy;
}

// Focus keys survive re-renders: the element with the same key gets focus again.
export function captureFocus(): string | null {
  const active = document.activeElement as HTMLElement | null;
  return active?.dataset.focusKey ?? null;
}

export function restoreFocus(key: string | null): void {
  if (!key) return;
  const target = document.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(key)}"]`);
  if (target && !(target as HTMLButtonElement).disabled) target.focus();
}
