'use strict';

const form = document.querySelector('#pin-form');
const entry = document.querySelector('#entry');
const confirmPin = document.querySelector('#confirm');
const note = document.querySelector('#note');
const closeButton = document.querySelector('#close');

const messages = {
  invalid_pin: 'Use 4 to 12 digits that are not all the same or a straight run.',
  mismatch: 'Those entries do not match.',
  io: 'Could not save the PIN.',
  forbidden: 'This window cannot change the PIN.',
};

function dismiss() {
  window.close();
}

document.querySelector('#cancel').addEventListener('click', dismiss);
closeButton.addEventListener('click', dismiss);
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  event.preventDefault();
  dismiss();
});

function showClose(text) {
  note.textContent = text;
  closeButton.hidden = false;
  closeButton.focus();
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const first = entry.value;
  const second = confirmPin.value;
  entry.value = '';
  confirmPin.value = '';
  note.textContent = '';
  try {
    const result = await window.theclockpoker['pin:set'](first, second);
    if (result && result.ok) {
      showClose('PIN saved. Sign in again on the Controller.');
      return;
    }
    note.textContent = messages[result && result.error] || 'Could not save the PIN.';
  } catch {
    note.textContent = 'Could not save the PIN.';
  }
});
