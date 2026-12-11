import { contextBridge, ipcRenderer } from 'electron';

const call = (name: string) => async (...args: unknown[]) => {
  const result = await ipcRenderer.invoke(name, ...args);
  if (result.error) throw new Error(result.error);
  return result.value;
};

const names = ['getState', 'load', 'createEmpty', 'duplicate', 'rename', 'setNote', 'reorder', 'remove', 'restoreDeleted',
  'importScroll', 'exportScroll', 'transfer', 'deleteCharacter', 'versions', 'restoreVersion', 'deleteOldVersions',
  'chooseSaveFile', 'openBackupsFolder'];

contextBridge.exposeInMainWorld('elditron', {
  ...Object.fromEntries(names.map((n) => [n, call(n)])),
  onChange: (listener: (state: unknown) => void) => { ipcRenderer.on('changed', (_e, state) => listener(state)); },
});
