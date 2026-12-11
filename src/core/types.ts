export const SLOT_COUNT = 10;

export interface Character { slot: number; name: string; level: number; seconds: number }
export interface SaveInfo { steamId: string; characters: Character[] }

export interface Scroll {
  id: string;
  name: string;
  note: string;
  createdAt: string;           // ISO 8601
  lastLoadedAt: string | null; // ISO 8601
}

export interface Version {
  id: string;        // folder name under backups/
  scrollId: string;
  scrollName: string;
  reason: string;    // short human text, e.g. "Before loading another scroll"
  createdAt: string;
  sha256: string;
  size: number;
}

/** An error whose message is safe to show to the user as is. */
export class UserError extends Error {}
