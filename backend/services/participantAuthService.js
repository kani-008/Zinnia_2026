/**
 * Zinnia 2026 — Phase 4: participant login (doc §4.2).
 */

import '../config/env.js';
import crypto from 'node:crypto';
import * as db from './zin26Db.js';
import * as pending from './pendingRegistration.js';
import { isValidUserId } from './participantService.js';
import { publicView, resolveParticipant, emailIsVerified as _emailIsVerified } from './registrationState.js';
import { RecipientRefused, sendSimpleEmail } from './emailService.js';

const AUTH_SECRET_KEY = process.env.AUTH_SECRET_KEY;
if (!AUTH_SECRET_KEY) {
  throw new Error('CRITICAL SECURITY ERROR: AUTH_SECRET_KEY environment variable is missing!');
}

export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
export const OTP_TTL_SECONDS = 600;
export const OTP_MAX_ATTEMPTS = 5;
export const AUDIENCE = 'participant';

function timingEqualStr(a, b) {
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

export function generateParticipantToken(userId, expiresIn = SESSION_TTL_SECONDS) {
  const exp = Math.floor(Date.now() / 1000) + expiresIn;
  const payload = { sub: userId, aud: AUDIENCE, exp };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', AUTH_SECRET_KEY)
    .update(payloadB64)
    .digest('hex');
  return [`${payloadB64}.${signature}`, exp * 1000];
}

export function decodeParticipantToken(token) {
  if (!token || token.split('.').length !== 2) {
    return [false, {}, 'Malformed token.'];
  }

  const [payloadB64, signature] = token.split('.');
  const expected = crypto
    .createHmac('sha256', AUTH_SECRET_KEY)
    .update(payloadB64)
    .digest('hex');
  if (!timingEqualStr(signature, expected)) {
    return [false, {}, 'Invalid token signature.'];
  }

  let payload;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return [false, {}, 'Unreadable token payload.'];
  }

  if (payload.aud !== AUDIENCE) {
    return [false, {}, 'Token is not a participant session.'];
  }
  if (Number.parseInt(payload.exp || 0, 10) < Math.floor(Date.now() / 1000)) {
    return [false, {}, 'Session expired. Please log in again.'];
  }

  return [true, payload, ''];
}

function hashOtp(userId, otp) {
  return crypto
    .createHash('sha256')
    .update(`${userId}:${otp}:${AUTH_SECRET_KEY}`)
    .digest('hex');
}

function maskEmail(email) {
  if (!email.includes('@')) return '';
  const idx = email.indexOf('@');
  const local = email.slice(0, idx);
  const domain = email.slice(idx + 1);
  const shown = local.length > 2 ? local.slice(0, 2) : local.slice(0, 1);
  const stars = '*'.repeat(Math.max(local.length - shown.length, 1));
  return `${shown}${stars}@${domain}`;
}

async function sendOtpEmail(participant, otp) {
  try {
    return await sendSimpleEmail(
      participant.email,
      `Your Zinnia 2026 login code: ${otp}`,
      `<p>Hi ${participant.name || ''},</p><p>Your login code is <strong style='font-size:22px;letter-spacing:3px'>` +
        `${otp}</strong></p><p>It expires in ` +
        `${Math.floor(OTP_TTL_SECONDS / 60)} minutes. If you did not ask for it, you can ignore this email.</p>`
    );
  } catch (e) {
    console.log(
      `[participant_auth] OTP email not sent for ${participant.user_id}: ${e?.name || 'Error'}: ${e?.message || e}`
    );
    if ((process.env.ALLOW_EMAIL_SIMULATION || 'false').toLowerCase() === 'true') {
      console.log(`[participant_auth] SIMULATED OTP for ${participant.user_id}: ${otp}`);
    }
    return false;
  }
}

const _authOverrides = {};

export function __setAuthOverrides(overrides = {}) {
  Object.assign(_authOverrides, overrides);
}

export function __resetAuthOverrides() {
  for (const k of Object.keys(_authOverrides)) {
    delete _authOverrides[k];
  }
}

export async function emailIsVerified(userId) {
  return _emailIsVerified(userId);
}

function displayDetails(details) {
  return {
    name: details.name || '',
    email: details.email || '',
    college: details.college || '',
  };
}

