/**
 * Zinnia 2026 — Phase 3–5: participant registration routes.
 */

import express from 'express';
import multer from 'multer';
import {
  ParticipantAuthController,
  ParticipantDashboardController,
  ParticipantRegistrationVerifyController,
} from '../controllers/participantAuthController.js';
import { ParticipantController } from '../controllers/participantController.js';
import { ParticipantTeamController } from '../controllers/participantTeamController.js';
import { requireParticipant } from '../middleware/participantAuth.js';
import { rateLimit } from '../middleware/rateLimiter.js';
import { zin26Available } from '../services/zin26Db.js';

const router = express.Router();

const uploadScreenshot = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
}).single('screenshot');

function optionalMultipartScreenshot(req, res, next) {
  const ct = String(req.get('content-type') || '').toLowerCase();
  if (!ct.includes('multipart/form-data')) return next();
  return uploadScreenshot(req, res, next);
}

// Stage 1: registration + payment
router.post(
  '/api/participant/register',
  rateLimit(10, 'participant_register'),
  ParticipantController.register
);
router.post(
  '/api/participant/payment/submit',
  rateLimit(10, 'participant_payment_submit'),
  optionalMultipartScreenshot,
  ParticipantController.submitPayment
);
router.get(
  '/api/participant/payment/proof',
  rateLimit(60, 'participant_payment_proof'),
  ParticipantController.paymentProof
);
router.post(
  '/api/participant/payment/proof/remove',
  rateLimit(20, 'participant_payment_proof_remove'),
  ParticipantController.removePaymentProof
);
router.get(
  '/api/participant/payment/status',
  rateLimit(60, 'participant_payment_status'),
  ParticipantController.paymentStatus
);

// Stage 2: login & email verify
router.post(
  '/api/participant/auth/request-otp',
  rateLimit(5, 'participant_request_otp'),
  ParticipantAuthController.requestOtp
);
router.post(
  '/api/participant/auth/verify-otp',
  rateLimit(10, 'participant_verify_otp'),
  ParticipantAuthController.verifyOtp
);
router.post(
  '/api/participant/register/verify-email',
  rateLimit(10, 'participant_verify_email'),
  ParticipantRegistrationVerifyController.verifyEmail
);

// Stage 3: dashboard + individual events
router.get(
  '/api/participant/dashboard',
  requireParticipant,
  rateLimit(60, 'participant_dashboard'),
  ParticipantDashboardController.dashboard
);
router.post(
  '/api/participant/events/register',
  requireParticipant,
  rateLimit(20, 'participant_events_register'),
  ParticipantDashboardController.registerEvent
);
router.post(
  '/api/participant/events/confirm',
  requireParticipant,
  rateLimit(5, 'participant_events_confirm'),
  ParticipantDashboardController.confirmLineup
);
router.get(
  '/api/events/status',
  rateLimit(60, 'events_status'),
  ParticipantDashboardController.eventStatus
);
router.post(
  '/api/participant/events/cancel',
  requireParticipant,
  rateLimit(20, 'participant_events_cancel'),
  ParticipantDashboardController.cancelEvent
);

// Phase 5: teams
router.get(
  '/api/participant/teams/lookup',
  requireParticipant,
  rateLimit(60, 'participant_teams_lookup'),
  ParticipantTeamController.lookup
);
router.post(
  '/api/participant/teams/create',
  requireParticipant,
  rateLimit(15, 'participant_teams_create'),
  ParticipantTeamController.create
);
router.get(
  '/api/participant/teams/mine',
  requireParticipant,
  rateLimit(60, 'participant_teams_mine'),
  ParticipantTeamController.mine
);
router.post(
  '/api/participant/teams/respond',
  requireParticipant,
  rateLimit(20, 'participant_teams_respond'),
  ParticipantTeamController.respond
);
router.post(
  '/api/participant/teams/swap',
  requireParticipant,
  rateLimit(20, 'participant_teams_swap'),
  ParticipantTeamController.swap
);
router.post(
  '/api/participant/teams/cancel',
  requireParticipant,
  rateLimit(20, 'participant_teams_cancel'),
  ParticipantTeamController.cancel
);

// Health
router.get('/api/participant/health', async (req, res) => {
  void req;
  const [ok, detail] = await zin26Available();
  return res.status(ok ? 200 : 503).json({ success: ok, schema: 'zin26', detail });
});

export default router;
