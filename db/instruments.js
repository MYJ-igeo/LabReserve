import { GetCommand, QueryCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { bookingsTable, client, instrumentsTable } from './client.js';

export async function listInstruments() {
  const instruments = [];
  let lastKey;

  do {
    const result = await client.send(new ScanCommand({
      TableName: instrumentsTable,
      ConsistentRead: true,
      ExclusiveStartKey: lastKey,
    }));
    instruments.push(...(result.Items || []));
    lastKey = result.LastEvaluatedKey;
  } while (lastKey);

  return instruments.sort((left, right) => left.name.localeCompare(right.name, 'en'));
}

export async function getInstrument(instrumentId) {
  const result = await client.send(new GetCommand({
    TableName: instrumentsTable,
    Key: { instrumentId },
    ConsistentRead: true,
  }));
  return result.Item;
}

export async function getBookingsForDate(instrumentId, date) {
  const bookings = [];
  let lastKey;

  do {
    const result = await client.send(new QueryCommand({
      TableName: bookingsTable,
      KeyConditionExpression: 'instrumentId = :instrumentId AND begins_with(#slot, :date)',
      ExpressionAttributeNames: { '#slot': 'slot' },
      ExpressionAttributeValues: { ':instrumentId': instrumentId, ':date': `${date}#` },
      ConsistentRead: true,
      ExclusiveStartKey: lastKey,
    }));
    bookings.push(...(result.Items || []));
    lastKey = result.LastEvaluatedKey;
  } while (lastKey);

  return bookings;
}

export async function getBooking(instrumentId, slot) {
  const result = await client.send(new GetCommand({
    TableName: bookingsTable, Key: { instrumentId, slot }, ConsistentRead: true,
  }));
  return result.Item;
}

export async function getInstrumentBookings(instrumentId) {
  const bookings = [];
  let lastKey;
  do {
    const result = await client.send(new QueryCommand({
      TableName: bookingsTable,
      KeyConditionExpression: 'instrumentId = :instrumentId',
      ExpressionAttributeValues: { ':instrumentId': instrumentId },
      ScanIndexForward: false,
      ConsistentRead: true,
      ExclusiveStartKey: lastKey,
    }));
    bookings.push(...(result.Items || []));
    lastKey = result.LastEvaluatedKey;
  } while (lastKey);
  return bookings;
}
