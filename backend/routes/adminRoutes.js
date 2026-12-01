/**
 * Zinnia 2026 — Admin Routes
 */

import express from 'express';
import multer from 'multer';
import { AdminController } from '../controllers/adminController.js';
import { AdminPanelController } from '../controllers/adminPanelController.js';
import { JuniorController as Juniors } from '../controllers/juniorController.js';
import { SpotRegistrationController as Spot } from '../controllers/spotRegistrationController.js';
import {
  requireAuth,
  requireRole,
  requireSignedIn,
  requireSyncKey,
} from '../middleware/authMiddleware.js';
import { rateLimit } from '../middleware/rateLimiter.js';
import { MAX_UPLOAD_BYTES } from '../services/juniorService.js';

const router = express.Router();

const TREASURER = ['TREASURER'];
const COORDINATOR = ['EVENT_COORDINATOR', 'TREASURER'];
const DESK = ['TREASURER', 'SPOT_DESK'];

const juniorUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES + 1 },
}).single('file');

function handleJuniorUpload(req, res, next) {
  juniorUpload(req, res, (err) => {
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({
        success: false,
        error_code: 'BAD_SHEET',
        message: 'The file is over 1 MB - upload just the sheet with name, email and food.',
      });
    }
    if (err) return next(err);
    return next();
  });
}

// AUTHENTICATION
router.post('/api/admin/login', rateLimit(10, 'admin_login'), AdminController.login);
router.post('/api/admin/auth/login', rateLimit(10, 'admin_auth_login'), AdminController.login);
router.get('/api/admin/me', requireSignedIn, AdminPanelController.me);

// DASHBOARD
router.get('/api/admin/dashboard', requireAuth, AdminPanelController.dashboard);

// EVENT CAPACITY & CLOSURE
router.get('/api/admin/events', requireAuth, AdminPanelController.listEvents);
router.patch('/api/admin/events/:code', requireRole(...COORDINATOR), AdminPanelController.patchEvent);
router.post(
  '/api/admin/events/:code/close',
  requireRole(...COORDINATOR),
  AdminPanelController.closeEvent
);
router.post(
  '/api/admin/events/:code/open',
  requireRole(...COORDINATOR),
  AdminPanelController.openEvent
);
router.get(
  '/api/admin/events/:code/roster',
  requireRole(...COORDINATOR),
  AdminPanelController.eventRoster
);

// PAYMENT VERIFICATION
router.get('/api/admin/payments', requireRole(...TREASURER), AdminPanelController.payments);
router.post(
  '/api/admin/payments/bulk-approve',
  requireRole(...TREASURER),
  AdminPanelController.bulkApprove
);
router.get(
  '/api/admin/payments/:user_id',
  requireRole(...TREASURER),
  AdminPanelController.paymentDetail
);
router.get(
  '/api/admin/payments/:user_id/screenshot',
  requireRole(...TREASURER),
  AdminPanelController.paymentScreenshot
);
router.post(
  '/api/admin/payments/:user_id/approve',
  requireRole(...TREASURER),
  AdminPanelController.approvePayment
);
router.post(
  '/api/admin/payments/:user_id/reject',
  requireRole(...TREASURER),
  AdminPanelController.rejectPayment
);
router.post(
  '/api/admin/payments/:user_id/bypass',
  requireRole(...TREASURER),
  AdminPanelController.bypassPayment
);
router.post(
  '/api/admin/payments/:user_id/resend-pass',
  requireRole(...TREASURER),
  AdminPanelController.resendPass
);
router.post(
  '/api/admin/payments/:user_id/reopen-lineup',
  requireRole(...TREASURER),
  AdminPanelController.reopenLineup
);

// ON-SPOT REGISTRATION DESK
router.post('/api/admin/spot/participants', requireRole(...DESK), Spot.registerParticipant);
router.get('/api/admin/spot/search', requireRole(...DESK), Spot.search);
router.get('/api/admin/spot/participants/:user_id', requireRole(...DESK), Spot.person);
router.post(
  '/api/admin/spot/participants/:user_id/send-pass',
  requireRole(...DESK),
  Spot.sendPass
);
router.get('/api/admin/spot/check-member', requireRole(...DESK), Spot.checkMember);
router.get('/api/admin/spot/payee', requireRole(...DESK), Spot.payee);
router.get('/api/admin/spot/check-email', requireRole(...DESK), Spot.checkEmail);
router.get('/api/admin/spot/summary', requireRole(...DESK), Spot.summary);
router.post('/api/admin/spot/events/register', requireRole(...DESK), Spot.registerEvent);
router.post('/api/admin/spot/events/cancel', requireRole(...DESK), Spot.cancelEvent);
router.post('/api/admin/spot/teams', requireRole(...DESK), Spot.createTeam);

// EXCEL EXPORT & SYNC
router.get('/api/admin/export/sync', requireSyncKey, AdminPanelController.syncRows);
router.post('/api/admin/export/preview', requireAuth, AdminPanelController.exportPreview);
router.post('/api/admin/export/workbook', requireAuth, AdminPanelController.exportWorkbook);
router.get('/api/admin/export/event/:code', requireAuth, AdminPanelController.exportEvent);

// FIRST-YEAR JUNIOR INVITES (SUPER_ADMIN only)
router.get('/api/admin/juniors', requireRole(), Juniors.listing);
router.post('/api/admin/juniors', requireRole(), Juniors.add);
router.post('/api/admin/juniors/preview', requireRole(), handleJuniorUpload, Juniors.preview);
router.post('/api/admin/juniors/:junior_id/send', requireRole(), Juniors.send);
router.delete('/api/admin/juniors/:junior_id', requireRole(), Juniors.remove);

// SETTINGS & AUDIT (SUPER_ADMIN only)
router.get('/api/admin/settings', requireRole(), AdminPanelController.getSettings);
router.patch('/api/admin/settings', requireRole(), AdminPanelController.patchSettings);
router.get('/api/admin/audit', requireRole(), AdminPanelController.audit);

// LEGACY
router.get('/api/admin/stats', requireAuth, AdminController.getStats);
router.post(
  '/api/admin/checkin/entry',
  requireRole('ENTRY_STAFF', 'GATE_ADMIN'),
  AdminController.checkinEntry
);
router.post(
  '/api/admin/checkin/event',
  requireRole('EVENT_COORDINATOR', 'EVENT_ADMIN'),
  AdminController.checkinEvent
);
router.post(
  '/api/admin/checkin/food',
  requireRole('FOOD_STAFF', 'FOOD_ADMIN'),
  AdminController.checkinFood
);
router.get('/api/admin/legacy/payments', requireRole(...TREASURER), AdminController.getPayments);
router.post(
  '/api/admin/legacy/payments/verify',
  requireRole(...TREASURER),
  AdminController.verifyPaymentEndpoint
);
router.post(
  '/api/admin/legacy/payments/reject',
  requireRole(...TREASURER),
  AdminController.rejectPaymentEndpoint
);

// Proof proxy image
router.get('/api/admin/payment-proof', AdminPanelController.paymentProof);

export default router;
