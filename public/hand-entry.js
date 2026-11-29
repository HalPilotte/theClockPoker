export function emptyEntry() {
  return { slots: [null, null, null, null, null], table: '', flush: false };
}

export function tapRank(entry, rank) {
  const index = entry.slots.findIndex((slot) => !slot);
  if (index < 0) return entry;
  const slots = entry.slots.slice();
  slots[index] = rank;
  return { ...entry, slots };
}

export function tapSlot(entry, index) {
  if (!entry.slots[index]) return entry;
  const slots = entry.slots.slice();
  slots[index] = null;
  return { ...entry, slots };
}

export function clearEntry() {
  return emptyEntry();
}

export function canConfirm(entry) {
  const table = String(entry.table ?? '').trim();
  return entry.slots.every(Boolean) && /^[0-9]{1,4}$/.test(table);
}

export function confirmPayload(entry) {
  if (!canConfirm(entry)) return null;
  return {
    cards: entry.slots.slice(),
    flush: Boolean(entry.flush),
    table: String(entry.table).trim(),
  };
}

export function entryAfterConfirm(entry, ok) {
  if (!ok) return entry;
  return emptyEntry();
}
