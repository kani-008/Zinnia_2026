/**
 * Zinnia 2026 — Payment Routes
 */

import express from 'express';
import { PaymentController } from '../controllers/paymentController.js';
import { requireRole } from '../middleware/authMiddleware.js';
import { rateLimit } from '../middleware/rateLimiter.js';

const router = express.Router();

// Participant Payment Endpoints
router.get('/api/payment/status', rateLimit(60, 'payment_status'), PaymentController.getStatus);
router.post(
  '/api/payment/submit',
  rateLimit(10, 'payment_submit'),
  PaymentController.submitPayment
);

// Treasurer Payment Verification Endpoints
router.post(
  '/api/payment/verify',
  requireRole('TREASURER', 'SUPER_ADMIN'),
  PaymentController.verifyPayment
);
router.get(
  '/api/payment/pending',
  requireRole('TREASURER', 'SUPER_ADMIN'),
  PaymentController.getPending
);

export default router;
