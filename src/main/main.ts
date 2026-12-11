import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { atomicWrite } from '../core/files.ts';
import { Library } from '../core/library.ts';
import { findSaves, isGameRunning } from '../core/locate.ts';
import { Service } from '../core/service.ts';
import { UserError } from '../core/types.ts';

// The ELDITRON_* variables point a test run at throwaway copies.
const dataDir = () => process.env.ELDITRON_HOME || join(app.getPath('documents'), 'Elditron');
const settingsFile = () => join(dataDir(), 'settings.json');

let window: BrowserWindow | null = null;

function readSetting(): string | null {
  try { return JSON.parse(readFileSync(settingsFile(), 'utf8')).savePath ?? null; } catch { return null; }
}

let found: string | null = null;
function savePath(): string | null {
  const chosen = process.env.ELDITRON_SAVE || readSetting();
  if (chosen) return chosen;
  if (!found || !existsSync(found)) found = findSaves(homedir())[0]?.path ?? found;
  return found;
}

function start(): void {
  mkdirSync(dataDir(), { recursive: true });
  const library = new Library(dataDir());
  const service = new Service({ library, savePath, isGameRunning: () => isGameRunning(process.env.ELDITRON_PROC || '/proc') });
  const push = () => window?.webContents.send('changed', service.state());

  let startError: string | null = null;
  const fail = (e: unknown) => e instanceof UserError ? e.message : `Something went wrong: ${(e as Error).message}`;
  try { service.init(); } catch (e) { startError = fail(e); }

  const handle = (name: string, fn: (...args: any[]) => unknown) =>
    ipcMain.handle(name, async (event, ...args) => {
      if (event.senderFrame !== window?.webContents.mainFrame) return { error: 'Request refused.' };
      try {
        if (startError && name === 'getState') { const m = startError; startError = null; throw new UserError(m); }
        return { value: await fn(...args) };
      } catch (e) { return { error: fail(e) }; }
    });
  const act = (name: string, fn: (...args: any[]) => unknown) =>
    handle(name, async (...args) => { try { await fn(...args); } finally { push(); } return service.state(); });

  handle('getState', () => service.state());
  handle('versions', (id: string) => service.versions(id));
  handle('openBackupsFolder', async () => {
    const dir = join(dataDir(), 'backups');
    mkdirSync(dir, { recursive: true });
    await shell.openPath(dir);
  });
  for (const name of ['load', 'createEmpty', 'duplicate', 'rename', 'setNote', 'reorder', 'remove', 'restoreDeleted',
    'transfer', 'deleteCharacter', 'restoreVersion', 'deleteOldVersions'] as const) {
    act(name, (...args) => (service[name] as (...a: unknown[]) => void).apply(service, args));
  }
  const filters = [{ name: 'Seamless Co-op save', extensions: ['co2'] }];
  act('importScroll', async () => {
    const r = await dialog.showOpenDialog(window!, { title: 'Import a scroll', filters, properties: ['openFile'] });
    if (!r.canceled) service.importScroll(r.filePaths[0], basename(r.filePaths[0], '.co2'));
  });
  act('exportScroll', async (id: string) => {
    const name = library.get(id).name.replace(/[/\\]/g, '-');
    const r = await dialog.showSaveDialog(window!, { title: 'Export scroll', filters, defaultPath: join(app.getPath('documents'), `${name}.co2`) });
    if (!r.canceled && r.filePath) service.exportScroll(id, r.filePath);
  });
  act('chooseSaveFile', async () => {
    const r = await dialog.showOpenDialog(window!, { title: 'Choose your ER0000.co2', filters, properties: ['openFile', 'showHiddenFiles'] });
    if (r.canceled) return;
    if (basename(r.filePaths[0]).toLowerCase() !== 'er0000.co2') throw new UserError('Choose the file named ER0000.co2.');
    atomicWrite(settingsFile(), JSON.stringify({ savePath: r.filePaths[0] }, null, 2));
    service.init();
  });

  window = new BrowserWindow({
    width: 1200, height: 800, minWidth: 960, minHeight: 640, backgroundColor: '#12110E', title: 'Elditron',
    webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (e) => e.preventDefault());
  window.loadFile(join(__dirname, 'index.html'));

  const timer = setInterval(() => {
    try { if (service.tick()) push(); } catch (e) { console.error(fail(e)); }
  }, 3000);
  window.on('closed', () => { clearInterval(timer); window = null; });
}

if (!app.requestSingleInstanceLock()) app.quit(); // two copies would race over the same files
else {
  app.on('second-instance', () => { window?.restore(); window?.focus(); });
  Menu.setApplicationMenu(null);
  app.whenReady().then(start);
  app.on('window-all-closed', () => app.quit());
}
