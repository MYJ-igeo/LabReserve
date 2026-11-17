import { Router } from 'express';

const router = Router();

router.get('/', (req, res) => {
  res.json({ service: 'LabReserve', version: '0.1.0', status: 'Project skeleton ready' });
});

export default router;
