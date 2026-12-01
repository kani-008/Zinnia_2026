/**
 * Zinnia 2026 — Phase 4: participant session guard.
 */

import { decodeParticipantToken } from '../services/participantAuthService.js';
import { getRequestContext } from '../config/requestContext.js';

export function requireParticipant(req, res, next) {
  const header = req.get('Authorization') || '';
  if (!header.startsWith('Bearer ')) {
    return res.status(401).json({
      success: false,
      error_code: 'UNAUTHENTICATED',
      message: 'Log in to continue.',
    });
  }

  const [ok, payload, error] = decodeParticipantToken(header.slice(7).trim());
  if (!ok) {
    return res.status(401).json({
      success: false,
      error_code: 'UNAUTHENTICATED',
      message: error,
    });
  }

  req.participantUserId = payload.sub;
  const ctx = getRequestContext();
  if (ctx) ctx.participantUserId = payload.sub;
  return next();
}
