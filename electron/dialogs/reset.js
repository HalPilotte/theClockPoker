'use strict';

const button = document.querySelector('#reset');
const note = document.querySelector('#note');
const closeButton = document.querySelector('#close');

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

button.addEventListener('click', async () => {
  note.textContent = '';
  try {
    const result = await window.theclockpoker['pin:reset']();
    if (result && result.ok) {
      note.textContent = 'Write lock cleared.';
      closeButton.hidden = false;
      closeButton.focus();
      return;
    }
    note.textContent = 'This window cannot clear the write lock.';
  } catch {
    note.textContent = 'Could not clear the write lock.';
  }
});
