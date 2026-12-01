/**
 * Zinnia 2026 — Registration Routes (DEPRECATED)
 */

import express from 'express';
import { rateLimit } from '../middleware/rateLimiter.js';

const router = express.Router();

router.post('/api/register', rateLimit(10, 'register_deprecated'), (req, res) => {
  void req;
  console.log('[Backend API] POST /api/register -> HTTP 410 | ENDPOINT_RETIRED');
  return res.status(410).json({
    success: false,
    error_code: 'ENDPOINT_RETIRED',
    message:
      'One-shot team registration has been replaced. Register yourself first, ' +
      'then add events from your dashboard.',
    replaced_by: {
      register: '/api/participant/register',
      payment: '/api/participant/payment/submit',
      individual_event: '/api/participant/events/register',
      team_event: '/api/participant/teams/create',
    },
  });
});

export default router;
