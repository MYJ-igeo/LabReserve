import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { once } from 'node:events';
import app from '../app.js';
import { client } from '../db/client.js';

const originalSend = client.send;
let server, base, records, swapBeforeDelete;
const key = (id, slot) => `${id}/${slot}`;
const future = '2099-01-15#10';
const legacy = { instrumentId: 'scope', slot: future, displayName: 'Student', purpose: 'Demo', createdAt: '2026-12-01T12:00:00.000Z' };

before(async () => {
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
});
beforeEach(() => {
  records = new Map([[key('scope', future), { ...legacy }]]);
  swapBeforeDelete = null;
  client.send = async command => {
    const i = command.input;
    if (command.constructor.name === 'GetCommand') {
      return { Item: i.Key.slot ? records.get(key(i.Key.instrumentId, i.Key.slot))
        : (['scope', 'offline'].includes(i.Key.instrumentId) ? { instrumentId: i.Key.instrumentId, status: i.Key.instrumentId === 'offline' ? 'unavailable' : 'available' } : undefined) };
    }
    if (command.constructor.name === 'QueryCommand') {
      const v = i.ExpressionAttributeValues;
      return { Items: [...records.values()].filter(b => b.instrumentId === v[':instrumentId'] && b.slot.startsWith(v[':date'])) };
    }
    if (command.constructor.name === 'PutCommand') {
      const k = key(i.Item.instrumentId, i.Item.slot);
      if (records.has(k)) throw Object.assign(new Error(), { name: 'ConditionalCheckFailedException' });
      records.set(k, i.Item);
      return {};
    }
    if (command.constructor.name === 'DeleteCommand') {
      const k = key(i.Key.instrumentId, i.Key.slot);
      if (swapBeforeDelete) records.set(k, swapBeforeDelete);
      const current = records.get(k);
      const attr = i.ExpressionAttributeNames['#revision'];
      if (!current || current[attr] !== i.ExpressionAttributeValues[':revision']
          || (i.ConditionExpression.includes('attribute_not_exists(bookingId)') && current.bookingId)) {
        throw Object.assign(new Error(), { name: 'ConditionalCheckFailedException' });
      }
      records.delete(k);
      return {};
    }
    throw new Error(command.constructor.name);
  };
});
after(async () => { client.send = originalSend; client.destroy(); await new Promise(r => server.close(r)); });

async function request(route, method = 'GET', body) {
  const r = await fetch(base + route, { method, ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
  return { status: r.status, body: await r.json() };
}
const cancel = (slot = future, token = legacy.createdAt, id = 'scope') => request(`/api/bookings/${id}/${encodeURIComponent(slot)}`, 'DELETE', { cancellationToken: token });

test('cancelling a future legacy booking reopens its slot and permits a new reservation', async () => {
  assert.equal((await cancel()).status, 200);
  const availability = await request('/api/instruments/scope/slots?date=2099-01-15');
  assert.equal(availability.body.slots.find(s => s.hour === 10).bookable, true);
  const created = await request('/api/bookings', 'POST', { instrumentId: 'scope', date: '2099-01-15', hour: 10, displayName: 'Next student', purpose: 'Rebook' });
  assert.equal(created.status, 201);
  assert.match(created.body.bookingId, /^[0-9a-f-]{36}$/);
  assert.equal((await cancel(future, created.body.bookingId)).status, 200);
});

test('reservation listing exposes a revision and keeps started bookings noncancellable', async () => {
  const old = { ...legacy, slot: '2020-01-15#10' };
  records.set(key('scope', old.slot), old);
  assert.equal((await request('/api/instruments/scope/reservations?date=2099-01-15')).body[0].cancellationToken, legacy.createdAt);
  assert.equal((await request('/api/instruments/scope/reservations?date=2020-01-15')).body[0].cancellable, false);
  assert.equal((await request('/api/instruments/scope/reservations?date=2026-02-30')).status, 400);
  assert.equal((await request('/api/instruments/missing/reservations?date=2099-01-15')).status, 404);
});

test('past, malformed and missing-revision cancellations cannot delete records', async () => {
  const old = { ...legacy, slot: '2020-01-15#10' };
  records.set(key('scope', old.slot), old);
  assert.equal((await cancel(old.slot)).body.code, 'BOOKING_ALREADY_STARTED');
  assert.equal((await cancel('2099-02-30#10')).status, 400);
  assert.equal((await cancel('2099-01-15#17')).status, 400);
  assert.equal((await request(`/api/bookings/scope/${encodeURIComponent(future)}`, 'DELETE', {})).status, 400);
  assert.equal(records.size, 2);
});

test('a stale page cannot cancel a replacement booking at the same key', async () => {
  const newer = { ...legacy, bookingId: 'replacement-id', displayName: 'New booker' };
  swapBeforeDelete = newer;
  assert.equal((await cancel()).body.code, 'BOOKING_CHANGED');
  assert.equal(records.get(key('scope', future)).displayName, 'New booker');
});

test('wrong revisions, missing records and repeated cancellations are handled explicitly', async () => {
  assert.equal((await cancel(future, 'wrong-id')).status, 409);
  assert.equal((await cancel('2099-01-15#11')).status, 404);
  assert.equal((await cancel()).status, 200);
  assert.equal((await cancel()).status, 404);
});

test('cancellation preserves another reservation and works when an instrument becomes unavailable', async () => {
  records.set(key('scope', '2099-01-15#11'), { ...legacy, slot: '2099-01-15#11' });
  records.set(key('offline', future), { ...legacy, instrumentId: 'offline' });
  assert.equal((await cancel(future, legacy.createdAt, 'offline')).status, 200);
  assert.equal(records.size, 2);
  assert.equal((await cancel()).status, 200);
  assert.ok(records.has(key('scope', '2099-01-15#11')));
});
