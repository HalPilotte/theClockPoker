export type Entry = {
  slots: (string | null)[];
  table: string;
  flush: boolean;
};

export function emptyEntry(): Entry;
export function tapRank(entry: Entry, rank: string): Entry;
export function tapSlot(entry: Entry, index: number): Entry;
export function clearEntry(): Entry;
export function canConfirm(entry: Entry): boolean;
export function confirmPayload(entry: Entry): { cards: string[]; flush: boolean; table: string } | null;
export function entryAfterConfirm(entry: Entry, ok: boolean): Entry;
