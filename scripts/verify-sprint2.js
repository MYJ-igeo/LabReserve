import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { DeleteCommand, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { bookingsTable, client, instrumentsTable } from '../db/client.js';

const runId = randomUUID();
const instrumentId = `sprint2-check-${runId}`;
const unavailableId = `${instrumentId}-unavailable`;
const date = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
const purpose = `Sprint 2 verification ${runId}`;
const servers = [];
const checks = [];

async function startServer() {
  const child = spawn(process.execPath, ['--env-file-if-exists=.env', 'server.js'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)),
    env: { ...process.env, PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  servers.push(child);

  return new Promise((resolve, reject) => {
    let output = '';
    let errors = '';
    const timeout = setTimeout(() => reject(new Error('Server startup timed out')), 20000);
    child.stderr.on('data', chunk => { errors += chunk.toString(); });
    child.once('error', failure => {
      clearTimeout(timeout);
      reject(failure);
    });
    child.once('exit', code => {
      clearTimeout(timeout);
      if (!output.includes('LabReserve listening on port')) reject(new Error(`Server exited ${code}: ${errors}`));
    });
    child.stdout.on('data', chunk => {
      output += chunk.toString();
      const match = output.match(/LabReserve listening on port (\d+)/);
      if (match) {
        clearTimeout(timeout);
        resolve(`http://127.0.0.1:${match[1]}`);
      }
    });
  });
}

async function request(base, path, payload) {
  const options = { signal: AbortSignal.timeout(20000) };
  if (payload !== undefined) {
    options.method = 'POST';
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(payload);
  }
  const response = await fetch(base + path, options);
  return { status: response.status, body: await response.json() };
}

async function createFixture(id, status) {
  await client.send(new PutCommand({
    TableName: instrumentsTable,
    Item: { instrumentId: id, name: purpose, room: 'Verification', status },
    ConditionExpression: 'attribute_not_exists(instrumentId)',
  }));
}

try {
  await createFixture(instrumentId, 'available');
  await createFixture(unavailableId, 'unavailable');
  const first = await startServer();
  const second = await startServer();

  const catalog = await request(first, '/api/instruments');
  assert.equal(catalog.status, 200);
  assert.ok(catalog.body.some(item => item.instrumentId === instrumentId));
  assert.ok(catalog.body.some(item => item.instrumentId === 'microscope-01'));
  const detail = await request(second, `/api/instruments/${instrumentId}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.instrumentId, instrumentId);
  assert.equal((await request(first, '/api/instruments/no-such-sprint2-instrument')).status, 404);
  checks.push('Live instrument list, details and missing instrument responses');

  const before = await request(first, `/api/instruments/${instrumentId}/slots?date=${date}`);
  assert.equal(before.status, 200);
  assert.equal(before.body.timeZone, 'America/New_York');
  assert.equal(before.body.slots.length, 8);
  assert.ok(before.body.slots.every(slot => slot.bookable));
  const unavailable = await request(first, `/api/instruments/${unavailableId}/slots?date=${date}`);
  assert.ok(unavailable.body.slots.every(slot => !slot.bookable && slot.status === 'unavailable'));
  const past = await request(first, `/api/instruments/${instrumentId}/slots?date=2020-01-15`);
  assert.ok(past.body.slots.every(slot => slot.past && !slot.bookable));
  assert.equal((await request(first, `/api/instruments/${instrumentId}/slots?date=2026-02-30`)).status, 400);
  checks.push('Eight hourly slots, unavailable status, past slots and invalid dates');

  const payload = { instrumentId, date, hour: 10, displayName: 'Verification A', purpose };
  const concurrent = await Promise.all([
    request(first, '/api/bookings', payload),
    request(second, '/api/bookings', { ...payload, displayName: 'Verification B' }),
  ]);
  assert.deepEqual(concurrent.map(result => result.status).sort(), [201, 409]);
  assert.equal(concurrent.find(result => result.status === 409).body.code, 'SLOT_TAKEN');
  const winner = concurrent.find(result => result.status === 201).body;
  const stored = await client.send(new GetCommand({
    TableName: bookingsTable,
    Key: { instrumentId, slot: `${date}#10` },
    ConsistentRead: true,
  }));
  assert.equal(stored.Item.displayName, winner.displayName);
  assert.equal(stored.Item.purpose, purpose);
  checks.push('Two independent server processes returned one 201 and one 409 for the same slot');

  const repeated = await request(first, '/api/bookings', payload);
  assert.equal(repeated.status, 409);
  const after = await request(second, `/api/instruments/${instrumentId}/slots?date=${date}`);
  const booked = after.body.slots.find(slot => slot.hour === 10);
  assert.equal(booked.booked, true);
  assert.equal(booked.bookable, false);
  checks.push('Retry preserved the winner and a fresh availability read showed the booking');

  const stress = await Promise.all(Array.from({ length: 20 }, (_, index) =>
    request(index % 2 ? first : second, '/api/bookings', { ...payload, hour: 11, displayName: `Verification ${index}` })));
  assert.equal(stress.filter(result => result.status === 201).length, 1);
  assert.equal(stress.filter(result => result.status === 409).length, 19);
  checks.push('20 simultaneous requests across two processes produced one success and 19 conflicts');

  const unavailableBooking = await request(first, '/api/bookings', { ...payload, instrumentId: unavailableId });
  assert.equal(unavailableBooking.status, 409);
  assert.equal(unavailableBooking.body.code, 'INSTRUMENT_UNAVAILABLE');
  const pastBooking = await request(first, '/api/bookings', { ...payload, date: '2020-01-15' });
  assert.equal(pastBooking.status, 400);
  assert.equal(pastBooking.body.code, 'SLOT_IN_PAST');
  for (const patch of [{ date: '2026-02-30' }, { hour: 17 }, { hour: 9.5 }, { purpose: '' }, { displayName: null }]) {
    assert.equal((await request(first, '/api/bookings', { ...payload, ...patch })).status, 400);
  }
  assert.equal((await request(first, '/api/bookings', { ...payload, instrumentId: 'no-such-sprint2-instrument' })).status, 404);
  checks.push('Booking rejected unavailable or missing instruments, past times and malformed fields');

  const report = {
    verifiedAt: new Date().toISOString(),
    database: { region: process.env.AWS_REGION || 'us-east-1', instrumentsTable, bookingsTable },
    serverProcesses: 2,
    twoRequestRace: concurrent.map(result => result.status).sort(),
    twentyRequestRace: { created: 1, conflicts: 19 },
    checks,
  };
  await writeFile(new URL('../infra/sprint2-verification.json', import.meta.url), JSON.stringify(report, null, 2) + '\n');
  for (const check of checks) console.log(`PASS ${check}`);
} finally {
  try {
    let lastKey;
    do {
      const result = await client.send(new QueryCommand({
        TableName: bookingsTable,
        KeyConditionExpression: 'instrumentId = :id',
        ExpressionAttributeValues: { ':id': instrumentId },
        ConsistentRead: true,
        ExclusiveStartKey: lastKey,
      }));
      for (const item of result.Items || []) {
        await client.send(new DeleteCommand({
          TableName: bookingsTable,
          Key: { instrumentId, slot: item.slot },
          ConditionExpression: 'purpose = :purpose',
          ExpressionAttributeValues: { ':purpose': purpose },
        }));
      }
      lastKey = result.LastEvaluatedKey;
    } while (lastKey);

    for (const id of [instrumentId, unavailableId]) {
      try {
        await client.send(new DeleteCommand({
          TableName: instrumentsTable,
          Key: { instrumentId: id },
          ConditionExpression: '#name = :name',
          ExpressionAttributeNames: { '#name': 'name' },
          ExpressionAttributeValues: { ':name': purpose },
        }));
      } catch (error) {
        if (error.name !== 'ConditionalCheckFailedException') throw error;
      }
    }
    console.log('Temporary verification instruments and bookings cleaned up.');
  } finally {
    for (const child of servers) {
      if (child.exitCode === null) {
        const exited = once(child, 'exit');
        child.kill('SIGTERM');
        await exited;
      }
    }
    client.destroy();
  }
}
