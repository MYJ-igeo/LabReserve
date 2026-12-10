import { fetchJson, sendJson, showInstrumentStatus, todayInNewYork, localUsageTime, usageTimeISO } from './api.js';

const $ = selector => document.querySelector(selector);
const instrumentId = new URLSearchParams(window.location.search).get('id');
const endpoint = `/api/instruments/${encodeURIComponent(instrumentId)}`;
const date = $('#date');
const slots = $('#slots');
const bookingForm = $('#booking-form');
const usageForm = $('#usage-form');
const usageDate = $('#usage-date');
const pastBooking = $('#past-booking');
const labels = { available: 'Available', booked: 'Booked', past: 'Past', unavailable: 'Unavailable' };
let pendingSlots;
let pendingBookings;
let currentSlots = [];
let pastBookings = [];
let bookingBusy = false;
let usageBusy = false;

date.min = todayInNewYork();
date.value = date.min;
usageDate.max = date.min;
usageDate.value = date.min;

function feedback(id, message, error = false) {
  const element = $(id);
  element.textContent = message;
  element.hidden = !message;
  element.classList.toggle('error', error);
}

function errorMessage(error) {
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'The request timed out. Refresh to check the latest records before trying again.';
  return error instanceof TypeError ? 'Could not reach the server. Check your connection and try again.' : error.message;
}

function updateSelection() {
  const selected = bookingForm.elements.namedItem('hour')?.value;
  const slot = currentSlots.find(item => String(item.hour) === selected && item.bookable);
  $('#selected-slot').textContent = slot ? `${date.value} · ${slot.startTime}–${slot.endTime} New York time` : 'Choose an available time above.';
  $('#book').disabled = bookingBusy || !slot;
}

async function loadSlots() {
  pendingSlots?.abort();
  const controller = new AbortController();
  pendingSlots = controller;
  currentSlots = [];
  slots.replaceChildren();
  $('#reservations').replaceChildren();
  $('#reservations-status').textContent = 'Loading reservations…';
  bookingForm.hidden = true;
  slots.setAttribute('aria-busy', 'true');
  $('#slots-status').textContent = 'Loading available times…';
  updateSelection();
  try {
    if (!date.value || !date.validity.valid) throw new Error('Choose a valid date.');
    const selectedDate = encodeURIComponent(date.value);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    const [result, reservations] = await Promise.all([
      fetchJson(`${endpoint}/slots?date=${selectedDate}`, signal),
      fetchJson(`${endpoint}/reservations?date=${selectedDate}`, signal),
    ]);
    if (controller.signal.aborted) return;
    currentSlots = result.slots;
    $('#unavailable').hidden = result.instrumentAvailable;
    bookingForm.hidden = !result.instrumentAvailable;
    for (const slot of result.slots) {
      const item = document.createElement('li');
      item.dataset.status = slot.status;
      const label = document.createElement('label');
      label.className = 'slot-option';
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'hour';
      radio.value = slot.hour;
      radio.setAttribute('form', 'booking-form');
      radio.disabled = !slot.bookable || bookingBusy;
      radio.required = true;
      radio.addEventListener('change', updateSelection);
      const info = document.createElement('span');
      const time = document.createElement('span');
      time.className = 'slot-time';
      time.textContent = `${slot.startTime}–${slot.endTime}`;
      const status = document.createElement('span');
      status.className = 'slot-status';
      status.textContent = labels[slot.status];
      info.append(time, status);
      label.append(radio, info);
      item.append(label);
      slots.append(item);
    }
    $('#slots-status').textContent = result.instrumentAvailable && !result.slots.some(slot => slot.bookable)
      ? 'No available times on this date. Choose another date.' : '';
    renderReservations(reservations);
  } catch (error) {
    if (!controller.signal.aborted) {
      $('#slots-status').textContent = errorMessage(error);
      $('#reservations-status').textContent = 'Could not load reservations. Choose the date again to retry.';
    }
  } finally {
    if (!controller.signal.aborted) slots.setAttribute('aria-busy', 'false');
  }
}

