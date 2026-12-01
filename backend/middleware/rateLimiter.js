/**
 * Rate Limiting Middleware for Express Backend.
 */

import '../config/env.js';
import { getClientIp } from '../config/requestContext.js';

export const RATE_LIMIT_PER_MINUTE = Number.parseInt(
  process.env.RATE_LIMIT_PER_MINUTE || '60',
  10
);

export const requestHistory = new Map();
export const ipRequestHistory = requestHistory;

export function rateLimit(limit = RATE_LIMIT_PER_MINUTE, endpointName = '') {
  return (req, res, next) => {
    const bucket = endpointName || `${req.method}:${req.route?.path || req.baseUrl + req.path}`;
    const key = `${getClientIp(req)}::${bucket}`;
    const nowSec = Date.now() / 1000;

    const history = (requestHistory.get(key) || []).filter((t) => nowSec - t < 60);
    if (history.length >= limit) {
      const oldest = Math.min(...history);
      const retryAfter = Math.max(1, Math.floor(60 - (nowSec - oldest)));
      requestHistory.set(key, history);
      res.set('Retry-After', String(retryAfter));
      return res.status(429).json({
        success: false,
        error_code: 'RATE_LIMITED',
        message: `Too many attempts. Please wait ${retryAfter} seconds and try again.`,
        retry_after: retryAfter,
      });
    }

    history.push(nowSec);
    requestHistory.set(key, history);
    return next();
  };
}
