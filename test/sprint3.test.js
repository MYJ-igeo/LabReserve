import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { once } from 'node:events';
import app from '../app.js';
import { client, bookingsTable } from '../db/client.js';
import { parseSlot, slotHasEnded } from '../db/booking-time.js';
import { localUsageTime, usageTimeISO } from '../public/api.js';

let server, base, bookings, calls, deleteBeforeUpdate;
const originalSend = client.send;
const usage = { actualStart: '2020-01-15T09:05:00-05:00', actualEnd: '2020-01-15T09:50:00-05:00', completed: false, issueNotes: '  Lamp flickers.  ' };
const reservation = slot => ({ instrumentId: 'scope', slot, displayName: 'Student', purpose: 'Sample observation', createdAt: '2020-01-01T00:00:00Z' });

before(async () => {
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
});
beforeEach(() => {
  calls = [];
  deleteBeforeUpdate = false;
  bookings = new Map(['2020-01-15#09', '2020-01-15#10', '2099-01-15#09'].map(slot => [slot, reservation(slot)]));
  client.send = async command => {
    calls.push(command);
    const input = command.input;
    if (command.constructor.name === 'GetCommand') return { Item: input.TableName === bookingsTable
      ? bookings.get(input.Key.slot) : input.Key.instrumentId === 'scope' ? { instrumentId: 'scope', status: 'available' } : undefined };
    if (command.constructor.name === 'QueryCommand') {
      assert.equal(input.ConsistentRead, true);
      const values = input.ExpressionAttributeValues;
      const items = [...bookings.values()].filter(item => item.instrumentId === values[':instrumentId'] && (!values[':date'] || item.slot.startsWith(values[':date'])));
      items.sort((a, b) => input.ScanIndexForward === false ? b.slot.localeCompare(a.slot) : a.slot.localeCompare(b.slot));
      const index = input.ExclusiveStartKey ? items.findIndex(item => item.slot === input.ExclusiveStartKey.slot) + 1 : 0;
      return { Items: items.slice(index, index + 1), LastEvaluatedKey: index + 1 < items.length ? { instrumentId: 'scope', slot: items[index].slot } : undefined };
    }
    if (command.constructor.name === 'UpdateCommand') {
      assert.equal(input.ConditionExpression, 'attribute_exists(instrumentId) AND attribute_exists(#slot)');
      assert.equal(input.ReturnValues, 'ALL_NEW');
      if (deleteBeforeUpdate) bookings.delete(input.Key.slot);
      const existing = bookings.get(input.Key.slot);
      if (!existing) throw Object.assign(new Error('Missing'), { name: 'ConditionalCheckFailedException' });
      const item = { ...existing, usage: input.ExpressionAttributeValues[':usage'] };
      bookings.set(item.slot, item);
      return { Attributes: item };
    }
    throw new Error('Unexpected database operation');
  };
});
after(async () => { client.send = originalSend; client.destroy(); await new Promise(resolve => server.close(resolve)); });

