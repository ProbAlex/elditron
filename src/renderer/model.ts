import type { ScrollView, State } from '../shared/api.ts';
import type { Character } from '../core/types.ts';
import { strings } from './strings.ts';

export function findScroll(state: State | null, id: string | null): ScrollView | undefined {
  if (!state || id === null) return undefined;
  return state.scrolls.find((s) => s.id === id);
}

export function charAt(sv: ScrollView, slot: number): Character | undefined {
  return sv.characters.find((c) => c.slot === slot);
}

// Changing the active scroll's characters is blocked while the game runs.
export function changesActive(sv: ScrollView, moves: boolean): boolean {
  return sv.active && moves;
}

export function lockedBy(state: State, sv: ScrollView): boolean {
  return state.gameRunning && sv.active;
}

export function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function formatSize(bytes: number): string {
  const u = strings.units;
  if (bytes < 1024) return `${bytes} ${u.bytes}`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} ${u.kb}`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} ${u.mb}`;
  return `${(bytes / 1024 ** 3).toFixed(2)} ${u.gb}`;
}

export function playTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds / 60));
  return strings.detail.playTime(Math.floor(total / 60), total % 60);
}
