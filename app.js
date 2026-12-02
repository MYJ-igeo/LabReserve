import express from 'express';
import { fileURLToPath } from 'node:url';
import api from './routes/index.js';

const app = express();

app.get('/health', (req, res) => res.type('text/plain').set('Cache-Control', 'no-store').send('OK'));
app.use(express.json());
app.use('/api', api);
app.use(express.static(fileURLToPath(new URL('./public/', import.meta.url))));

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'API route not found', code: 'ROUTE_NOT_FOUND' });
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Provide a valid JSON request body.', code: 'INVALID_JSON' });
  }

  const status = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599
    ? error.status
    : 500;
  if (status >= 500) console.error(error);

  res.status(status).json({
    error: status >= 500 ? 'The service could not complete this request. Please try again.' : error.message,
    code: error.code || 'REQUEST_FAILED',
  });
});

export default app;
