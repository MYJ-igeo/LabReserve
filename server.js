import app from './app.js';
import { client } from './db/client.js';

const port = Number(process.env.PORT || 3000);

const server = app.listen(port, '0.0.0.0', () => {
  console.log(`LabReserve listening on port ${server.address().port}`);
});

process.on('SIGTERM', () => server.close(() => client.destroy()));
process.on('SIGINT', () => server.close(() => client.destroy()));
