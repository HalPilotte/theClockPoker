'use strict';

const form = document.querySelector('#tunnel-form');
const token = document.querySelector('#token');
const team = document.querySelector('#team');
const audience = document.querySelector('#audience');
const pub = document.querySelector('#public');
const clearButton = document.querySelector('#clear');
const status = document.querySelector('#status');
const warn = document.querySelector('#warn');

const errors = {
  invalid_domain: 'Team domain must be one DNS label, like the name in your Access URL.',
  invalid_audience: 'Audience tag must be 1 to 128 characters with no spaces.',
  invalid_flag: 'Public TV page must be on or off.',
  invalid_token: 'That token cannot be stored.',
  io: 'Could not save tunnel settings.',
  forbidden: 'This window cannot change tunnel settings.',
};

function paint(settings) {
  if (!settings || !settings.ok) return;
  team.value = settings.teamDomain || '';
  audience.value = settings.audienceTag || '';
  pub.checked = settings.displayPublic === true;
  status.textContent = settings.tokenConfigured ? 'Token is set.' : 'Token is not set.';
  warn.textContent = settings.warning || '';
}

async function load() {
  try {
    paint(await window.theclockpoker.getSettings());
  } catch {
    status.textContent = 'Could not read tunnel settings.';
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const pasted = token.value;
  token.value = '';
  status.textContent = '';
  const payload = {
    teamDomain: team.value.trim(),
    audience: audience.value.trim(),
    displayPublic: pub.checked,
  };
  if (pasted.length > 0) payload.token = pasted;
  try {
    const result = await window.theclockpoker['tunnel:set'](payload);
    if (!result || !result.ok) {
      status.textContent = errors[result && result.error] || 'Could not save tunnel settings.';
      return;
    }
    await load();
    if (!status.textContent) status.textContent = 'Saved.';
  } catch {
    status.textContent = 'Could not save tunnel settings.';
  }
});

pub.addEventListener('change', async () => {
  const next = pub.checked;
  try {
    const result = await window.theclockpoker['display:setPublicBypass'](next);
    if (!result || !result.ok) {
      pub.checked = !next;
      status.textContent = errors[result && result.error] || 'Could not update the public TV page.';
    }
  } catch {
    pub.checked = !next;
    status.textContent = 'Could not update the public TV page.';
  }
});

clearButton.addEventListener('click', async () => {
  token.value = '';
  try {
    const result = await window.theclockpoker['tunnel:clear']();
    if (!result || !result.ok) {
      status.textContent = 'This window cannot clear the token.';
      return;
    }
    await load();
    status.textContent = 'Token cleared.';
  } catch {
    status.textContent = 'Could not clear the token.';
  }
});

void load();
