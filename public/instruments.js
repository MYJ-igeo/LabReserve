import { fetchJson, showInstrumentStatus } from './api.js';

const catalog = document.querySelector('#catalog');
const loading = document.querySelector('#loading');
const error = document.querySelector('#error');
const table = document.querySelector('#catalog-table');
const rows = document.querySelector('#instruments');
const empty = document.querySelector('#empty');
const count = document.querySelector('#catalog-count');
const template = document.querySelector('#instrument-row');

async function loadInstruments() {
  catalog.setAttribute('aria-busy', 'true');
  loading.hidden = false;
  error.hidden = true;
  table.hidden = true;
  empty.hidden = true;
  count.textContent = '';
  rows.replaceChildren();

  try {
    const instruments = await fetchJson('/api/instruments');
    for (const instrument of instruments) {
      const row = template.content.cloneNode(true);
      const name = row.querySelector('.instrument-name');
      const link = row.querySelector('.detail-link');
      const href = `/detail.html?id=${encodeURIComponent(instrument.instrumentId)}`;
      name.textContent = instrument.name;
      name.href = href;
      link.href = href;
      link.setAttribute('aria-label', `View availability for ${instrument.name}`);
      row.querySelector('.instrument-room').textContent = instrument.room;
      showInstrumentStatus(row.querySelector('.instrument-status'), instrument.status);
      rows.append(row);
    }
    count.textContent = `${instruments.length} ${instruments.length === 1 ? 'instrument' : 'instruments'}`;
    table.hidden = instruments.length === 0;
    empty.hidden = instruments.length !== 0;
  } catch {
    error.hidden = false;
  } finally {
    loading.hidden = true;
    catalog.setAttribute('aria-busy', 'false');
  }
}

document.querySelector('#retry').addEventListener('click', loadInstruments);
loadInstruments();
