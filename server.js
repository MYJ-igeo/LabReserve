import express from 'express';
import { fileURLToPath } from 'node:url';
import api from './routes/index.js';

const app = express();
const port = Number(process.env.PORT || 3000);

app.use(express.json());
app.use('/api', api);
app.use(express.static(fileURLToPath(new URL('./public/', import.meta.url))));

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'API route not found' });
});

app.use((error, req, res, next) => {
  console.error(error.message);
  res.status(error.status || 500).json({ error: 'Request could not be processed' });
});

const server = app.listen(port, '0.0.0.0', () => {
  console.log(`LabReserve listening on port ${port}`);
});

process.on('SIGTERM', () => server.close());
process.on('SIGINT', () => server.close());
