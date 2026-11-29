import { gate } from '/live.js';

const panel = document.querySelector('#pin-panel');
const app = document.querySelector('#app');
gate(panel, app, document.querySelector('#pin-form'), document.querySelector('#pin'), document.querySelector('#pin-error'), () => {
  location.reload();
});
