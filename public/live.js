export function connectState(onState) {
  let poll = null;
  let source = null;
  let retry = null;
  let stopped = false;

  const pull = async () => {
    try {
      const res = await fetch('/api/state', { cache: 'no-store' });
      if (!res.ok) return;
      onState(await res.json());
    } catch {
      /* keep the last frame */
    }
  };

  const startPoll = () => {
    if (poll || stopped) return;
    void pull();
    poll = setInterval(() => void pull(), 2000);
  };

  const startSse = () => {
    if (stopped) return;
    source = new EventSource('/events');
    source.onmessage = (event) => {
      if (poll) {
        clearInterval(poll);
        poll = null;
      }
      onState(JSON.parse(event.data));
    };
    source.onerror = () => {
      source.close();
      startPoll();
      if (!retry) {
        retry = setTimeout(() => {
          retry = null;
          startSse();
        }, 8000);
      }
    };
  };

  startSse();
}

export async function postJson(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  const data = await res.json().catch(() => ({}));
  return { res, data };
}

export function gate(pinPanel, app, pinForm, pinInput, pinError, onReady) {
  const showError = (message) => {
    pinError.textContent = message;
  };

  const open = async () => {
    const res = await fetch('/api/auth/status', { cache: 'no-store' });
    const auth = await res.json().catch(() => ({}));
    const needsSession = auth.sessionRequired === true || (auth.sessionRequired == null && auth.lan === true);
    if (!res.ok || (needsSession && !auth.authed)) {
      pinPanel.hidden = false;
      app.hidden = true;
      return;
    }
    pinPanel.hidden = true;
    app.hidden = false;
    onReady(auth);
  };

  pinForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    showError('');
    const { res, data } = await postJson('/api/login', { pin: pinInput.value });
    pinInput.value = '';
    if (res.ok) {
      await open();
      return;
    }
    if (res.status === 429) showError('Too many tries. Wait five minutes.');
    else if (res.status === 423 && data.error === 'locked') showError('Too many tries. Wait five minutes.');
    else if (res.status === 423) showError('Locked. On the Mac, type reset in the Terminal and press return.');
    else if (res.status === 503 && data.error === 'writes_locked') showError('Writes are locked. Reset from this console.');
    else if (res.status === 503) showError('PIN is not set yet. Answer the prompt in the Terminal on the Mac.');
    else showError(data.error || 'Wrong PIN.');
  });

  void open();
}

const BELL_FUNDAMENTAL = 1661.2;
const BELL_PARTIALS = [
  { ratio: 1, amp: 0.72, decay: 0.64 },
  { ratio: 2, amp: 0.46, decay: 0.46 },
  { ratio: 2.76, amp: 0.3, decay: 0.32 },
  { ratio: 5.4, amp: 0.18, decay: 0.2 },
];
const BELL_RINGS = 3;
const BELL_GAP = 0.9;
const BELL_ATTACK = 0.005;
const BELL_FLOOR = 0.0001;
// Set from an OfflineAudioContext render so the 48 kHz peak sits near -1 dBFS.
const BELL_MAKEUP = 0.6022;

export function playBell(ctx) {
  const bus = ctx.createGain();
  bus.gain.value = 1;
  const makeup = ctx.createGain();
  makeup.gain.value = BELL_MAKEUP;
  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -0.5;
  compressor.knee.value = 0;
  compressor.ratio.value = 20;
  compressor.attack.value = 0.001;
  compressor.release.value = 0.05;
  bus.connect(makeup);
  makeup.connect(compressor);
  compressor.connect(ctx.destination);

  const start = ctx.currentTime;
  for (let ring = 0; ring < BELL_RINGS; ring += 1) {
    const at = start + ring * BELL_GAP;
    for (const partial of BELL_PARTIALS) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = BELL_FUNDAMENTAL * partial.ratio;
      osc.connect(gain);
      gain.connect(bus);
      gain.gain.setValueAtTime(BELL_FLOOR, at);
      gain.gain.exponentialRampToValueAtTime(partial.amp, at + BELL_ATTACK);
      gain.gain.exponentialRampToValueAtTime(BELL_FLOOR, at + partial.decay);
      osc.start(at);
      osc.stop(at + partial.decay);
    }
  }
}
