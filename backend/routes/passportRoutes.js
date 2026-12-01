/**
 * Zinnia 2026 — Passport & Check-in Routes
 */

import express from 'express';
import { PassportController } from '../controllers/passportController.js';
import { requireRole } from '../middleware/authMiddleware.js';

const router = express.Router();

// Passport Verification & Lookup
router.get('/api/passport/lookup', PassportController.lookupPassport);
router.get('/api/passport/qr/:token_or_id', PassportController.serveQrImage);

// Check-in Checkpoints
router.post(
  '/api/checkin/entry',
  requireRole('ENTRY_STAFF', 'GATE_ADMIN', 'SUPER_ADMIN'),
  PassportController.checkinEntry
);
router.post(
  '/api/checkin/event',
  requireRole('EVENT_COORDINATOR', 'EVENT_ADMIN', 'SUPER_ADMIN'),
  PassportController.checkinEvent
);
router.post(
  '/api/checkin/food',
  requireRole('FOOD_STAFF', 'FOOD_ADMIN', 'SUPER_ADMIN'),
  PassportController.checkinFood
);

// Passport Dispatch Automation
router.post('/api/passport/send-email', PassportController.sendPassportEmail);
router.post('/api/passport-dispatch/webhook', PassportController.dispatchWebhook);
router.post('/api/passport-dispatch/callback', PassportController.dispatchCallback);
router.post('/api/passport-dispatch/resend', PassportController.dispatchResend);

export default router;
