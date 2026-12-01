/**
 * Zinnia 2026 — Phase 4: login and dashboard controllers.
 */

import { _guard, _respond } from './participantController.js';
import * as events from '../services/eventRegistrationService.js';
import * as auth from '../services/participantAuthService.js';

const _AUTH_STATUS = {
  VALIDATION_ERROR: 422,
  INVALID_USER_ID: 422,
  NOT_FOUND: 404,
  OTP_NOT_FOUND: 410,
  OTP_EXPIRED: 410,
  OTP_LOCKED: 429,
  OTP_INVALID: 401,
};

function authRespond(res, result, endpoint) {
  const status = result.success ? 200 : _AUTH_STATUS[result.error_code] || 400;
  console.log(`[Backend API] ${endpoint} -> HTTP ${status} | ${result.error_code || 'OK'}`);
  return res.status(status).json(result);
}

function bodyOf(req) {
  return req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
}

export class ParticipantAuthController {
  static async requestOtp(req, res) {
    const endpoint = 'POST /api/participant/auth/request-otp';
    const data = bodyOf(req);
    return _guard(res, endpoint, async () =>
      authRespond(
        res,
        await auth.requestOtp(data.user_id || '', {
          registration_id: data.registration_id || '',
          payee_tickets: data.payee_tickets,
        }),
        endpoint
      )
    );
  }

  static async verifyOtp(req, res) {
    const endpoint = 'POST /api/participant/auth/verify-otp';
    const data = bodyOf(req);
    return _guard(res, endpoint, async () =>
      authRespond(
        res,
        await auth.verifyOtp(data.user_id || '', data.otp || '', {
          registration_id: data.registration_id || '',
        }),
        endpoint
      )
    );
  }
}

export class ParticipantRegistrationVerifyController {
  static async verifyEmail(req, res) {
    const endpoint = 'POST /api/participant/register/verify-email';
    const data = bodyOf(req);
    return _guard(res, endpoint, async () =>
      authRespond(
        res,
        await auth.verifyRegistrationEmail(data.user_id || '', data.otp || '', {
          registration_id: data.registration_id || '',
          payee_tickets: data.payee_tickets,
        }),
        endpoint
      )
    );
  }
}

export class ParticipantDashboardController {
  static async dashboard(req, res) {
    const endpoint = 'GET /api/participant/dashboard';
    return _guard(res, endpoint, async () =>
      _respond(res, await events.getDashboard(req.participantUserId), endpoint)
    );
  }

  static async registerEvent(req, res) {
    const endpoint = 'POST /api/participant/events/register';
    const data = bodyOf(req);
    return _guard(res, endpoint, async () =>
      _respond(
        res,
        await events.registerIndividual(
          req.participantUserId,
          String(data.event_code || '').trim().toUpperCase(),
          Boolean(data.confirm_warnings)
        ),
        endpoint
      )
    );
  }

  static async eventStatus(req, res) {
    void req;
    const endpoint = 'GET /api/events/status';
    return _guard(res, endpoint, async () =>
      _respond(res, await events.publicStatus(), endpoint)
    );
  }

  static async confirmLineup(req, res) {
    const endpoint = 'POST /api/participant/events/confirm';
    return _guard(res, endpoint, async () =>
      _respond(res, await events.confirmLineup(req.participantUserId), endpoint)
    );
  }

  static async cancelEvent(req, res) {
    const endpoint = 'POST /api/participant/events/cancel';
    const data = bodyOf(req);
    return _guard(res, endpoint, async () =>
      _respond(
        res,
        await events.cancelRegistration(
          req.participantUserId,
          String(data.event_code || '').trim().toUpperCase()
        ),
        endpoint
      )
    );
  }
}
