import { connectState, gate, postJson } from '/live.js';
import { canConfirm, clearEntry, confirmPayload, emptyEntry, entryAfterConfirm, tapRank, tapSlot } from '/hand-entry.js';

const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'];
let entry = emptyEntry();

const pinPanel = document.querySelector('#pin-panel');
const app = document.querySelector('#app');
const slotsEl = document.querySelector('#slots');
const ranksEl = document.querySelector('#ranks');
const error = document.querySelector('#error');
const confirmButton = document.querySelector('#confirm');
const tableInput = document.querySelector('#table');

history.scrollRestoration = 'manual';

function pinToTop() {
  scrollTo(0, 0);
}

pinToTop();
addEventListener('pageshow', (event) => {
  if (event.persisted) pinToTop();
  pinToTop();
});

function syncForm() {
  entry = { ...entry, table: tableInput.value.trim(), flush: false };
  confirmButton.disabled = !canConfirm(entry);
}

function paintSlots() {
  slotsEl.replaceChildren();
  entry.slots.forEach((rank, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = rank ? 'slot filled' : 'slot';
    if (rank) {
      const face = document.createElement('span');
      face.className = 'slot-rank';
      face.textContent = rank;
      button.append(face);
    }
    button.addEventListener('click', () => {
      entry = tapSlot(entry, index);
      paintSlots();
      syncForm();
    });
    slotsEl.append(button);
  });
}

function paintRanks() {
  ranksEl.replaceChildren();
  for (const rank of RANKS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'rank-key';
    button.textContent = rank;
    button.setAttribute('data-testid', `control-rank-${rank}`);
    button.addEventListener('click', () => {
      entry = tapRank(entry, rank);
      paintSlots();
      syncForm();
    });
    ranksEl.append(button);
  }
}

function showError(message) {
  error.textContent = message || '';
}

confirmButton.addEventListener('click', async () => {
  syncForm();
  const payload = confirmPayload(entry);
  if (!payload) return;
  showError('');
  try {
    const { res, data } = await postJson('/api/hand/set', payload);
    if (!res.ok) {
      showError(data.error || 'Could not set the hand.');
      return;
    }
    entry = entryAfterConfirm(entry, true);
    tableInput.value = '';
    paintSlots();
    syncForm();
  } catch {
    showError('Could not set the hand.');
  }
});

document.querySelector('#clear').addEventListener('click', async () => {
  entry = clearEntry();
  tableInput.value = '';
  paintSlots();
  syncForm();
  const { res, data } = await postJson('/api/hand/clear', {});
  if (!res.ok) showError(data.error || 'Could not clear.');
});

document.querySelector('#undo').addEventListener('click', async () => {
  const { res, data } = await postJson('/api/hand/undo', {});
  if (!res.ok) showError(data.error || 'Nothing to undo.');
});

tableInput.addEventListener('input', syncForm);

connectState((state) => {
  const live = document.querySelector('#live-now');
  if (state.mode === 'live' || state.mode === 'hold') {
    const cards = (state.cards || []).join('');
    live.textContent = `On the TV: ${cards}${state.flush ? ' FLUSH' : ''}  Table ${state.table}${state.winner ? '  WINNER' : ''}`;
  } else {
    live.textContent = 'On the TV: no hand yet';
  }
});

paintSlots();
paintRanks();
syncForm();
gate(pinPanel, app, document.querySelector('#pin-form'), document.querySelector('#pin'), document.querySelector('#pin-error'), () => {});

const OFFLINE_BADGE = 'Remote access offline — local clock active';
const tunnelWarning = document.querySelector('#tunnel-warning');
const tunnelBadge = document.querySelector('#tunnel-badge');

async function refreshTunnelStatus() {
  const host = globalThis.theclockpoker;
  if (!host || typeof host.getTunnelStatus !== 'function') return;
  try {
    const status = await host.getTunnelStatus();
    const warning = status && typeof status.warning === 'string' ? status.warning : '';
    if (tunnelWarning) {
      tunnelWarning.hidden = warning.length === 0;
      tunnelWarning.textContent = warning;
    }
    const down = !status || status.remote !== 'up';
    if (tunnelBadge) {
      tunnelBadge.hidden = !down;
      tunnelBadge.textContent = down ? OFFLINE_BADGE : '';
    }
  } catch {
    if (tunnelWarning) tunnelWarning.hidden = true;
    if (tunnelBadge) {
      tunnelBadge.hidden = false;
      tunnelBadge.textContent = OFFLINE_BADGE;
    }
  }
}

void refreshTunnelStatus();
setInterval(() => {
  void refreshTunnelStatus();
}, 5000);
