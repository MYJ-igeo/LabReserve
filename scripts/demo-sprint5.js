import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { readFile } from 'node:fs/promises';
import { DeleteCommand, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { bookingsTable, client, instrumentsTable } from '../db/client.js';

const resources = JSON.parse(await readFile(new URL('../infra/sprint4-resources.json', import.meta.url)));
const run = `sprint5-${randomUUID()}`;
const instrumentId = process.argv[2] === '--cleanup' ? process.argv[3] : `presentation-demo-${run}`;
if (!instrumentId?.startsWith('presentation-demo-sprint5-')) throw new Error('Expected a Sprint 5 demo instrument ID.');
const dateAt = days => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() + days * 86400000));
let created = false;

async function cleanup() {
  const item = (await client.send(new GetCommand({ TableName: instrumentsTable, Key: { instrumentId }, ConsistentRead: true }))).Item;
  if (!item) return;
  if (typeof item.demoRun !== 'string' || !item.demoRun.startsWith('sprint5-')) throw new Error('Refusing to remove an instrument without the demo marker.');
  let lastKey;
  do {
    const result = await client.send(new QueryCommand({ TableName: bookingsTable, KeyConditionExpression: 'instrumentId = :id', ExpressionAttributeValues: { ':id': instrumentId }, ConsistentRead: true, ExclusiveStartKey: lastKey }));
    for (const booking of result.Items || []) await client.send(new DeleteCommand({ TableName: bookingsTable, Key: { instrumentId, slot: booking.slot } }));
    lastKey = result.LastEvaluatedKey;
  } while (lastKey);
  await client.send(new DeleteCommand({ TableName: instrumentsTable, Key: { instrumentId }, ConditionExpression: 'demoRun = :run', ExpressionAttributeValues: { ':run': item.demoRun } }));
  console.log('Removed the temporary demo instrument and its reservations.');
}

try {
  if (process.argv[2] === '--cleanup') {
    await cleanup();
  } else {
    await client.send(new PutCommand({ TableName: instrumentsTable, Item: { instrumentId, name: 'Presentation demo microscope', room: 'Demo lab', status: 'available', demoRun: run }, ConditionExpression: 'attribute_not_exists(instrumentId)' }));
    created = true;
    const pastDate = dateAt(-2), futureDate = dateAt(3);
    await client.send(new PutCommand({ TableName: bookingsTable, Item: { instrumentId, slot: `${pastDate}#09`, bookingId: randomUUID(), displayName: 'Demo student', purpose: 'Prepared ended reservation for the usage demonstration', createdAt: new Date().toISOString() }, ConditionExpression: 'attribute_not_exists(instrumentId)' }));
    console.log(JSON.stringify({ browserURL: `${resources.outputs.ApplicationUrl}/detail.html?id=${instrumentId}`, instrumentId, futureDate, pastDate, pastHour: '09:00–10:00', note: 'The ended reservation is an explicit demo fixture. Future reservations must still use the normal API.' }, null, 2));
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    await new Promise(resolve => {
      terminal.once('SIGINT', resolve);
      terminal.question('Leave this terminal open during the demo. Press Enter when finished to clean up.\n').then(resolve, resolve);
    });
    terminal.close();
  }
} finally {
  if (created) await cleanup();
  client.destroy();
}