async function request(path, body, method = 'PUT') {
  const response = await fetch(base + path, body === undefined ? undefined : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
}
const save = (patch = {}, slot = '2020-01-15#09') => request(`/api/bookings/scope/${encodeURIComponent(slot)}/usage`, { ...usage, ...patch });

test('health returns plain OK without touching DynamoDB, even when database calls fail', async () => {
  client.send = async () => { throw new Error('Database unavailable'); };
  const response = await fetch(base + '/health');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/plain/);
  assert.equal(await response.text(), 'OK');
  assert.equal(calls.length, 0);
});
test('slot end boundary uses New York time; input requires a valid calendar and bookable hour', () => {
  assert.equal(slotHasEnded('2026-01-15', 9, new Date('2026-01-15T14:59:59Z')), false);
  assert.equal(slotHasEnded('2026-01-15', 9, new Date('2026-01-15T15:00:00Z')), true);
  assert.equal(slotHasEnded('2026-07-15', 16, new Date('2026-07-15T21:00:00Z')), true);
  for (const slot of ['2026-02-30#09', '2026-12-01#08', '2026-12-01#9', 'garbage']) assert.equal(parseSlot(slot), null);
});
test('New York form times round trip in winter and summer; nonexistent DST time is rejected', () => {
  assert.equal(usageTimeISO('2026-01-15T09:05'), '2026-01-15T14:05:00.000Z');
  assert.equal(usageTimeISO('2026-07-15T09:05'), '2026-07-15T13:05:00.000Z');
  assert.equal(localUsageTime('2026-07-15T13:05:00Z'), '2026-07-15T09:05');
  assert.throws(() => usageTimeISO('2026-03-08T02:30'));
});
test('save and edit usage preserve the booking, normalize timestamps and keep false completion', async () => {
  const original = { ...bookings.get('2020-01-15#09') };
  const result = await save();
  assert.equal(result.status, 200);
  assert.equal(result.body.usage.actualStart, '2020-01-15T14:05:00.000Z');
  assert.equal(result.body.usage.completed, false);
  assert.equal(result.body.usage.issueNotes, 'Lamp flickers.');
  for (const key of Object.keys(original)) assert.equal(result.body[key], original[key]);
  const edit = await save({ completed: true, issueNotes: '' });
  assert.equal(edit.status, 200);
  assert.equal(edit.body.usage.completed, true);
  assert.equal(edit.body.usage.issueNotes, '');
  assert.equal(bookings.size, 3);
});
test('invalid usage fields and inverted or future times do not write anything', async () => {
  for (const patch of [
    { actualStart: '2020-02-30T09:00:00Z' }, { actualEnd: 'not a date' }, { actualStart: '2020-01-15' },
    { actualStart: '2020-01-15T25:00:00Z' }, { actualEnd: '2020-01-15T10:00:00+25:00' },
    { actualEnd: '2020-01-15T08:00:00-05:00' }, { actualStart: null },
    { completed: 'false' }, { completed: null }, { issueNotes: {} }, { issueNotes: 'x'.repeat(2001) },
    { actualEnd: '2099-01-15T10:00:00Z' },
  ]) assert.equal((await save(patch)).status, 400, JSON.stringify(patch));
  assert.ok(calls.every(command => command.constructor.name !== 'UpdateCommand'));
});
test('missing booking and deletion during save return 404 and never create a phantom item', async () => {
  assert.equal((await save({}, '2020-01-16#09')).status, 404);
  deleteBeforeUpdate = true;
  assert.equal((await save()).status, 404);
  assert.equal(bookings.has('2020-01-15#09'), false);
});
test('future booking cannot get a usage record; malformed slot is 400', async () => {
  assert.equal((await save({}, '2099-01-15#09')).body.code, 'BOOKING_NOT_ENDED');
  assert.equal((await save({}, 'invalid')).status, 400);
});
test('past reservation picker follows pages, excludes future reservations and handles bad dates', async () => {
  const result = await request('/api/instruments/scope/bookings?date=2020-01-15');
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.map(item => item.slot), ['2020-01-15#09', '2020-01-15#10']);
  assert.deepEqual((await request('/api/instruments/scope/bookings?date=2099-01-15')).body, []);
  assert.equal((await request('/api/instruments/scope/bookings')).status, 400);
  assert.equal((await request('/api/instruments/missing/bookings?date=2020-01-15')).status, 404);
});
test('history follows all pages, returns only ended records with usage newest first and preserves notes as text', async () => {
  assert.deepEqual((await request('/api/instruments/scope/history')).body, []);
  await save();
  await save({ issueNotes: '<img src=x onerror=alert(1)>' }, '2020-01-15#10');
  bookings.get('2099-01-15#09').usage = usage;
  const result = await request('/api/instruments/scope/history');
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.map(item => item.slot), ['2020-01-15#10', '2020-01-15#09']);
  assert.equal(result.body[0].usage.issueNotes, '<img src=x onerror=alert(1)>');
  assert.ok(calls.filter(command => command.constructor.name === 'QueryCommand').every(command => command.input.ScanIndexForward === false));
  assert.equal((await request('/api/instruments/missing/history')).status, 404);
});
