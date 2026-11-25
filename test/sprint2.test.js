import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { once } from 'node:events';
import app from '../app.js';
import { client } from '../db/client.js';
import { isValidDate, slotHasStarted } from '../db/booking-time.js';

const originalSend = client.send;
let server;
let base;
let instruments;
let bookings;

before(async () => {
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(() => {
  instruments = new Map([
    ['scope', { instrumentId: 'scope', name: 'Microscope', room: 'Lab 1', status: 'available' }],
    ['balance', { instrumentId: 'balance', name: 'Balance', room: 'Lab 2', status: 'unavailable' }],
  ]);
  bookings = new Map();

  client.send = async command => {
    const input = command.input;
    switch (command.constructor.name) {
      case 'ScanCommand': {
        const items = [...instruments.values()];
        const start = input.ExclusiveStartKey
          ? items.findIndex(item => item.instrumentId === input.ExclusiveStartKey.instrumentId) + 1
          : 0;
        const item = items[start];
        return {
          Items: item ? [item] : [],
          LastEvaluatedKey: start + 1 < items.length ? { instrumentId: item.instrumentId } : undefined,
        };
      }
      case 'GetCommand':
        return { Item: instruments.get(input.Key.instrumentId) };
      case 'QueryCommand': {
        const values = input.ExpressionAttributeValues;
        const items = [...bookings.values()].filter(item =>
          item.instrumentId === values[':instrumentId'] && item.slot.startsWith(values[':date']));
        const start = input.ExclusiveStartKey
          ? items.findIndex(item => item.slot === input.ExclusiveStartKey.slot) + 1
          : 0;
        const item = items[start];
        return {
          Items: item ? [item] : [],
          LastEvaluatedKey: start + 1 < items.length ? { instrumentId: item.instrumentId, slot: item.slot } : undefined,
        };
      }
      case 'PutCommand': {
        assert.equal(input.ConditionExpression, 'attribute_not_exists(instrumentId)');
        const key = `${input.Item.instrumentId}/${input.Item.slot}`;
        if (bookings.has(key)) {
          throw Object.assign(new Error('Taken'), { name: 'ConditionalCheckFailedException' });
        }
        bookings.set(key, input.Item);
        return {};
      }
      default:
        throw new Error(`Unexpected command ${command.constructor.name}`);
    }
  };
});

after(async () => {
  client.send = originalSend;
  client.destroy();
  await new Promise(resolve => server.close(resolve));
});

async function get(path) {
  const response = await fetch(base + path);
  return { status: response.status, body: await response.json() };
}

async function book(patch = {}) {
  const response = await fetch(base + '/api/bookings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      instrumentId: 'scope', date: '2099-01-15', hour: 10,
      displayName: 'Student', purpose: 'Sample observation', ...patch,
    }),
  });
  return { status: response.status, body: await response.json() };
}

test('calendar validation rejects invalid dates and accepts leap days', () => {
  for (const value of [undefined, null, [], {}, '2026-02-29', '2026-04-31', '2026-13-01', '2026-1-01', 'garbage']) {
    assert.equal(isValidDate(value), false);
  }
  assert.equal(isValidDate('2024-02-29'), true);
  assert.equal(isValidDate('2026-11-24'), true);
});

test('past slots use New York time across midnight and DST seasons', () => {
  assert.equal(slotHasStarted('2026-01-15', 9, new Date('2026-01-15T13:59:59Z')), false);
  assert.equal(slotHasStarted('2026-01-15', 9, new Date('2026-01-15T14:00:00Z')), true);
  assert.equal(slotHasStarted('2026-07-15', 9, new Date('2026-07-15T12:59:59Z')), false);
  assert.equal(slotHasStarted('2026-07-15', 9, new Date('2026-07-15T13:00:00Z')), true);
  assert.equal(slotHasStarted('2026-07-15', 16, new Date('2026-07-16T03:30:00Z')), true);
  assert.equal(slotHasStarted('2026-07-16', 9, new Date('2026-07-16T03:30:00Z')), false);
  assert.equal(slotHasStarted('2026-03-08', 9, new Date('2026-03-08T13:00:00Z')), true);
  assert.equal(slotHasStarted('2026-11-01', 9, new Date('2026-11-01T14:00:00Z')), true);
});

test('instrument list reads every page, sorts names and returns full details', async () => {
  const result = await get('/api/instruments');
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.map(item => item.name), ['Balance', 'Microscope']);
  assert.equal((await get('/api/instruments/scope')).body.room, 'Lab 1');
  assert.equal((await get('/api/instruments/missing')).status, 404);
});

