const SLOTS = ['top-left', 'top-right'];
const HASH = /^[0-9a-f]{8}$/;

export function headerName(state) {
  if (!state || state.mode === 'outside') return '';
  return typeof state.sessionName === 'string' ? state.sessionName : '';
}

/** Countdown from serverNow and periodEnd. Falls back to the server string. */
export function countdownText(state) {
  const end = state && typeof state.periodEnd === 'string' ? Date.parse(state.periodEnd) : Number.NaN;
  const now = state && typeof state.serverNow === 'string' ? Date.parse(state.serverNow) : Number.NaN;
  if (Number.isFinite(end) && Number.isFinite(now)) {
    const remaining = Math.max(0, Math.ceil((end - now) / 1000));
    const minutes = Math.floor(remaining / 60);
    const seconds = remaining % 60;
    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  if (state && typeof state.countdown === 'string' && state.countdown.length > 0) return state.countdown;
  return '—';
}

export function logoSrc(slot, hash) {
  if (!SLOTS.includes(slot)) return null;
  if (typeof hash !== 'string' || !HASH.test(hash)) return null;
  return `/api/branding/${slot}?v=${hash}`;
}

export function applyDisplayFrame(frame, state) {
  frame.sessionName.textContent = headerName(state);
  frame.countdown.textContent = countdownText(state);
  const hashes = state && state.branding ? state.branding : {};
  for (const slot of SLOTS) {
    const host = frame.logos[slot];
    const src = logoSrc(slot, hashes[slot]);
    const current = typeof host.querySelector === 'function' ? host.querySelector('img') : null;
    if (!src) {
      if (current) host.replaceChildren();
      continue;
    }
    if (current && current.getAttribute('src') === src) continue;
    host.replaceChildren();
    const img = host.ownerDocument.createElement('img');
    img.alt = '';
    img.src = src;
    host.append(img);
  }
}
