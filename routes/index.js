import { Router } from 'express';
import { PutCommand } from '@aws-sdk/lib-dynamodb';
import { bookingsTable, client } from '../db/client.js';
import { getBookingsForDate, getInstrument, listInstruments } from '../db/instruments.js';
import { bookingHours, isValidDate, slotHasStarted, slotKey, timeZone } from '../db/booking-time.js';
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
