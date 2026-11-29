import { connectState, playBell } from '/live.js';
import { applyDisplayFrame } from '/display-view.js';

const sessionName = document.querySelector('#session-name');
const hand = document.querySelector('#hand');
const flush = document.querySelector('#flush');
const winner = document.querySelector('#winner');
const outside = document.querySelector('#outside');
const countdown = document.querySelector('#countdown');
const table = document.querySelector('#table');
const payout = document.querySelector('#payout');
const unlock = document.querySelector('#sound-unlock');

let audio = null;
let linedUp = false;
let chimeSeen = 0;
let testSeen = 0;

unlock.addEventListener('click', async () => {
  const ctx = new AudioContext();
  await ctx.resume();
  audio = ctx;
  playBell(ctx);
  unlock.remove();
});

function armCardFallback() {
  if (CSS.supports('font-size', '1cqh')) return;
  const observer = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const rank = entry.target.querySelector('.rank');
      if (rank) rank.style.fontSize = `${entry.contentRect.height * 0.62}px`;
    }
  });
  for (const card of hand.querySelectorAll('.card')) observer.observe(card);
}

function render(state) {
  const inSession = state.mode !== 'outside';
  applyDisplayFrame({
    sessionName,
    countdown,
    logos: {
      'top-left': document.querySelector('#logo-top-left'),
      'top-right': document.querySelector('#logo-top-right'),
    },
  }, state);
  outside.hidden = inSession;
  outside.textContent = state.outsideMessage || '';
  hand.hidden = !inSession;
  winner.hidden = !state.winner;
  flush.hidden = !state.flush || !inSession;
  table.textContent = state.table || '—';
  payout.textContent = state.payoutLabel || '—';
  hand.replaceChildren();
  if (!inSession) return;
  for (const rank of state.cards || []) {
    const card = document.createElement('div');
    card.className = 'card';
    if (rank) {
      const span = document.createElement('span');
      span.className = 'rank';
      span.textContent = rank;
      card.append(span);
    }
    hand.append(card);
  }
  armCardFallback();
}

connectState((state) => {
  render(state);
  if (!linedUp) {
    chimeSeen = state.chimeSeq;
    testSeen = state.testSeq;
    linedUp = true;
    return;
  }
  const chime = state.chimeSeq !== chimeSeen;
  const test = state.testSeq !== testSeen;
  chimeSeen = state.chimeSeq;
  testSeen = state.testSeq;
  if (audio && state.soundEnabled && (chime || test)) playBell(audio);
});
