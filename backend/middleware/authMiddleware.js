/**
 * Zinnia 2026 — Admin Authentication & RBAC Middleware
 */

import '../config/env.js';
import crypto from 'node:crypto';
import { setAdminContext } from '../config/requestContext.js';

const AUTH_SECRET_KEY = process.env.AUTH_SECRET_KEY;
if (!AUTH_SECRET_KEY) {
  throw new Error('CRITICAL SECURITY ERROR: AUTH_SECRET_KEY environment variable is missing!');
}

export const ADMIN_ROLES = new Set([
  'SUPER_ADMIN',
  'TREASURER',
  'GATE_ADMIN',
  'FOOD_ADMIN',
  'EVENT_COORDINATOR',
  'SPOT_DESK',
]);

export const DESK_ONLY_ROLES = new Set(['SPOT_DESK']);

export const SHEET_SYNC_KEY = process.env.SHEET_SYNC_KEY || '';

function timingEqualStr(a, b) {
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

export function generateAdminToken(userData, expiresInSeconds = 86400 * 7) {
  const payload = {
    id: String(userData.id ?? ''),
    username: userData.username ?? '',
    role: userData.role ?? '',
    name: userData.name ?? '',
    allowed_events: userData.allowed_events ?? [],
    exp: Math.floor(Date.now() / 1000) + expiresInSeconds,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', AUTH_SECRET_KEY)
    .update(payloadB64)
    .digest('hex');
  return `${payloadB64}.${signature}`;
}

export function decodeAdminToken(token) {
  if (!token || !token.includes('.')) {
    return [false, {}, 'Malformed token format.'];
  }
  const parts = token.split('.');
  if (parts.length !== 2) {
    return [false, {}, 'Invalid token structure.'];
  }

  const [payloadB64, signature] = parts;
  const expectedSig = crypto
    .createHmac('sha256', AUTH_SECRET_KEY)
    .update(payloadB64)
    .digest('hex');
  if (!timingEqualStr(signature, expectedSig)) {
    return [false, {}, 'Invalid token signature.'];
  }

  try {
    const payloadJson = Buffer.from(payloadB64, 'base64url').toString('utf8');
    const payload = JSON.parse(payloadJson);
    if ((payload.exp ?? 0) < Date.now() / 1000) {
      return [false, {}, 'Session expired. Please sign in again.'];
    }
    return [true, payload, 'Valid'];
  } catch (e) {
    return [false, {}, `Token decode error: ${e?.message || e}`];
  }
}

export function getCurrentAdmin(req) {
  const authHeader = req.get('Authorization') || '';
  let token = '';
  if (authHeader.startsWith('Bearer ')) {
    token = authHeader.slice(7).trim();
  } else if (req.cookies?.admin_token) {
    token = req.cookies.admin_token;
  }

  if (!token) return null;

  const [valid, user] = decodeAdminToken(token);
  if (!valid) return null;

  if (user.aud || !ADMIN_ROLES.has(String(user.role || '').toUpperCase())) {
    return null;
  }
  return user;
}

export function requireSyncKey(req, res, next) {
  const syncKey = process.env.SHEET_SYNC_KEY || SHEET_SYNC_KEY;
  if (!syncKey) {
    return res.status(503).json({
      success: false,
      error_code: 'SYNC_DISABLED',
      message: 'Sheet sync is not configured on this deployment.',
    });
  }

  let supplied = req.get('Authorization') || '';
  if (supplied.slice(0, 7).toLowerCase() === 'bearer ') {
    supplied = supplied.slice(7);
  }
  supplied = supplied.trim();

  if (!supplied || !timingEqualStr(supplied, syncKey)) {
    return res.status(401).json({
      success: false,
      error_code: 'UNAUTHORIZED',
      message: 'Invalid sync key.',
    });
  }

  setAdminContext({
    id: 'sheet-sync',
    username: 'sheet-sync',
    name: 'Google Sheets sync',
    role: 'SHEET_SYNC',
    allowed_events: [],
  });
  return next();
}

export function requireSignedIn(req, res, next) {
  const admin = getCurrentAdmin(req);
  if (!admin) {
    return res.status(401).json({
      success: false,
      error_code: 'UNAUTHORIZED',
      message: 'Authentication required. Please sign in.',
    });
  }
  setAdminContext(admin);
  return next();
}

export function requireAuth(req, res, next) {
  const admin = getCurrentAdmin(req);
  if (!admin) {
    return res.status(401).json({
      success: false,
      error_code: 'UNAUTHORIZED',
      message: 'Authentication required. Please sign in.',
    });
  }
  if (DESK_ONLY_ROLES.has(String(admin.role || '').toUpperCase())) {
    return res.status(403).json({
      success: false,
      error_code: 'FORBIDDEN',
      message: 'This login is for the on-spot desk only.',
    });
  }
  setAdminContext(admin);
  return next();
}

export function requireRole(...allowedRoles) {
  const allowedUpper = allowedRoles.map((r) => String(r).toUpperCase());
  return (req, res, next) => {
    const admin = getCurrentAdmin(req);
    if (!admin) {
      return res.status(401).json({
        success: false,
        error_code: 'UNAUTHORIZED',
        message: 'Authentication required.',
      });
    }

    const userRole = String(admin.role || '').toUpperCase();
    if (userRole !== 'SUPER_ADMIN' && !allowedUpper.includes(userRole)) {
      return res.status(403).json({
        success: false,
        error_code: 'FORBIDDEN',
        message: `Access denied. Required role: ${allowedRoles.join(', ')} (current: ${userRole}).`,
      });
    }

    setAdminContext(admin);
    return next();
  };
}
