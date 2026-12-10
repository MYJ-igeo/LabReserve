import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { DeleteCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { bookingsTable, client } from '../db/client.js';
import { getBooking, getBookingsForDate, getInstrument, listInstruments } from '../db/instruments.js';
import { bookingHours, isValidDate, parseSlot, slotHasStarted, slotKey, timeZone } from '../db/booking-time.js';
import usage from './usage.js';

const router = Router();
router.use(usage);

router.get('/', (req, res) => {
  res.json({ service: 'LabReserve', version: '0.1.0', status: 'Instrument and booking API ready' });
});

function requestError(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

function requireInstrumentId(value) {
  if (typeof value !== 'string' || !value.trim() || Buffer.byteLength(value) > 2048) {
    throw requestError(400, 'INVALID_INSTRUMENT_ID', 'Provide a valid instrument ID.');
  }
  return value.trim();
}

async function findInstrument(value) {
  const instrument = await getInstrument(requireInstrumentId(value));
  if (!instrument) throw requestError(404, 'INSTRUMENT_NOT_FOUND', 'Instrument not found.');
  return instrument;
}

router.get('/instruments', async (req, res) => {
  res.set('Cache-Control', 'no-store').json(await listInstruments());
});

router.get('/instruments/:id', async (req, res) => {
  res.set('Cache-Control', 'no-store').json(await findInstrument(req.params.id));
});

router.get('/instruments/:id/slots', async (req, res) => {
  const { date } = req.query;
  if (!isValidDate(date)) {
    throw requestError(400, 'INVALID_DATE', 'Choose a valid date in YYYY-MM-DD format.');
  }

  const instrument = await findInstrument(req.params.id);
  const bookings = await getBookingsForDate(instrument.instrumentId, date);
  const reserved = new Set(bookings.map(booking => booking.slot));
  const instrumentAvailable = instrument.status === 'available';
  const now = new Date();

  const slots = bookingHours.map(hour => {
    const booked = reserved.has(slotKey(date, hour));
    const past = slotHasStarted(date, hour, now);
    let status = 'available';
    if (past) status = 'past';
    if (booked) status = 'booked';
    if (!instrumentAvailable) status = 'unavailable';

    return {
      hour,
      slot: slotKey(date, hour),
      startTime: `${String(hour).padStart(2, '0')}:00`,
      endTime: `${String(hour + 1).padStart(2, '0')}:00`,
      status,
      booked,
      past,
      bookable: instrumentAvailable && !booked && !past,
    };
  });

  res.set('Cache-Control', 'no-store').json({
    instrumentId: instrument.instrumentId,
    date,
    timeZone,
    instrumentAvailable,
    slots,
  });
});

router.get('/instruments/:id/reservations', async (req, res) => {
  if (!isValidDate(req.query.date)) {
    throw requestError(400, 'INVALID_DATE', 'Choose a valid date in YYYY-MM-DD format.');
  }
  const instrument = await findInstrument(req.params.id);
  const bookings = await getBookingsForDate(instrument.instrumentId, req.query.date);
  const now = new Date();
  res.set('Cache-Control', 'no-store').json(bookings.map(booking => {
    const slot = parseSlot(booking.slot);
    return {
      instrumentId: booking.instrumentId, slot: booking.slot,
      displayName: booking.displayName, purpose: booking.purpose,
      // A revision prevents a stale page from cancelling a replacement booking.
      // It is not authentication or proof of ownership in this course prototype.
      cancellationToken: booking.bookingId || booking.createdAt,
      cancellable: Boolean(slot && !slotHasStarted(slot.date, slot.hour, now)),
    };
  }));
});

router.delete('/bookings/:instrumentId/:slot', async (req, res) => {
  const instrumentId = requireInstrumentId(req.params.instrumentId);
  const slot = parseSlot(req.params.slot);
  if (!slot) throw requestError(400, 'INVALID_SLOT', 'Provide a valid booking slot.');
  if (slotHasStarted(slot.date, slot.hour)) {
    throw requestError(400, 'BOOKING_ALREADY_STARTED', 'Only future reservations can be cancelled.');
  }
  const token = req.body?.cancellationToken;
  if (typeof token !== 'string' || !token || token.length > 100) {
    throw requestError(400, 'MISSING_CANCELLATION_TOKEN', 'Refresh the reservations before cancelling.');
  }
  const booking = await getBooking(instrumentId, req.params.slot);
  if (!booking) throw requestError(404, 'BOOKING_NOT_FOUND', 'Booking not found.');
  if (token !== (booking.bookingId || booking.createdAt)) {
    throw requestError(409, 'BOOKING_CHANGED', 'This reservation has changed. Refresh before cancelling.');
  }
  // Recheck after the database read in case it crossed the start of the hour.
  if (slotHasStarted(slot.date, slot.hour)) {
    throw requestError(400, 'BOOKING_ALREADY_STARTED', 'Only future reservations can be cancelled.');
  }
  try {
    await client.send(new DeleteCommand({
      TableName: bookingsTable, Key: { instrumentId, slot: req.params.slot },
      ConditionExpression: booking.bookingId
        ? 'attribute_exists(instrumentId) AND #revision = :revision'
        : 'attribute_exists(instrumentId) AND #revision = :revision AND attribute_not_exists(bookingId)',
      ExpressionAttributeNames: { '#revision': booking.bookingId ? 'bookingId' : 'createdAt' },
      ExpressionAttributeValues: { ':revision': token },
    }));
  } catch (error) {
    if (error.name === 'ConditionalCheckFailedException') {
      throw requestError(409, 'BOOKING_CHANGED', 'This reservation changed or was already cancelled. Refresh the list.');
    }
    throw error;
  }
  res.set('Cache-Control', 'no-store').json({ cancelled: true, instrumentId, slot: req.params.slot });
});

router.post('/bookings', async (req, res) => {
  const { instrumentId, date, hour: inputHour, displayName, purpose } = req.body || {};
  requireInstrumentId(instrumentId);

  if (!isValidDate(date)) {
    throw requestError(400, 'INVALID_DATE', 'Choose a valid date in YYYY-MM-DD format.');
  }

  const hour = typeof inputHour === 'string' && /^\d{1,2}$/.test(inputHour)
    ? Number(inputHour)
    : inputHour;
  if (!Number.isInteger(hour) || !bookingHours.includes(hour)) {
    throw requestError(400, 'INVALID_HOUR', 'Choose a one-hour slot starting from 09:00 to 16:00.');
  }
  if (typeof displayName !== 'string' || !displayName.trim()
      || typeof purpose !== 'string' || !purpose.trim()) {
    throw requestError(400, 'MISSING_FIELDS', 'Enter your name and the purpose of the booking.');
  }

  const instrument = await findInstrument(instrumentId);
  if (instrument.status !== 'available') {
    throw requestError(409, 'INSTRUMENT_UNAVAILABLE', 'This instrument is currently unavailable for booking.');
  }
  if (slotHasStarted(date, hour)) {
    throw requestError(400, 'SLOT_IN_PAST', 'This slot has already started. Choose a later slot.');
  }

  const booking = {
    instrumentId: instrument.instrumentId,
    bookingId: randomUUID(),
    slot: slotKey(date, hour),
    displayName: displayName.trim(),
    purpose: purpose.trim(),
    createdAt: new Date().toISOString(),
  };

  try {
    await client.send(new PutCommand({
      TableName: bookingsTable,
      Item: booking,
      ConditionExpression: 'attribute_not_exists(instrumentId)',
    }));
  } catch (error) {
    if (error.name === 'ConditionalCheckFailedException') {
      throw requestError(409, 'SLOT_TAKEN', 'Slot taken. Choose another time.');
    }
    throw error;
  }

  res.status(201).json(booking);
});

export default router;