export async function sendPendingOtpEmail(details, otp) {
  if (_authOverrides.sendPendingOtpEmail) {
    return _authOverrides.sendPendingOtpEmail(details, otp);
  }
  try {
    return await sendSimpleEmail(
      String(details.email || ''),
      `Your Zinnia 2026 registration code: ${otp}`,
      `<p>Hi ${details.name || ''},</p>` +
        `<p>Your registration code is <strong style='font-size:22px;letter-spacing:3px'>` +
        `${otp}</strong></p>` +
        '<p>Enter it on the confirmation screen to complete your registration. ' +
        'It expires in 10 minutes. Your registration is not created until you enter it.</p>'
    );
  } catch (e) {
    if (e instanceof RecipientRefused) throw e;
    console.log(
      `[participant_auth] pending OTP email not sent: ${e?.name || 'Error'}: ${e?.message || e}`
    );
    if ((process.env.ALLOW_EMAIL_SIMULATION || 'false').toLowerCase() === 'true') {
      console.log(`[participant_auth] SIMULATED pending OTP: ${otp}`);
    }
    return false;
  }
}

export async function requestOtp(
  userId = '',
  { registration_id = '', payee_tickets = null } = {}
) {
  if (pending.isPendingToken(registration_id)) {
    const [payload, reason] = pending.openToken(registration_id, {
      grace: pending.RESEND_GRACE_SECONDS,
    });
    if (!payload) {
      return {
        success: false,
        error_code: reason === 'EXPIRED' ? 'PENDING_EXPIRED' : 'NOT_FOUND',
        message:
          reason === 'EXPIRED'
            ? 'This registration attempt is too old to resume. Fill the form again.'
            : 'No registration found for that.',
      };
    }

    const details = pending.detailsOf(payload);
    const otp = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    console.log('\n[OTP] ========================================');
    console.log(`[OTP] Pending Registration OTP for ${details.email}: ${otp}`);
    console.log('[OTP] ========================================\n');

    let sent;
    try {
      sent = await sendPendingOtpEmail(details, otp);
    } catch (e) {
      if (e instanceof RecipientRefused) {
        return {
          success: false,
          error_code: 'EMAIL_UNDELIVERABLE',
          field: 'email',
          message: 'That email address does not exist. Use the link below to correct it.',
        };
      }
      throw e;
    }

    return {
      success: true,
      registration_id: pending.mint(details, otp, {
        payee: pending.resolvePayee(String(details.email || ''), payload, payee_tickets),
      }),
      email_hint: String(details.email || '').trim(),
      expires_in: pending.PENDING_TTL_SECONDS,
      email_sent: sent,
      message: 'We emailed you a 6-digit code.',
    };
  }

  let uid = (userId || '').trim().toUpperCase();
  if (uid && !isValidUserId(uid)) {
    return {
      success: false,
      error_code: 'INVALID_USER_ID',
      message: 'That UserID does not look right - check it against your registration email.',
    };
  }
  if (!uid && !registration_id) {
    return { success: false, error_code: 'VALIDATION_ERROR', message: 'Enter your UserID.' };
  }

  const participant = await resolveParticipant({ registration_id, user_id: uid });
  if (!participant) {
    return { success: false, error_code: 'NOT_FOUND', message: 'No registration found for that.' };
  }
  uid = participant.user_id;

  const otp = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  console.log('\n[OTP] ========================================');
  console.log(`[OTP] Login OTP for ${uid} (${participant.email}): ${otp}`);
  console.log('[OTP] ========================================\n');
  const expiresAt = new Date(Date.now() + OTP_TTL_SECONDS * 1000);

  await db.del('login_otps', `user_id=eq.${uid}&consumed_at=is.null`);
  await db.insert('login_otps', {
    user_id: uid,
    otp_hash: hashOtp(uid, otp),
    expires_at: expiresAt.toISOString(),
  });

  const sent = await sendOtpEmail(participant, otp);

  return {
    registration_id: participant.master_qr_token,
    success: true,
    email_hint: maskEmail(participant.email || ''),
    expires_in: OTP_TTL_SECONDS,
    email_sent: sent,
    message: 'We emailed you a 6-digit code.',
  };
}