test('availability reads all booking pages and returns eight fixed slots', async () => {
  for (const hour of [9, 10]) {
    const slot = `2099-01-15#${String(hour).padStart(2, '0')}`;
    bookings.set(`scope/${slot}`, { instrumentId: 'scope', slot });
  }
  const result = await get('/api/instruments/scope/slots?date=2099-01-15');
  assert.equal(result.status, 200);
  assert.equal(result.body.timeZone, 'America/New_York');
  assert.equal(result.body.slots.length, 8);
  assert.equal(result.body.slots[0].status, 'booked');
  assert.equal(result.body.slots[1].status, 'booked');
  assert.equal(result.body.slots[2].bookable, true);
  assert.equal(result.body.slots.at(-1).endTime, '17:00');
});

test('availability handles unavailable instruments, past times and invalid queries', async () => {
  const unavailable = await get('/api/instruments/balance/slots?date=2099-01-15');
  assert.equal(unavailable.body.instrumentAvailable, false);
  assert.ok(unavailable.body.slots.every(slot => !slot.bookable && slot.status === 'unavailable'));
  const past = await get('/api/instruments/scope/slots?date=2020-01-15');
  assert.ok(past.body.slots.every(slot => !slot.bookable && slot.past));
  assert.equal((await get('/api/instruments/scope/slots')).status, 400);
  assert.equal((await get('/api/instruments/scope/slots?date=2026-02-30')).status, 400);
  assert.equal((await get('/api/instruments/scope/slots?date=2099-01-15&date=2099-01-16')).status, 400);
  assert.equal((await get('/api/instruments/missing/slots?date=2099-01-15')).status, 404);
});

test('booking creation normalizes input and refreshes availability', async () => {
  const created = await book({ hour: '09', displayName: '  Student  ', purpose: '  Test  ' });
  assert.equal(created.status, 201);
  assert.equal(created.body.slot, '2099-01-15#09');
  assert.equal(created.body.displayName, 'Student');
  assert.equal(created.body.purpose, 'Test');
  assert.ok(Number.isFinite(Date.parse(created.body.createdAt)));
  const slots = await get('/api/instruments/scope/slots?date=2099-01-15');
  assert.equal(slots.body.slots[0].bookable, false);
  assert.equal(slots.body.slots[0].booked, true);
});

test('two simultaneous booking requests produce one success and one conflict without overwriting', async () => {
  const results = await Promise.all([book({ displayName: 'A' }), book({ displayName: 'B' })]);
  assert.deepEqual(results.map(result => result.status).sort(), [201, 409]);
  assert.equal(results.find(result => result.status === 409).body.code, 'SLOT_TAKEN');
  assert.equal(bookings.size, 1);
  assert.equal([...bookings.values()][0].displayName, results.find(result => result.status === 201).body.displayName);
});

test('booking rejects invalid fields, dates, hours and already-started slots', async () => {
  for (const patch of [
    { instrumentId: '' }, { instrumentId: 'a'.repeat(2049) }, { instrumentId: 10 },
    { date: '2026-02-30' }, { date: ['2099-01-15'] }, { hour: 8 }, { hour: 17 },
    { hour: 10.5 }, { hour: null }, { hour: true }, { hour: '10abc' },
    { displayName: '' }, { displayName: '   ' }, { displayName: {} },
    { purpose: '' }, { purpose: null }, { date: '2020-01-15' },
  ]) {
    assert.equal((await book(patch)).status, 400, JSON.stringify(patch));
  }
  assert.equal(bookings.size, 0);
});

test('unavailable and missing instruments return distinct errors', async () => {
  const unavailable = await book({ instrumentId: 'balance' });
  assert.equal(unavailable.status, 409);
  assert.equal(unavailable.body.code, 'INSTRUMENT_UNAVAILABLE');
  assert.equal((await book({ instrumentId: 'missing' })).status, 404);
  assert.equal(bookings.size, 0);
});

test('malformed JSON receives a JSON 400 response', async () => {
  const result = await fetch(base + '/api/bookings', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"broken":',
  });
  assert.equal(result.status, 400);
  assert.equal((await result.json()).code, 'INVALID_JSON');
});

test('existing API root remains available and unknown routes stay 404', async () => {
  assert.equal((await get('/api')).body.service, 'LabReserve');
  assert.equal((await get('/api/missing')).status, 404);
});
