import type { Character, Scroll, Version } from '../core/types.ts';

export interface ScrollView extends Scroll {
  characters: Character[];
  active: boolean;
  error: string | null; // set when the file is missing or damaged
}

export interface State {
  scrolls: ScrollView[];  // in user order
  deleted: Scroll[];
  savePath: string | null; // live Seamless Co-op save; null when not found
  gameRunning: boolean;
  storageBytes: number;    // space used by backups
}

export interface TransferRequest {
  fromId: string; fromSlot: number;
  toId: string; toSlot: number;   // toSlot must be empty, except for a move within one scroll, which swaps
  mode: 'move' | 'copy';
}

/** What the renderer sees as window.elditron. Failures reject with an Error whose message is user-readable. */
export interface Api {
  getState(): Promise<State>;
  load(id: string): Promise<State>;
  createEmpty(name: string): Promise<State>;
  duplicate(id: string): Promise<State>;
  rename(id: string, name: string): Promise<State>;
  setNote(id: string, note: string): Promise<State>;
  reorder(ids: string[]): Promise<State>;
  remove(id: string): Promise<State>;
  restoreDeleted(id: string): Promise<State>;
  importScroll(): Promise<State>;           // main process shows the file picker
  exportScroll(id: string): Promise<State>; // main process shows the save dialog
  transfer(req: TransferRequest): Promise<State>;
  deleteCharacter(id: string, slot: number): Promise<State>;
  versions(scrollId: string): Promise<Version[]>; // newest first
  restoreVersion(versionId: string): Promise<State>;
  deleteOldVersions(keepPerScroll: number): Promise<State>;
  chooseSaveFile(): Promise<State>;         // main process shows the file picker
  openBackupsFolder(): Promise<void>;
  onChange(listener: (state: State) => void): void; // pushed when files or the game change
}
