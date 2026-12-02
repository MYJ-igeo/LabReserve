import { Router } from 'express';
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { bookingsTable, client } from '../db/client.js';
import { getBooking, getBookingsForDate, getInstrument, getInstrumentBookings } from '../db/instruments.js';
import { isValidDate, parseSlot, slotHasEnded } from '../db/booking-time.js';

const router = Router();
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

function ended(booking, now) {
  const slot = parseSlot(booking.slot);
  return slot && slotHasEnded(slot.date, slot.hour, now);
}

function timestamp(value) {
  if (typeof value !== 'string') return null;
  const match = value.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|[+-](\d{2}):(\d{2}))$/);
  if (!match || !isValidDate(match[1]) || Number(match[2]) > 23
      || Number(match[3]) > 59 || Number(match[4]) > 59
      || Number(match[6] || 0) > 23 || Number(match[7] || 0) > 59) return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

router.get('/instruments/:id/bookings', async (req, res) => {
  if (!isValidDate(req.query.date)) throw fail(400, 'INVALID_DATE', 'Choose a valid date in YYYY-MM-DD format.');
  if (!await getInstrument(req.params.id)) throw fail(404, 'INSTRUMENT_NOT_FOUND', 'Instrument not found.');
  const bookings = await getBookingsForDate(req.params.id, req.query.date);
  const now = new Date();
  res.set('Cache-Control', 'no-store').json(bookings.filter(booking => ended(booking, now)));
});

router.get('/instruments/:id/history', async (req, res) => {
  if (!await getInstrument(req.params.id)) throw fail(404, 'INSTRUMENT_NOT_FOUND', 'Instrument not found.');
  const now = new Date();
  const bookings = await getInstrumentBookings(req.params.id);
  res.set('Cache-Control', 'no-store').json(bookings
    .filter(booking => booking.usage && ended(booking, now))
    .sort((a, b) => b.slot.localeCompare(a.slot)));
});

router.put('/bookings/:instrumentId/:slot/usage', async (req, res) => {
  const { instrumentId, slot } = req.params;
  const parsedSlot = parseSlot(slot);
  if (!parsedSlot) throw fail(400, 'INVALID_SLOT', 'Provide a valid booking slot, such as 2026-12-01#10.');
  const { actualStart, actualEnd, completed, issueNotes = '' } = req.body || {};
  const start = timestamp(actualStart);
  const end = timestamp(actualEnd);
  if (!start || !end) throw fail(400, 'INVALID_USAGE_TIME', 'Enter valid start and end timestamps with a time zone.');
  if (end < start) throw fail(400, 'INVALID_TIME_ORDER', 'Actual end must be at or after actual start.');
  if (typeof completed !== 'boolean') throw fail(400, 'INVALID_COMPLETED', 'Completed must be true or false.');
  if (typeof issueNotes !== 'string' || issueNotes.length > 2000) {
    throw fail(400, 'INVALID_ISSUE_NOTES', 'Issue notes must be text of at most 2,000 characters.');
  }

  if (!await getBooking(instrumentId, slot)) throw fail(404, 'BOOKING_NOT_FOUND', 'Booking not found.');
  const now = new Date();
  if (!slotHasEnded(parsedSlot.date, parsedSlot.hour, now)) {
    throw fail(400, 'BOOKING_NOT_ENDED', 'Record usage after the reserved time slot has ended.');
  }
  if (end > now || start > now) throw fail(400, 'USAGE_IN_FUTURE', 'Actual usage times cannot be in the future.');

  try {
    const result = await client.send(new UpdateCommand({
      TableName: bookingsTable,
      Key: { instrumentId, slot },
      UpdateExpression: 'SET #usage = :usage',
      ConditionExpression: 'attribute_exists(instrumentId) AND attribute_exists(#slot)',
      ExpressionAttributeNames: { '#usage': 'usage', '#slot': 'slot' },
      ExpressionAttributeValues: {
        ':usage': { actualStart: start.toISOString(), actualEnd: end.toISOString(), completed, issueNotes: issueNotes.trim() },
      },
      ReturnValues: 'ALL_NEW',
    }));
    res.set('Cache-Control', 'no-store').json(result.Attributes);
  } catch (error) {
    if (error.name === 'ConditionalCheckFailedException') throw fail(404, 'BOOKING_NOT_FOUND', 'Booking not found.');
    throw error;
  }
});

export default router;
