import { DescribeTableCommand } from '@aws-sdk/client-dynamodb';
import { ScanCommand } from '@aws-sdk/lib-dynamodb';
import { client, instrumentsTable, bookingsTable } from '../db/client.js';

try {
  for (const name of [instrumentsTable, bookingsTable]) {
    const { Table } = await client.send(new DescribeTableCommand({ TableName: name }));
    console.log(`${name}: ${Table.TableStatus}`);
  }

  let lastKey;
  let count = 0;
  do {
    const result = await client.send(new ScanCommand({
      TableName: instrumentsTable,
      ConsistentRead: true,
      ExclusiveStartKey: lastKey,
    }));
    count += result.Items.length;
    for (const item of result.Items) {
      console.log(`${item.instrumentId}: ${item.name}, ${item.room}, ${item.status}`);
    }
    lastKey = result.LastEvaluatedKey;
  } while (lastKey);
  console.log(`Verified ${count} instruments.`);
} finally {
  client.destroy();
}