function renderReservations(reservations) {
  const list = $('#reservations');
  $('#reservations-status').textContent = reservations.length ? '' : 'No reservations on this date.';
  for (const booking of reservations) {
    const item = document.createElement('li');
    item.className = 'history-record';
    const hour = Number(booking.slot.split('#')[1]);
    const time = `${String(hour).padStart(2, '0')}:00–${String(hour + 1).padStart(2, '0')}:00`;
    const heading = document.createElement('h3');
    heading.textContent = `${time} · ${booking.displayName}`;
    const purpose = document.createElement('p');
    purpose.textContent = booking.purpose;
    item.append(heading, purpose);
    if (booking.cancellable) {
      const actions = document.createElement('div');
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'secondary';
      cancel.textContent = 'Cancel reservation';
      cancel.setAttribute('aria-label', `Cancel ${time} reservation`);
      cancel.addEventListener('click', () => {
        if (bookingBusy) return;
        const prompt = document.createElement('p');
        prompt.textContent = `Cancel the ${time} reservation? The time will become available again.`;
        const confirm = document.createElement('button');
        confirm.type = 'button';
        confirm.textContent = 'Confirm cancellation';
        const keep = document.createElement('button');
        keep.type = 'button';
        keep.className = 'secondary';
        keep.textContent = 'Keep reservation';
        keep.addEventListener('click', () => actions.replaceChildren(cancel));
        confirm.addEventListener('click', async () => {
          if (bookingBusy) return;
          bookingBusy = true;
          confirm.disabled = true;
          keep.disabled = true;
          date.disabled = true;
          $('#booking-fields').disabled = true;
          for (const input of slots.querySelectorAll('input')) input.disabled = true;
          feedback('#cancellation-message', 'Cancelling reservation…');
          feedback('#booking-message', '');
          try {
            await sendJson(`/api/bookings/${encodeURIComponent(instrumentId)}/${encodeURIComponent(booking.slot)}`, 'DELETE', {
              cancellationToken: booking.cancellationToken,
            });
            feedback('#cancellation-message', 'Reservation cancelled. Availability has been refreshed.');
          } catch (error) {
            feedback('#cancellation-message', errorMessage(error), true);
          } finally {
            bookingBusy = false;
            date.disabled = false;
            $('#booking-fields').disabled = false;
            await loadSlots();
          }
        });
        actions.replaceChildren(prompt, confirm, keep);
      });
      actions.append(cancel);
      item.append(actions);
    } else {
      const ended = document.createElement('p');
      ended.className = 'form-help';
      ended.textContent = 'This reservation has already started and cannot be cancelled.';
      item.append(ended);
    }
    list.append(item);
  }
}

bookingForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (bookingBusy || !bookingForm.reportValidity()) return;
  const hour = Number(bookingForm.elements.namedItem('hour')?.value);
  if (!currentSlots.some(slot => slot.hour === hour && slot.bookable)) return;
  if (!$('#display-name').value.trim() || !$('#purpose').value.trim()) {
    feedback('#booking-message', 'Enter your name and the purpose of the booking.', true);
    return;
  }
  const requestedDate = date.value;
  bookingBusy = true;
  date.disabled = true;
  $('#booking-fields').disabled = true;
  for (const input of slots.querySelectorAll('input')) input.disabled = true;
  feedback('#booking-message', 'Saving your reservation…');
  try {
    await sendJson('/api/bookings', 'POST', {
      instrumentId, date: requestedDate, hour,
      displayName: $('#display-name').value, purpose: $('#purpose').value,
    });
    feedback('#booking-message', `Booking confirmed for ${requestedDate}, ${String(hour).padStart(2, '0')}:00–${String(hour + 1).padStart(2, '0')}:00 New York time.`);
  } catch (error) {
    feedback('#booking-message', error.code === 'SLOT_TAKEN' ? 'Slot taken — pick another. The available times have been refreshed.' : errorMessage(error), true);
  } finally {
    bookingBusy = false;
    date.disabled = false;
    $('#booking-fields').disabled = false;
    await loadSlots();
  }
});

function fillUsage() {
  const booking = pastBookings.find(item => item.slot === pastBooking.value);
  if (!booking) return;
  const [day, hour] = booking.slot.split('#');
  $('#actual-start').value = booking.usage ? localUsageTime(booking.usage.actualStart) : `${day}T${hour}:00`;
  $('#actual-end').value = booking.usage ? localUsageTime(booking.usage.actualEnd) : `${day}T${String(Number(hour) + 1).padStart(2, '0')}:00`;
  $('#completed').checked = booking.usage ? booking.usage.completed : true;
  $('#issue-notes').value = booking.usage?.issueNotes || '';
}

async function loadPastBookings(keepSelection = false) {
  pendingBookings?.abort();
  const controller = new AbortController();
  pendingBookings = controller;
  const previous = keepSelection ? pastBooking.value : '';
  pastBookings = [];
  pastBooking.replaceChildren();
  usageForm.hidden = true;
  $('#retry-bookings').hidden = true;
  $('#bookings-status').textContent = 'Loading past reservations…';
  try {
    if (!usageDate.value || !usageDate.validity.valid) throw new Error('Choose today or an earlier reservation date.');
    const bookings = await fetchJson(`${endpoint}/bookings?date=${encodeURIComponent(usageDate.value)}`,
      AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]));
    if (controller.signal.aborted) return;
    pastBookings = bookings;
    for (const booking of bookings) {
      const option = document.createElement('option');
      option.value = booking.slot;
      const hour = Number(booking.slot.split('#')[1]);
      option.textContent = `${String(hour).padStart(2, '0')}:00–${String(hour + 1).padStart(2, '0')}:00 · ${booking.displayName} · ${booking.purpose}${booking.usage ? ' (recorded)' : ''}`;
      pastBooking.append(option);
    }
    if (bookings.some(booking => booking.slot === previous)) pastBooking.value = previous;
    usageForm.hidden = !bookings.length;
    $('#bookings-status').textContent = bookings.length ? '' : 'No ended reservations on this date. Choose the date of a past booking.';
    fillUsage();
  } catch (error) {
    if (!controller.signal.aborted) {
      $('#bookings-status').textContent = errorMessage(error);
      $('#retry-bookings').hidden = false;
    }
  }
}

