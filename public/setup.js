import { connectState, gate, postJson } from '/live.js';

const pinPanel = document.querySelector('#pin-panel');
const app = document.querySelector('#app');
const form = document.querySelector('#form');
const error = document.querySelector('#error');
const list = document.querySelector('#list');
let editing = '';

const openPin = document.querySelector('#open-pin');

function showError(message) {
  const needsPin = message === 'PIN not set';
  error.textContent = needsPin ? 'Set a staff PIN before saving a session.' : (message || '');
  openPin.hidden = !needsPin;
}

function payload() {
  return {
    name: document.querySelector('#name').value,
    start: document.querySelector('#start').value,
    end: document.querySelector('#end').value,
    intervalMin: Number(document.querySelector('#interval').value),
    payout: Number(document.querySelector('#payout').value),
  };
}

function fill(session) {
  editing = session ? session.id : '';
  document.querySelector('#name').value = session ? session.name : '';
  document.querySelector('#start').value = session ? session.start : '';
  document.querySelector('#end').value = session ? session.end : '';
  document.querySelector('#interval').value = session ? String(session.intervalMin) : '';
  document.querySelector('#payout').value = session ? String(session.payout) : '';
}

async function load() {
  const res = await fetch('/api/sessions', { cache: 'no-store', credentials: 'same-origin' });
  if (!res.ok) return;
  const data = await res.json();
  list.replaceChildren();
  for (const session of data.sessions) {
    const card = document.createElement('article');
    card.className = 'session-card';
    const title = document.createElement('h2');
    title.textContent = session.name;
    title.setAttribute('data-testid', 'setup-session');
    const meta = document.createElement('p');
    meta.textContent = `${session.start}–${session.end}  every ${session.intervalMin} min  $${session.payout}`;
    const row = document.createElement('div');
    row.className = 'actions';
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'button';
    edit.textContent = 'Edit';
    edit.setAttribute('data-testid', 'setup-edit');
    edit.addEventListener('click', () => fill(session));
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'button';
    remove.textContent = 'Delete';
    remove.addEventListener('click', async () => {
      const result = await postJson('/api/sessions/delete', { id: session.id });
      if (!result.res.ok) showError(result.data.error || 'Could not delete.');
      else {
        if (editing === session.id) fill(null);
        await load();
      }
    });
    row.append(edit, remove);
    card.append(title, meta, row);
    list.append(card);
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  showError('');
  const body = payload();
  const url = editing ? '/api/sessions/update' : '/api/sessions';
  const result = await postJson(url, editing ? { ...body, id: editing } : body);
  if (!result.res.ok) {
    showError(result.data.error || 'Could not save.');
    return;
  }
  fill(null);
  await load();
});

document.querySelector('#cancel').addEventListener('click', () => {
  fill(null);
  showError('');
});

openPin.addEventListener('click', () => {
  const host = window.theclockpoker;
  if (!host || typeof host.openPinDialog !== 'function') return;
  void host.openPinDialog();
});

document.querySelector('#sound').addEventListener('change', async (event) => {
  const result = await postJson('/api/settings/sound', { enabled: event.target.checked });
  if (!result.res.ok) showError(result.data.error || 'Could not save sound.');
});

document.querySelector('#test-sound').addEventListener('click', async () => {
  const result = await postJson('/api/sound/test', {});
  if (!result.res.ok) {
    showError(result.data.error || 'Could not test sound.');
    return;
  }
  showError(result.data.played
    ? 'Sent to the display. Tap the TV once if you have not already, and turn the volume up.'
    : 'Sound is off. Turn it on, then test again.');
});

const logoError = document.querySelector('#logo-error');

function showLogoError(message) {
  logoError.textContent = message || '';
}

function showLogo(slot, hash) {
  const img = document.querySelector(`#logo-${slot}-preview`);
  const next = typeof hash === 'string' && /^[0-9a-f]{8}$/.test(hash) ? `/api/branding/${slot}?v=${hash}` : '';
  if (!next) {
    img.hidden = true;
    img.removeAttribute('src');
    return;
  }
  if (img.getAttribute('src') !== next) {
    img.alt = '';
    img.src = next;
  }
  img.hidden = false;
}

async function uploadLogo(slot) {
  const input = document.querySelector(`#logo-${slot}-file`);
  const file = input.files && input.files[0];
  showLogoError('');
  if (!file) {
    showLogoError('Choose a PNG, JPEG, or WebP file.');
    return;
  }
  const res = await fetch(`/api/branding/${slot}`, {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'content-type': file.type || 'application/octet-stream' },
    body: file,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    showLogoError(data.error || 'Could not upload the logo.');
    return;
  }
  input.value = '';
  showLogo(slot, data.hash);
}

async function clearLogo(slot) {
  showLogoError('');
  const res = await fetch(`/api/branding/${slot}`, {
    method: 'DELETE',
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    showLogoError(data.error || 'Could not clear the logo.');
    return;
  }
  showLogo(slot, null);
}

for (const slot of ['top-left', 'top-right']) {
  document.querySelector(`#logo-${slot}-upload`).addEventListener('click', () => {
    void uploadLogo(slot);
  });
  document.querySelector(`#logo-${slot}-clear`).addEventListener('click', () => {
    void clearLogo(slot);
  });
}

connectState((state) => {
  const box = document.querySelector('#sound');
  if (document.activeElement !== box) box.checked = Boolean(state.soundEnabled);
  const branding = state.branding || {};
  showLogo('top-left', branding['top-left']);
  showLogo('top-right', branding['top-right']);
});

gate(pinPanel, app, document.querySelector('#pin-form'), document.querySelector('#pin'), document.querySelector('#pin-error'), () => {
  void load();
});
