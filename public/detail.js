import { fetchJson, showInstrumentStatus, todayInNewYork } from './api.js';

const instrumentId = new URLSearchParams(window.location.search).get('id');
const loading = document.querySelector('#loading');
const error = document.querySelector('#error');
const content = document.querySelector('#instrument');
const date = document.querySelector('#date');
const slots = document.querySelector('#slots');
const slotsStatus = document.querySelector('#slots-status');
const statusLabels = { available: 'Available', booked: 'Booked', past: 'Past', unavailable: 'Unavailable' };
let pendingSlots;

date.min = todayInNewYork();
date.value = date.min;

async function loadSlots() {
  pendingSlots?.abort();
  const controller = new AbortController();
  pendingSlots = controller;
  slots.replaceChildren();
  slots.setAttribute('aria-busy', 'true');
  slotsStatus.textContent = 'Loading available times…';

  try {
    if (!date.value || !date.validity.valid) throw new Error('Choose a valid date.');
    const result = await fetchJson(
      `/api/instruments/${encodeURIComponent(instrumentId)}/slots?date=${encodeURIComponent(date.value)}`,
      AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
    );
    if (controller.signal.aborted) return;
    document.querySelector('#unavailable').hidden = result.instrumentAvailable;
    for (const slot of result.slots) {
      const item = document.createElement('li');
      item.dataset.status = slot.status;
      const time = document.createElement('span');
      time.className = 'slot-time';
      time.textContent = `${slot.startTime}–${slot.endTime}`;
      const status = document.createElement('span');
      status.className = 'slot-status';
      status.textContent = statusLabels[slot.status];
      item.append(time, status);
      slots.append(item);
    }
    slotsStatus.textContent = '';
  } catch (failure) {
    if (!controller.signal.aborted) slotsStatus.textContent = failure.message;
  } finally {
    if (!controller.signal.aborted) slots.setAttribute('aria-busy', 'false');
  }
}

async function loadInstrument() {
  pendingSlots?.abort();
  loading.hidden = false;
  error.hidden = true;
  content.hidden = true;

  try {
    if (!instrumentId) throw new Error('Choose an instrument from the catalog.');
    const instrument = await fetchJson(`/api/instruments/${encodeURIComponent(instrumentId)}`);
    document.title = `${instrument.name} · LabReserve`;
    document.querySelector('#instrument-name').textContent = instrument.name;
    document.querySelector('#instrument-room').textContent = instrument.room;
    showInstrumentStatus(document.querySelector('#instrument-status'), instrument.status);
    content.hidden = false;
    await loadSlots();
  } catch (failure) {
    document.querySelector('#error-message').textContent = failure.message;
    error.hidden = false;
  } finally {
    loading.hidden = true;
  }
}

date.addEventListener('change', loadSlots);
document.querySelector('#retry').addEventListener('click', loadInstrument);
loadInstrument();
