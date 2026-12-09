import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { DeleteCommand, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { bookingsTable, client, instrumentsTable } from '../db/client.js';

const resources = JSON.parse(await readFile(new URL('../infra/sprint4-resources.json', import.meta.url)));
const base = resources.outputs.ApplicationUrl;
const runId = randomUUID();
const instrumentId = `sprint4-check-${runId}`;
const marker = `Sprint 4 end-to-end verification ${runId}`;
const pastDate = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
const futureDate = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
const checks = [];
let created = false;
let report;

async function request(path, method = 'GET', body) {
  const response = await fetch(base + path, { method, signal: AbortSignal.timeout(20000),
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
}
try {
  await client.send(new PutCommand({ TableName: instrumentsTable,
    Item: { instrumentId, name: 'Deployment demo microscope', room: 'Verification lab', status: 'available', verificationRun: runId },
    ConditionExpression: 'attribute_not_exists(instrumentId)',
  }));
  created = true;
  // Past reservations are explicit fixtures: the production booking API correctly rejects past times.
  await client.send(new PutCommand({ TableName: bookingsTable,
    Item: { instrumentId, slot: `${pastDate}#09`, displayName: 'Demo student', purpose: marker, createdAt: new Date().toISOString() },
    ConditionExpression: 'attribute_not_exists(instrumentId)',
  }));
  const index = await fetch(base, { signal: AbortSignal.timeout(10000) });
  assert.equal(index.status, 200);
  assert.ok((await index.text()).includes('Instrument catalog'));
  assert.ok((await request('/api/instruments')).body.some(item => item.instrumentId === instrumentId));
  assert.equal((await request(`/api/instruments/${instrumentId}`)).body.instrumentId, instrumentId);
  assert.equal((await request(`/api/instruments/${instrumentId}/slots?date=${futureDate}`)).body.slots.length, 8);
  checks.push('ALB served the catalog, instrument details and available slots from the deployed application');

  const payload = { instrumentId, date: futureDate, hour: 10, displayName: 'Concurrent student A', purpose: marker };
  const race = await Promise.all([request('/api/bookings', 'POST', payload), request('/api/bookings', 'POST', { ...payload, displayName: 'Concurrent student B' })]);
  assert.deepEqual(race.map(item => item.status).sort(), [201, 409]);
  assert.equal(race.find(item => item.status === 409).body.code, 'SLOT_TAKEN');
  const stored = (await client.send(new GetCommand({ TableName: bookingsTable, Key: { instrumentId, slot: `${futureDate}#10` }, ConsistentRead: true }))).Item;
  assert.equal(stored.displayName, race.find(item => item.status === 201).body.displayName);
  const availability = await request(`/api/instruments/${instrumentId}/slots?date=${futureDate}`);
  assert.equal(availability.body.slots.find(item => item.hour === 10).bookable, false);
  checks.push('Two concurrent requests through the ALB produced one 201 and one 409; DynamoDB retained one winner');

  const usage = { actualStart: `${pastDate}T09:05:00-05:00`, actualEnd: `${pastDate}T09:55:00-05:00`, completed: false, issueNotes: 'Lamp flickered. Check before next use.' };
  const path = `/api/bookings/${instrumentId}/${encodeURIComponent(`${pastDate}#09`)}/usage`;
  assert.equal((await request(path, 'PUT', usage)).status, 200);
  assert.equal((await request(`/api/instruments/${instrumentId}/history`)).body[0].usage.issueNotes, usage.issueNotes);
  assert.equal((await request(path, 'PUT', { ...usage, completed: true, issueNotes: 'Lamp checked; observation completed.' })).status, 200);
  const history = await request(`/api/instruments/${instrumentId}/history`);
  assert.equal(history.body[0].usage.completed, true);
  assert.equal((await request(`/api/instruments/${instrumentId}/bookings?date=${pastDate}`)).body.length, 1);
  checks.push('Usage save, edit, past reservation selection and history refresh passed through the ALB');
  assert.equal((await request(path, 'PUT', { ...usage, actualEnd: `${pastDate}T08:00:00-05:00` })).status, 400);
  assert.equal((await request(`/api/bookings/${instrumentId}/${encodeURIComponent(`${pastDate}#11`)}/usage`, 'PUT', usage)).status, 404);
  checks.push('Deployed usage validation returned 400 for inverted times and 404 for a missing reservation');

  report = { verifiedAt: new Date().toISOString(), applicationUrl: base, sourceCommit: resources.sourceCommit, concurrentStatuses: race.map(item => item.status).sort(), checks };
  for (const check of checks) console.log(`PASS ${check}`);
  if (process.argv.includes('--browser')) {
    console.log(JSON.stringify({ browserURL: `${base}/detail.html?id=${instrumentId}`, futureDate, pastDate, freeHour: 9 }));
    const input = createInterface({ input: process.stdin, output: process.stdout });
    await input.question('Press Enter after browser checks to remove temporary test data.\n');
    input.close();
  }
} finally {
  try {
    if (created) {
      let lastKey;
      do {
        const page = await client.send(new QueryCommand({ TableName: bookingsTable, KeyConditionExpression: 'instrumentId = :id', ExpressionAttributeValues: { ':id': instrumentId }, ConsistentRead: true, ExclusiveStartKey: lastKey }));
        for (const item of page.Items || []) await client.send(new DeleteCommand({ TableName: bookingsTable, Key: { instrumentId, slot: item.slot } }));
        lastKey = page.LastEvaluatedKey;
      } while (lastKey);
      await client.send(new DeleteCommand({ TableName: instrumentsTable, Key: { instrumentId }, ConditionExpression: 'verificationRun = :run', ExpressionAttributeValues: { ':run': runId } }));
    }
    if (report) {
      report.cleanup = 'Temporary verification instrument and reservations removed';
      await writeFile(new URL('../infra/sprint4-app-verification.json', import.meta.url), JSON.stringify(report, null, 2) + '\n');
    }
  } finally { client.destroy(); }
}
