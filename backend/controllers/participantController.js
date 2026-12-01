/**
 * Zinnia 2026 — Phase 3: participant registration controller.
 */

import * as participantService from '../services/participantService.js';
import { Zin26Error } from '../services/zin26Db.js';

const _STATUS = {
  VALIDATION_ERROR: 422,
  INVALID_USER_ID: 422,
  DUPLICATE_EMAIL: 409,
  DUPLICATE_UTR: 409,
  NOT_FOUND: 404,
  EMAIL_NOT_VERIFIED: 403,
  NO_PAYMENT: 409,
  SCREENSHOT_REQUIRED: 422,
  STORAGE_ERROR: 502,
};

export function _respond(res, result, endpoint) {
  const status = result.success ? 200 : _STATUS[result.error_code] || 400;
  console.log(`[Backend API] ${endpoint} -> HTTP ${status} | ${result.error_code || 'OK'}`);
  return res.status(status).json(result);
}

export async function _guard(res, endpoint, fn) {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof Zin26Error) {
      console.log(`[Backend API Error] ${endpoint} -> HTTP ${e.status} | ${e.code}: ${e.message}`);
      return res.status(e.status).json({
        success: false,
        error_code: e.code,
        message: e.message,
      });
    }
    if (
      e?.name === 'AbortError' ||
      e?.name === 'TimeoutError' ||
      e?.name === 'TypeError' ||
      e?.cause?.code === 'ENOTFOUND' ||
      e?.cause?.code === 'ECONNREFUSED' ||
      e?.cause?.code === 'ETIMEDOUT'
    ) {
      console.log(
        `[Backend API Error] ${endpoint} -> HTTP 503 | DB_UNREACHABLE: ${e?.name || 'Error'}: ${e?.message || e}`
      );
      return res.status(503).json({
        success: false,
        error_code: 'DB_UNREACHABLE',
        message:
          'Could not reach the registration database. Check your internet ' +
          'connection and try again in a moment.',
      });
    }
    console.log(
      `[Backend API Error] ${endpoint} -> HTTP 500 | ${e?.name || 'Error'}: ${e?.message || e}`
    );
    return res.status(500).json({
      success: false,
      error_code: 'SERVER_ERROR',
      message: 'Server error processing the request.',
    });
  }
}

export class ParticipantController {
  static async register(req, res) {
    const endpoint = 'POST /api/participant/register';
    const data = req.body && typeof req.body === 'object' ? req.body : {};
    if (!data || Array.isArray(data) || Object.keys(data).length === 0) {
      return res.status(400).json({
        success: false,
        error_code: 'INVALID_BODY',
        message: 'Invalid JSON body.',
      });
    }
    return _guard(res, endpoint, async () =>
      _respond(res, await participantService.registerParticipant(data), endpoint)
    );
  }

  static async submitPayment(req, res) {
    const endpoint = 'POST /api/participant/payment/submit';
    const screenshot = req.file || null;
    const data = req.body && typeof req.body === 'object' ? req.body : {};
    if (!data || Array.isArray(data) || (Object.keys(data).length === 0 && !screenshot)) {
      return res.status(400).json({
        success: false,
        error_code: 'INVALID_BODY',
        message: 'Invalid request body.',
      });
    }
    return _guard(res, endpoint, async () =>
      _respond(res, await participantService.submitPayment(data, screenshot), endpoint)
    );
  }

  static async paymentProof(req, res) {
    const endpoint = 'GET /api/participant/payment/proof';
    return _guard(res, endpoint, async () =>
      _respond(
        res,
        await participantService.paymentProofUrl({
          user_id: String(req.query.user_id || ''),
          registration_id: String(req.query.registration_id ?? req.query.rid ?? ''),
        }),
        endpoint
      )
    );
  }

  static async removePaymentProof(req, res) {
    const endpoint = 'POST /api/participant/payment/proof/remove';
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    return _guard(res, endpoint, async () =>
      _respond(
        res,
        await participantService.removePaymentProof({
          user_id: String(body.user_id || ''),
          registration_id: String(body.registration_id ?? body.rid ?? ''),
        }),
        endpoint
      )
    );
  }

  static async paymentStatus(req, res) {
    const endpoint = 'GET /api/participant/payment/status';
    return _guard(res, endpoint, async () =>
      _respond(
        res,
        await participantService.paymentStatus({
          user_id: String(req.query.user_id || ''),
          registration_id: String(req.query.registration_id ?? req.query.rid ?? ''),
        }),
        endpoint
      )
    );
  }
}
