import { gate } from '/live.js';

function renderHistory(data) {
  const head = document.querySelector('#history-head');
  const body = document.querySelector('#history-body');
  const empty = document.querySelector('#history-empty');
  head.replaceChildren();
  for (const column of data.columns) {
    const th = document.createElement('th');
    th.textContent = column;
    head.append(th);
  }
  body.replaceChildren();
  empty.hidden = data.rows.length > 0;
  for (const row of data.rows) {
    const tr = document.createElement('tr');
    const values = {
      Time: row.time,
      Hand: row.hand,
      Table: row.table,
      Session: row.session,
      Payout: row.payout,
    };
    for (const column of data.columns) {
      const td = document.createElement('td');
      td.dataset.label = column;
      if (column === 'Hand') {
        td.append(document.createTextNode(row.hand));
        if (row.flushTag) {
          td.append(document.createTextNode(' '));
          const tag = document.createElement('span');
          tag.className = 'flush-tag';
          tag.textContent = row.flushTag;
          td.append(tag);
        }
      } else {
        td.textContent = values[column] || '';
      }
      tr.append(td);
    }
    body.append(tr);
  }
}

async function loadHistory() {
  const res = await fetch('/api/history', { cache: 'no-store', credentials: 'same-origin' });
  if (!res.ok) return;
  renderHistory(await res.json());
}

gate(
  document.querySelector('#pin-panel'),
  document.querySelector('#app'),
  document.querySelector('#pin-form'),
  document.querySelector('#pin'),
  document.querySelector('#pin-error'),
  () => {
    void loadHistory();
    setInterval(() => loadHistory(), 2000);
  },
);