export async function verifyOtp(userId = '', otp = '', { registration_id = '' } = {}) {
  let uid = (userId || '').trim().toUpperCase();
  const code = (otp || '').trim();
  if (!code || (!uid && !registration_id)) {
    return {
      success: false,
      error_code: 'VALIDATION_ERROR',
      message: 'Identifier and code are required.',
    };
  }

  const resolved = await resolveParticipant({ registration_id, user_id: uid });
  if (!resolved) {
    return { success: false, error_code: 'NOT_FOUND', message: 'No registration found for that.' };
  }
  uid = resolved.user_id;

  const row = await db.selectOne(
    'login_otps',
    `select=*&user_id=eq.${uid}&consumed_at=is.null&order=created_at.desc`
  );
  if (!row) {
    return {
      success: false,
      error_code: 'OTP_NOT_FOUND',
      message: 'No active code. Request a new one.',
    };
  }

  if (row.attempts >= OTP_MAX_ATTEMPTS) {
    await db.del('login_otps', `id=eq.${row.id}`);
    return {
      success: false,
      error_code: 'OTP_LOCKED',
      message: 'Too many wrong attempts. Request a new code.',
    };
  }

  if (new Date() > new Date(row.expires_at)) {
    await db.del('login_otps', `id=eq.${row.id}`);
    return {
      success: false,
      error_code: 'OTP_EXPIRED',
      message: 'That code expired. Request a new one.',
    };
  }

  if (!timingEqualStr(row.otp_hash, hashOtp(uid, code))) {
    await db.update('login_otps', `id=eq.${row.id}`, { attempts: row.attempts + 1 });
    const left = OTP_MAX_ATTEMPTS - (row.attempts + 1);
    return {
      success: false,
      error_code: 'OTP_INVALID',
      message: `Incorrect code. ${left} attempt${left !== 1 ? 's' : ''} left.`,
    };
  }

  await db.update('login_otps', `id=eq.${row.id}`, { consumed_at: new Date().toISOString() });

  const [token, expiresAtMs] = generateParticipantToken(uid);
  return {
    success: true,
    token,
    expires_at: expiresAtMs,
    user: await publicView(resolved, { verified: true }),
  };
}

export async function verifyRegistrationEmail(
  userId = '',
  otp = '',
  { registration_id = '', payee_tickets = null } = {}
) {
  if (pending.isPendingToken(registration_id)) {
    const [payload, reason] = pending.openToken(registration_id);
    if (!payload) {
      return {
        success: false,
        error_code: reason === 'EXPIRED' ? 'PENDING_EXPIRED' : 'NOT_FOUND',
        message:
          reason === 'EXPIRED'
            ? 'That registration attempt expired. Fill the form again to get a new code.'
            : 'We could not read that registration. Fill the form again.',
      };
    }

    if (pending.isVerifiedPayload(payload)) {
      const details = pending.detailsOf(payload);
      const account = pending.payeeFor(payload);
      return {
        success: true,
        registration_id,
        details: displayDetails(details),
        payee_upi_id: account.upi_id || '',
        payee_name: account.payee_name || '',
        payee_bank: account.bank || '',
        payee_phone: account.payee_phone || '',
        message: 'Email already verified. Continue to payment.',
      };
    }

    if (!pending.checkOtp(payload, otp)) {
      return {
        success: false,
        error_code: 'OTP_INVALID',
        message: 'Incorrect code. Check the email again, or resend the code.',
      };
    }

    const details = pending.detailsOf(payload);
    const verifiedToken = pending.mintVerified(details, {
      payee: pending.resolvePayee(String(details.email || ''), payload, payee_tickets),
    });

    const [verifiedPayload] = pending.openToken(verifiedToken);
    const account = pending.payeeFor(verifiedPayload);
    return {
      success: true,
      registration_id: verifiedToken,
      details: displayDetails(details),
      payee_upi_id: account.upi_id || '',
      payee_name: account.payee_name || '',
      payee_bank: account.bank || '',
      payee_phone: account.payee_phone || '',
      payee_ticket: pending.payeeTicket(details.email || '', pending.payeeOf(verifiedPayload)),
      expires_in: pending.VERIFIED_TTL_SECONDS,
      message: 'Email verified. Complete the payment to finish registering.',
    };
  }

  const result = await verifyOtp(userId, otp, { registration_id });
  if (result.success) {
    result.message = 'Email verified. You can proceed to payment.';
  }
  return result;
}
