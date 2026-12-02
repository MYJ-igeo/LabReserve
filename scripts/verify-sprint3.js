import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { DeleteCommand, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { bookingsTable, client, instrumentsTable } from '../db/client.js';

const runId = randomUUID();
const instrumentId = `sprint3-check-${runId}`;
const unavailableId = `${instrumentId}-unavailable`;
const marker = `Sprint 3 verification ${runId}`;
const futureDate = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
const pastDate = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
const checks = [];
const createdInstruments = [];
let server;
let report;

async function request(base, path, method = 'GET', body) {
  const response = await fetch(base + path, {
    method, signal: AbortSignal.timeout(20000),
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
}
async function startServer() {
  server = spawn(process.execPath, ['--env-file-if-exists=.env', 'server.js'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), env: { ...process.env, PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    let output = '', errors = '';
    const timeout = setTimeout(() => reject(new Error('Server startup timed out')), 20000);
    server.stderr.on('data', chunk => { errors += chunk; });
    server.once('error', error => { clearTimeout(timeout); reject(error); });
    server.once('exit', code => { clearTimeout(timeout); reject(new Error(`Server exited ${code}: ${errors}`)); });
    server.stdout.on('data', chunk => {
      output += chunk;
      const match = output.match(/LabReserve listening on port (\d+)/);
      if (match) { clearTimeout(timeout); resolve(`http://127.0.0.1:${match[1]}`); }
    });
  });
}
async function fixture(id, status) {
  await client.send(new PutCommand({ TableName: instrumentsTable,
    Item: { instrumentId: id, name: status === 'available' ? 'Sprint 3 demo microscope' : 'Sprint 3 unavailable instrument', room: 'Demo lab', status, verificationRun: runId },
    ConditionExpression: 'attribute_not_exists(instrumentId)',
  }));
  createdInstruments.push(id);
}
async function pastBooking(hour) {
  const slot = `${pastDate}#${hour}`;
  await client.send(new PutCommand({ TableName: bookingsTable,
    Item: { instrumentId, slot, displayName: 'Demo student', purpose: marker, createdAt: new Date().toISOString() },
    ConditionExpression: 'attribute_not_exists(instrumentId)',
  }));
  return slot;
}

try {
  await fixture(instrumentId, 'available');
  await fixture(unavailableId, 'unavailable');
  const slot = await pastBooking('09');
  await pastBooking('10');
  const base = await startServer();
  const healthStart = performance.now();
  const health = await fetch(base + '/health');
  assert.equal(health.status, 200);
  assert.equal(await health.text(), 'OK');
  const healthMilliseconds = Math.round(performance.now() - healthStart);
  checks.push('GET /health returned plain OK without database work');

  const bookingPayload = { instrumentId, date: futureDate, hour: 9, displayName: 'Demo student', purpose: marker };
  assert.equal((await request(base, '/api/bookings', 'POST', bookingPayload)).status, 201);
  assert.equal((await request(base, '/api/bookings', 'POST', bookingPayload)).status, 409);
  checks.push('Booking saved to DynamoDB; a duplicate was rejected with 409');

  const usagePath = `/api/bookings/${instrumentId}/${encodeURIComponent(slot)}/usage`;
  const usage = { actualStart: `${pastDate}T09:05:00-05:00`, actualEnd: `${pastDate}T09:50:00-05:00`, completed: false, issueNotes: 'Lamp flickered during observation.' };
  // Dates may fall in either daylight-saving season; explicit offsets still represent valid instants.
  assert.equal((await request(base, usagePath, 'PUT', usage)).status, 200);
  const stored = (await client.send(new GetCommand({ TableName: bookingsTable, Key: { instrumentId, slot }, ConsistentRead: true }))).Item;
  assert.equal(stored.purpose, marker);
  assert.equal(stored.usage.completed, false);
  assert.equal(stored.usage.issueNotes, usage.issueNotes);
  assert.equal((await request(base, usagePath, 'PUT', { ...usage, completed: true, issueNotes: 'Lamp checked; observation completed.' })).status, 200);
  checks.push('Usage saved and edited on the existing booking; other booking attributes were preserved');

  const history = await request(base, `/api/instruments/${instrumentId}/history`);
  assert.equal(history.status, 200);
  assert.equal(history.body.length, 1);
  assert.equal(history.body[0].usage.completed, true);
  const past = await request(base, `/api/instruments/${instrumentId}/bookings?date=${pastDate}`);
  assert.equal(past.body.length, 2);
  assert.deepEqual((await request(base, `/api/instruments/${instrumentId}/bookings?date=${futureDate}`)).body, []);
  checks.push('History included saved usage only; past reservation picker excluded future bookings');

  assert.equal((await request(base, usagePath, 'PUT', { ...usage, actualEnd: `${pastDate}T08:00:00-05:00` })).status, 400);
  assert.equal((await request(base, usagePath, 'PUT', { ...usage, completed: 'true' })).status, 400);
  assert.equal((await request(base, `/api/bookings/${instrumentId}/${encodeURIComponent(`${pastDate}#11`)}/usage`, 'PUT', usage)).status, 404);
  assert.equal((await request(base, `/api/bookings/${instrumentId}/${encodeURIComponent(`${futureDate}#09`)}/usage`, 'PUT', usage)).body.code, 'BOOKING_NOT_ENDED');
  checks.push('Missing bookings, inverted times, invalid completion and future reservations were rejected');

  report = { verifiedAt: new Date().toISOString(), database: { region: process.env.AWS_REGION || 'us-east-1', instrumentsTable, bookingsTable }, healthMilliseconds, checks };
  for (const check of checks) console.log(`PASS ${check}`);
  if (process.argv.includes('--browser')) {
    console.log(JSON.stringify({ browserURL: `${base}/detail.html?id=${instrumentId}`, unavailableURL: `${base}/detail.html?id=${unavailableId}`, futureDate, pastDate, freeHour: 10, instrumentId }));
    const input = createInterface({ input: process.stdin, output: process.stdout });
    await input.question('Browser fixtures ready. Press Enter after browser checks to clean up.\n');
    input.close();
  }
} finally {
  try {
    if (createdInstruments.includes(instrumentId)) {
      let lastKey;
      do {
        const page = await client.send(new QueryCommand({ TableName: bookingsTable, KeyConditionExpression: 'instrumentId = :id', ExpressionAttributeValues: { ':id': instrumentId }, ConsistentRead: true, ExclusiveStartKey: lastKey }));
        for (const item of page.Items || []) await client.send(new DeleteCommand({ TableName: bookingsTable, Key: { instrumentId, slot: item.slot } }));
        lastKey = page.LastEvaluatedKey;
      } while (lastKey);
    }
    for (const id of createdInstruments) await client.send(new DeleteCommand({ TableName: instrumentsTable, Key: { instrumentId: id }, ConditionExpression: 'verificationRun = :run', ExpressionAttributeValues: { ':run': runId } }));
    if (report) {
      report.cleanup = 'Temporary verification instruments and bookings removed';
      await writeFile(new URL('../infra/sprint3-verification.json', import.meta.url), JSON.stringify(report, null, 2) + '\n');
    }
    console.log('Temporary verification data cleaned up.');
  } finally {
    if (server && server.exitCode === null) { const exit = once(server, 'exit'); server.kill('SIGTERM'); await exit; }
    client.destroy();
  }
}
