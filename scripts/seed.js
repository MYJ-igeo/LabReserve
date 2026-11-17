import { readFile } from 'node:fs/promises';
import { PutCommand } from '@aws-sdk/lib-dynamodb';
import { client, instrumentsTable } from '../db/client.js';

const samples = JSON.parse(
  await readFile(new URL('../db/sample-instruments.json', import.meta.url), 'utf8'),
);

let added = 0;
let existing = 0;

try {
  for (const instrument of samples) {
    try {
      await client.send(new PutCommand({
        TableName: instrumentsTable,
        Item: instrument,
        ConditionExpression: 'attribute_not_exists(instrumentId)',
      }));
      added += 1;
    } catch (error) {
      if (error.name !== 'ConditionalCheckFailedException') throw error;
      existing += 1;
    }
  }
  console.log(`Seed complete: ${added} added, ${existing} already present.`);
} finally {
  client.destroy();
}
