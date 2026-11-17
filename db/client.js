import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';

export const instrumentsTable = process.env.INSTRUMENTS_TABLE || 'LabReserve-Instruments';
export const bookingsTable = process.env.BOOKINGS_TABLE || 'LabReserve-Bookings';

export const client = DynamoDBDocumentClient.from(
  new DynamoDBClient({ region: process.env.AWS_REGION || 'us-east-1' }),
  { marshallOptions: { removeUndefinedValues: true } },
);
