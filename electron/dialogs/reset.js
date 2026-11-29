'use strict';

const button = document.querySelector('#reset');
const note = document.querySelector('#note');

button.addEventListener('click', async () => {
  note.textContent = '';
  try {
    const result = await window.theclockpoker['pin:reset']();
    if (result && result.ok) {
      note.textContent = 'Write lock cleared.';
      return;
    }
    note.textContent = 'This window cannot clear the write lock.';
  } catch {
    note.textContent = 'Could not clear the write lock.';
  }
});
