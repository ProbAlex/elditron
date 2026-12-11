// Find the Seamless Co-op save, and tell whether the game is running.
export interface Shortcut { appid: number; name: string; exe: string }
export interface FoundSave { path: string; source: 'shortcut' | 'scan'; modified: number }

const todo = (): never => { throw new Error('not implemented'); };

/** Parse Steam's binary shortcuts.vdf. appid is returned unsigned. exe has surrounding quotes removed. */
export function parseShortcuts(_buf: Buffer): Shortcut[] { return todo(); }
/**
 * All ER0000.co2 files under the Steam installs in userHome (native and Flatpak).
 * Saves in the prefix of a shortcut whose exe ends in ersc_launcher.exe come first, then newest first.
 */
export function findSaves(_userHome: string): FoundSave[] { return todo(); }
/** True if any process has an argument whose file name is eldenring.exe or ersc_launcher.exe. */
export function isGameRunning(_procDir: string = '/proc'): boolean { return todo(); }