async function loadHistory() {
  const history = $('#history');
  $('#refresh-history').disabled = true;
  $('#history-status').textContent = 'Loading usage history…';
  history.replaceChildren();
  try {
    const records = await fetchJson(`${endpoint}/history`);
    $('#history-status').textContent = records.length ? '' : 'No usage records yet.';
    for (const record of records) {
      const item = document.createElement('li');
      item.className = 'history-record';
      const heading = document.createElement('h3');
      heading.textContent = `${record.slot.replace('#', ' · ')}:00 · ${record.displayName}`;
      const purpose = document.createElement('p');
      purpose.textContent = record.purpose;
      const times = document.createElement('p');
      times.className = 'history-time';
      times.textContent = `Actual use: ${localUsageTime(record.usage.actualStart).replace('T', ' ')} to ${localUsageTime(record.usage.actualEnd).replace('T', ' ')} (New York)`;
      const completion = document.createElement('p');
      completion.className = 'completion';
      completion.textContent = record.usage.completed ? 'Experiment completed' : 'Experiment not completed';
      const notes = document.createElement('p');
      notes.className = 'issue-notes';
      notes.textContent = record.usage.issueNotes ? `Issues / notes: ${record.usage.issueNotes}` : 'No issues reported.';
      item.append(heading, purpose, times, completion, notes);
      history.append(item);
    }
  } catch (error) {
    $('#history-status').textContent = errorMessage(error) + ' Use Refresh history to try again.';
  } finally {
    $('#refresh-history').disabled = false;
  }
}

usageForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (usageBusy || !usageForm.reportValidity()) return;
  const slot = pastBooking.value;
  let payload;
  try {
    payload = {
      actualStart: usageTimeISO($('#actual-start').value), actualEnd: usageTimeISO($('#actual-end').value),
      completed: $('#completed').checked, issueNotes: $('#issue-notes').value,
    };
    if (payload.actualEnd < payload.actualStart) throw new Error('Actual end must be at or after actual start.');
  } catch (error) {
    feedback('#usage-message', errorMessage(error), true);
    return;
  }
  usageBusy = true;
  usageDate.disabled = true;
  $('#usage-fields').disabled = true;
  feedback('#usage-message', 'Saving usage record…');
  try {
    await sendJson(`/api/bookings/${encodeURIComponent(instrumentId)}/${encodeURIComponent(slot)}/usage`, 'PUT', payload);
    feedback('#usage-message', 'Usage record saved. The history below has been updated.');
    await Promise.all([loadHistory(), loadPastBookings(true)]);
  } catch (error) {
    feedback('#usage-message', errorMessage(error), true);
  } finally {
    usageBusy = false;
    usageDate.disabled = false;
    $('#usage-fields').disabled = false;
  }
});

async function loadInstrument() {
  $('#loading').hidden = false;
  $('#error').hidden = true;
  $('#instrument').hidden = true;
  try {
    if (!instrumentId) throw new Error('Choose an instrument from the catalog.');
    const instrument = await fetchJson(endpoint);
    document.title = `${instrument.name} · LabReserve`;
    $('#instrument-name').textContent = instrument.name;
    $('#instrument-room').textContent = instrument.room;
    showInstrumentStatus($('#instrument-status'), instrument.status);
    $('#instrument').hidden = false;
    await Promise.all([loadSlots(), loadPastBookings(), loadHistory()]);
  } catch (error) {
    $('#error-message').textContent = errorMessage(error);
    $('#error').hidden = false;
  } finally {
    $('#loading').hidden = true;
  }
}

date.addEventListener('change', () => { feedback('#booking-message', ''); feedback('#cancellation-message', ''); loadSlots(); });
usageDate.addEventListener('change', () => { feedback('#usage-message', ''); loadPastBookings(); });
pastBooking.addEventListener('change', () => { feedback('#usage-message', ''); fillUsage(); });
$('#retry-bookings').addEventListener('click', () => loadPastBookings());
$('#refresh-history').addEventListener('click', loadHistory);
$('#retry').addEventListener('click', loadInstrument);
loadInstrument();
