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
//   A fresh library with a damaged or missing live save stays empty.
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
import type { State, TransferRequest } from '../shared/api.ts';
import type { Library } from './library.ts';
import type { Version } from './types.ts';

export interface ServiceOptions {
  library: Library;
  savePath: () => string | null;  // live save; may not exist yet
  isGameRunning: () => boolean;
  now?: () => Date;
}

const todo = (): never => { throw new Error('not implemented'); };

export class Service {
  constructor(_options: ServiceOptions) {}
  init(): void { todo(); }
  state(): State { return todo(); }
  tick(): boolean { return todo(); }
  load(_id: string): void { todo(); }
  createEmpty(_name: string): void { todo(); }
  duplicate(_id: string): void { todo(); }
  rename(_id: string, _name: string): void { todo(); }
  setNote(_id: string, _note: string): void { todo(); }
  reorder(_ids: string[]): void { todo(); }
  remove(_id: string): void { todo(); }
  restoreDeleted(_id: string): void { todo(); }
  importScroll(_path: string, _name: string): void { todo(); }
  exportScroll(_id: string, _path: string): void { todo(); }
  transfer(_request: TransferRequest): void { todo(); }
  deleteCharacter(_id: string, _slot: number): void { todo(); }
  versions(_scrollId: string): Version[] { return todo(); }
  restoreVersion(_versionId: string): void { todo(); }
  deleteOldVersions(_keepPerScroll: number): void { todo(); }
}
