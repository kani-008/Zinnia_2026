/**
 * Zinnia 2026 — Phase 3: participant registration + payment (doc §4.1).
 */

import '../config/env.js';
import crypto from 'node:crypto';
import * as db from './zin26Db.js';
import { Zin26Error } from './zin26Db.js';
import * as rules from './rulesEngine.js';
import * as pending from './pendingRegistration.js';
import * as leadsSheet from './leadsSheet.js';
import * as drive from './driveStorage.js';
import * as proofReference from './proofReference.js';
import {
  emailIsVerified,
  latestPayment,
  paymentView,
  publicView,
  resolveParticipant,
} from './registrationState.js';
import {
  APP_BASE_URL,
  RecipientRefused,
  sendMasterQrEmail,
  sendRegistrationCompleteEmail,
  sendSimpleEmail,
} from './emailService.js';

export const REGISTRATION_FEE = Number.parseInt(process.env.REGISTRATION_FEE_PER_HEAD || '250', 10);

export const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[a-zA-Z]{2,}$/;
export const PHONE_RE = /^[0-9]{10}$/;

export const USER_ID_PREFIX = 'ZIN26';
export const FOOD_PREFERENCES = ['VEG', 'NON_VEG'];

export function _checkDigit(digits) {
  let total = 0;
  const rev = String(digits).split('').reverse();
  for (let i = 0; i < rev.length; i += 1) {
    let n = Number.parseInt(rev[i], 10);
    if (i % 2 === 0) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    total += n;
  }
  return (10 - (total % 10)) % 10;
}

export function buildUserId(serial) {
  const body = String(serial).padStart(3, '0');
  return `${USER_ID_PREFIX}-${body}${_checkDigit(body)}`;
}

export function isValidUserId(userId) {
  if (!userId) return false;
  const m = new RegExp(`^${USER_ID_PREFIX}-(\\d{3,})(\\d)$`).exec(
    String(userId).trim().toUpperCase()
  );
  if (!m) return false;
  return _checkDigit(m[1]) === Number.parseInt(m[2], 10);
}

const _participantOverrides = {};

export function __setParticipantOverrides(overrides = {}) {
  Object.assign(_participantOverrides, overrides);
}

export function __resetParticipantOverrides() {
  for (const k of Object.keys(_participantOverrides)) {
    delete _participantOverrides[k];
  }
}

export async function _nextUserId() {
  if (_participantOverrides._nextUserId) {
    return _participantOverrides._nextUserId();
  }
  const r = await db.httpRequest(`${db.SUPABASE_URL}/rest/v1/rpc/next_participant_serial`, {
    method: 'POST',
    headers: db.writeHeaders('return=representation'),
    body: JSON.stringify({}),
  });
  if (r.status !== 200 && r.status !== 201) {
    throw new Zin26Error(
      `could not allocate a UserID - is migration 011 applied? HTTP ${r.status} ${r.text.slice(0, 200)}`
    );
  }
  let serial = r.json();
  if (Array.isArray(serial)) serial = serial.length > 0 ? serial[0] : null;
  if (serial && typeof serial === 'object') {
    const vals = Object.values(serial);
    serial = vals.length > 0 ? vals[0] : null;
  }
  if (serial === null || serial === undefined) {
    throw new Zin26Error('sequence returned no value');
  }
  return buildUserId(Number.parseInt(serial, 10));
}

export function _validateDetails(data) {
  const required = {
    name: 'Name is required.',
    college: 'College is required.',
    department: 'Department is required.',
    year: 'Year of study is required.',
    email: 'Email is required.',
    phone: 'Phone number is required.',
  };
  for (const [field, msg] of Object.entries(required)) {
    if (!String(data[field] ?? '').trim()) {
      return { success: false, error_code: 'VALIDATION_ERROR', field, message: msg };
    }
  }

  const email = String(data.email).trim().toLowerCase();
  if (!EMAIL_RE.test(email)) {
    return {
      success: false,
      error_code: 'VALIDATION_ERROR',
      field: 'email',
      message: 'Enter a valid email address.',
    };
  }

  const phone = String(data.phone).replace(/\D/g, '');
  if (!PHONE_RE.test(phone)) {
    return {
      success: false,
      error_code: 'VALIDATION_ERROR',
      field: 'phone',
      message: 'Enter a valid 10-digit phone number.',
    };
  }

  const food = String(data.food_preference ?? 'VEG').trim().toUpperCase();
  if (!FOOD_PREFERENCES.includes(food)) {
    return {
      success: false,
      error_code: 'VALIDATION_ERROR',
      field: 'food_preference',
      message: 'Choose Veg or Non-Veg.',
    };
  }
  return null;
}

function websiteClosesAt() {
  return new Date(rules._CLOSES_DEFAULT);
}

function maskEmailForPending(email) {
  return (email || '').trim();
}

export async function registerParticipant(data) {
  const { sendPendingOtpEmail } = await import('./participantAuthService.js');
  const now = _participantOverrides.nowFn ? _participantOverrides.nowFn() : new Date();

  if (now > websiteClosesAt()) {
    return {
      success: false,
      error_code: 'REGISTRATION_CLOSED',
      message:
        'Online registration closed at 7:30 PM on 23 September. ' +
        'You can still join at the on-spot desk on the day.',
    };
  }

  const invalid = _validateDetails(data);
  if (invalid) return invalid;

  const email = String(data.email).trim().toLowerCase();
  const phone = String(data.phone).replace(/\D/g, '');

  const existing = await db.selectOne(
    'participants',
    `select=user_id,email&email=eq.${db.enc(email)}`
  );
  if (existing) {
    return {
      success: false,
      error_code: 'DUPLICATE_EMAIL',
      field: 'email',
      message:
        'This email is already registered. Log in with the UserID from your ' +
        'registration email to see your status.',
    };
  }

  const details = {
    name: String(data.name).trim(),
    email,
    phone,
    college: String(data.college).trim(),
    department: String(data.department).trim(),
    year: String(data.year).trim(),
    food_preference: String(data.food_preference ?? 'VEG').trim().toUpperCase(),
  };

  const otp = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  console.log('\n[OTP] ========================================');
  console.log(`[OTP] Registration OTP for ${email}: ${otp}`);
  console.log('[OTP] ========================================\n');

  const token = pending.mint(details, otp, {
    payee: pending.resolvePayee(email, null, data.payee_tickets),
  });

  const lead = leadsSheet.capture(details);
  let sent;
  try {
    try {
      sent = await sendPendingOtpEmail(details, otp);
    } catch (e) {
      if (e instanceof RecipientRefused) {
        return {
          success: false,
          error_code: 'EMAIL_UNDELIVERABLE',
          field: 'email',
          message: 'That email address does not exist - check it for typos.',
        };
      }
      throw e;
    }
  } finally {
    await leadsSheet.finish(lead);
  }

  return {
    success: true,
    registration_id: token,
    email_hint: maskEmailForPending(email),
    email_sent: sent,
    expected_amount: REGISTRATION_FEE,
    expires_in: pending.PENDING_TTL_SECONDS,
    message: 'We have sent a 6-digit code to your email. Enter it to complete your registration.',
  };
}

export async function promotePending(details, { payee_upi = '' } = {}) {
  const email = String(details.email || '').trim().toLowerCase();

  const existing = await db.selectOne(
    'participants',
    `select=user_id,email,payment_status&email=eq.${db.enc(email)}`
  );
  if (existing) {
    const payment = await db.selectOne(
      'payments',
      `select=id,txn_ref,status&user_id=eq.${existing.user_id}&order=created_at.desc`
    );
    const approved =
      String(existing.payment_status || '').toUpperCase() === 'APPROVED' ||
      String(payment?.status || '').toUpperCase() === 'APPROVED';
    if (!approved && (!payment || !payment.txn_ref)) {
      return { success: true, participant: existing };
    }
    return {
      success: false,
      error_code: 'DUPLICATE_EMAIL',
      field: 'email',
      message: 'This email is already registered. Log in with your UserID instead.',
    };
  }

  const userId = await _nextUserId();
  let rows;
  try {
    rows = await db.insert('participants', {
      user_id: userId,
      name: String(details.name || '').trim(),
      email,
      phone: String(details.phone || '').replace(/\D/g, ''),
      college: String(details.college || '').trim(),
      department: String(details.department || '').trim(),
      year: String(details.year || '').trim(),
      food_preference: String(details.food_preference || 'VEG').trim().toUpperCase(),
      payment_status: 'PENDING',
    });
  } catch (e) {
    if (e instanceof Zin26Error && e.code === 'DUPLICATE') {
      return {
        success: false,
        error_code: 'DUPLICATE_EMAIL',
        field: 'email',
        message: 'This email is already registered.',
      };
    }
    throw e;
  }

  const participant = rows?.[0] || {};
  await db.insert('payments', {
    user_id: userId,
    amount: REGISTRATION_FEE,
    status: 'PENDING',
    ...(payee_upi ? { payee_upi } : {}),
  });

  return { success: true, participant };
}

function screenshotName(file) {
  return file?.originalname || file?.filename || '';
}

function screenshotBuffer(file) {
  if (!file) return null;
  if (Buffer.isBuffer(file.buffer)) return file.buffer;
  if (typeof file.read === 'function') return file.read();
  return null;
}

function formatUtcCompactStamp(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`
  );
}

export async function submitPayment(data, screenshot = null) {
  let userId = String(data.user_id ?? '').trim().toUpperCase();
  const registrationId = String(data.registration_id ?? '').trim();
  const utr = String(data.utr_number ?? '').trim();
  const submittedAmount = data.submitted_amount ?? REGISTRATION_FEE;

  let pendingDetails = null;
  let pendingPayeeUpi = '';

  if (pending.isPendingToken(registrationId)) {
    const [payload, reason] = pending.openToken(registrationId);
    if (!payload || !pending.isVerifiedPayload(payload)) {
      return {
        success: false,
        error_code: reason === 'EXPIRED' ? 'PENDING_EXPIRED' : 'NOT_FOUND',
        message:
          reason === 'EXPIRED'
            ? 'This registration attempt expired before payment was submitted. Fill the form again.'
            : 'Registration not found.',
      };
    }

    if (!/^\d{12}$/.test(utr || '')) {
      return {
        success: false,
        error_code: 'VALIDATION_ERROR',
        field: 'utr_number',
        message: 'The transaction number is 12 digits, numbers only.',
      };
    }

    if (!screenshot || !screenshotName(screenshot)) {
      return {
        success: false,
        error_code: 'VALIDATION_ERROR',
        field: 'screenshot',
        message: 'Attach the payment screenshot - the treasurer verifies against it.',
      };
    }

    pendingDetails = pending.detailsOf(payload);
    pendingPayeeUpi = pending.payeeFor(payload).upi_id || '';
  }

  if (pendingDetails === null) {
    if (registrationId && !userId) {
      const resolved = await resolveParticipant({ registration_id: registrationId });
      if (!resolved) {
        return { success: false, error_code: 'NOT_FOUND', message: 'Registration not found.' };
      }
      userId = resolved.user_id;
    }

    if (!userId) {
      return {
        success: false,
        error_code: 'VALIDATION_ERROR',
        message: 'Registration reference is required.',
      };
    }
    if (!isValidUserId(userId)) {
      return {
        success: false,
        error_code: 'INVALID_USER_ID',
        message: 'That UserID does not look right - check it against your registration email.',
      };
    }
  }

  if (!/^\d{12}$/.test(utr || '')) {
    return {
      success: false,
      error_code: 'VALIDATION_ERROR',
      field: 'utr_number',
      message: 'The transaction number is 12 digits, numbers only.',
    };
  }

  const dupPayment = await db.selectOne(
    'payments',
    `select=id,user_id,txn_ref&txn_ref=eq.${db.enc(utr)}`
  );
  if (dupPayment && (!userId || dupPayment.user_id !== userId)) {
    return {
      success: false,
      error_code: 'DUPLICATE_UTR',
      field: 'utr_number',
      message:
        'This transaction reference / UTR has already been submitted. Each payment proof must be unique.',
    };
  }

  let proofBytes = null;
  let proofMime = null;
  if (screenshot && screenshotName(screenshot)) {
    proofMime = (screenshot.mimetype || '').toLowerCase();
    if (!(proofMime in db.PROOF_MIME_EXT)) {
      return {
        success: false,
        error_code: 'VALIDATION_ERROR',
        field: 'screenshot',
        message: 'Upload the payment screenshot as a JPG, PNG or WEBP image.',
      };
    }
    proofBytes = screenshotBuffer(screenshot);
    if (proofBytes && proofBytes.length > db.PROOF_MAX_BYTES) {
      return {
        success: false,
        error_code: 'VALIDATION_ERROR',
        field: 'screenshot',
        message: 'The screenshot is larger than 5 MB - crop it or export it smaller.',
      };
    }
    if (!proofBytes || proofBytes.length === 0) {
      proofBytes = null;
    }
  }

  if (pendingDetails !== null) {
    const _promote = _participantOverrides.promotePending || promotePending;
    const created = await _promote(pendingDetails, { payee_upi: pendingPayeeUpi });
    if (!created.success) return created;
    userId = created.participant.user_id;

    const nowIso = new Date().toISOString();
    const consumed = await db.selectOne(
      'login_otps',
      `select=id&user_id=eq.${userId}&consumed_at=not.is.null`
    );
    if (!consumed) {
      await db.insert('login_otps', {
        user_id: userId,
        otp_hash: 'promoted-at-payment',
        expires_at: nowIso,
        consumed_at: nowIso,
      });
    }
  }

  let participant = await db.selectOne('participants', `select=*&user_id=eq.${userId}`);
  if (!participant) {
    return {
      success: false,
      error_code: 'NOT_FOUND',
      message: 'No participant with that UserID.',
    };
  }

  if (!(await emailIsVerified(userId))) {
    return {
      success: false,
      error_code: 'EMAIL_NOT_VERIFIED',
      message: 'Verify your email first - we sent a code to the address you registered with.',
    };
  }

  let payment = await db.selectOne(
    'payments',
    `select=*&user_id=eq.${userId}&order=created_at.desc`
  );

  if (
    String(payment?.status || '').toUpperCase() === 'APPROVED' ||
    String(participant.payment_status || '').toUpperCase() === 'APPROVED'
  ) {
    return {
      success: false,
      error_code: 'ALREADY_APPROVED',
      message: 'This registration is already paid and confirmed - there is nothing to submit.',
    };
  }

  if (
    pendingDetails !== null &&
    payment &&
    pendingPayeeUpi &&
    !payment.txn_ref &&
    (payment.payee_upi || '') !== pendingPayeeUpi
  ) {
    await db.update('payments', `id=eq.${payment.id}`, { payee_upi: pendingPayeeUpi });
    payment.payee_upi = pendingPayeeUpi;
  }

  if (!payment) {
    const inserted = await db.insert('payments', {
      user_id: userId,
      amount: REGISTRATION_FEE,
      status: 'PENDING',
      ...(pendingPayeeUpi ? { payee_upi: pendingPayeeUpi } : {}),
    });
    payment = inserted?.[0] || {};
  }

  if (proofBytes === null && !payment.screenshot_url) {
    return {
      success: false,
      error_code: 'SCREENSHOT_REQUIRED',
      field: 'screenshot',
      message: 'Attach a screenshot of the payment - the treasurer verifies against it.',
    };
  }

  const updatePayload = {
    txn_ref: utr,
    amount: submittedAmount,
    status: 'PENDING',
    reject_reason: null,
  };
  if (proofBytes !== null && proofMime) {
    const stamp = formatUtcCompactStamp();
    const ext = db.PROOF_MIME_EXT[proofMime];

    let stored = '';
    if (drive.isConfigured()) {
      try {
        stored = await drive.uploadBytes(proofBytes, proofMime, `${userId}_${stamp}.${ext}`);
      } catch (e) {
        console.log(
          `[payment] Drive upload failed for ${userId}, falling back to Supabase: ${e?.name || 'Error'}: ${e?.message || e}`
        );
      }
    }

    updatePayload.screenshot_url =
      stored || (await db.uploadFile(`${userId}/${stamp}.${ext}`, proofBytes, proofMime));
  }

  try {
    await db.update('payments', `id=eq.${payment.id}`, updatePayload);
  } catch (e) {
    if (e instanceof Zin26Error && String(e.message).includes('uq_payments_txn_ref')) {
      return {
        success: false,
        error_code: 'DUPLICATE_UTR',
        field: 'utr_number',
        message:
          'This transaction reference / UTR has already been submitted. Each payment proof must be unique.',
      };
    }
    throw e;
  }

  await db.update('participants', `user_id=eq.${userId}`, { payment_status: 'PENDING' });

  const emailSent = await _sendRegistrationComplete(participant);
  const fresh = await latestPayment(userId);
  participant = (await resolveParticipant({ user_id: userId })) || participant;

  let session = {};
  if (pendingDetails !== null) {
    const { generateParticipantToken } = await import('./participantAuthService.js');
    const [token, expiresAtMs] = generateParticipantToken(userId);
    session = { token, expires_at: expiresAtMs };
  }

  return {
    success: true,
    ...(await publicView(participant, { payment: fresh, verified: true })),
    ...session,
    payment: paymentView(fresh),
    email_sent: emailSent,
    message:
      "You're registered! All events are open — pick yours from the dashboard now. " +
      'Your master QR and the WhatsApp group link arrive once the treasurer ' +
      'confirms the payment.',
  };
}

async function ownPayment({ user_id = '', registration_id = '' } = {}) {
  const participant = await resolveParticipant({ registration_id, user_id });
  if (!participant) return null;
  return db.selectOne(
    'payments',
    `select=id,user_id,status,screenshot_url&user_id=eq.${participant.user_id}&order=created_at.desc`
  );
}

export async function paymentProofUrl({ user_id = '', registration_id = '' } = {}) {
  const payment = await ownPayment({ user_id, registration_id });
  if (payment === null) {
    return { success: false, error_code: 'NOT_FOUND', message: 'Registration not found.' };
  }
  const stored = payment.screenshot_url;
  if (!stored) {
    return { success: false, error_code: 'NO_SCREENSHOT', message: 'No screenshot on file.' };
  }
  return proofReference.resolve(stored);
}

export async function removePaymentProof({ user_id = '', registration_id = '' } = {}) {
  const payment = await ownPayment({ user_id, registration_id });
  if (payment === null) {
    return { success: false, error_code: 'NOT_FOUND', message: 'Registration not found.' };
  }
  const stored = payment.screenshot_url;
  if (!stored) {
    return { success: false, error_code: 'NO_SCREENSHOT', message: 'No screenshot on file.' };
  }
  if (String(payment.status || '').toUpperCase() === 'APPROVED') {
    return {
      success: false,
      error_code: 'ALREADY_APPROVED',
      message: 'This payment is already verified - the screenshot cannot be removed.',
    };
  }

  await db.update('payments', `id=eq.${payment.id}`, { screenshot_url: null });
  if (drive.isDriveRef(stored)) {
    try {
      await drive.deleteFile(drive.fileIdOf(stored));
    } catch (e) {
      console.log(
        `[payment] proof reference cleared but Drive delete failed: ${e?.name || 'Error'}: ${e?.message || e}`
      );
    }
  }

  return {
    success: true,
    message: 'Screenshot removed. Upload a new one before submitting.',
  };
}

export async function paymentStatus({ user_id = '', registration_id = '' } = {}) {
  if (!user_id && !registration_id) {
    return {
      success: false,
      error_code: 'VALIDATION_ERROR',
      message: 'Registration reference is required.',
    };
  }

  if (pending.isPendingToken(registration_id)) {
    const [payload, reason] = pending.openToken(registration_id);
    if (!payload || !pending.isVerifiedPayload(payload)) {
      return {
        success: false,
        error_code: reason === 'EXPIRED' ? 'PENDING_EXPIRED' : 'NOT_FOUND',
        message:
          reason === 'EXPIRED'
            ? 'This registration attempt expired before payment. Fill the form again.'
            : 'Registration not found.',
      };
    }

    const d = pending.detailsOf(payload);
    const acct = pending.payeeFor(payload);
    return {
      success: true,
      registration_id,
      name: d.name || '',
      email: d.email || '',
      email_verified: true,
      payment_submitted: false,
      payment_verified: false,
      registration_status: 'OTP_VERIFIED',
      user_id: null,
      payment: null,
      expected_amount: REGISTRATION_FEE,
      payee_upi_id: acct.upi_id || '',
      payee_name: acct.payee_name || '',
      payee_bank: acct.bank || '',
      payee_phone: acct.payee_phone || '',
    };
  }

  const participant = await resolveParticipant({ registration_id, user_id });
  if (!participant) {
    return { success: false, error_code: 'NOT_FOUND', message: 'Registration not found.' };
  }

  const payment = await latestPayment(participant.user_id);
  const verified = await emailIsVerified(participant.user_id);
  const acct = pending.payeeByUpi(payment?.payee_upi || '');

  return {
    success: true,
    ...(await publicView(participant, { payment, verified })),
    payment: paymentView(payment),
    expected_amount: REGISTRATION_FEE,
    payee_upi_id: acct.upi_id || '',
    payee_name: acct.payee_name || '',
    payee_bank: acct.bank || '',
    payee_phone: acct.payee_phone || '',
  };
}

async function _sendRegistrationComplete(participant) {
  try {
    return Boolean(await sendRegistrationCompleteEmail(participant));
  } catch (e) {
    console.log(
      `[participant_service] registration-complete email failed for ${participant?.user_id}: ${e?.name || 'Error'}: ${e?.message || e}`
    );
    return false;
  }
}

export async function treasurerReviewPayment({
  user_id = '',
  registration_id = '',
  payment_id = '',
  action = 'APPROVE',
  reason = '',
  admin_name = 'Treasurer',
  admin_id = '',
} = {}) {
  void admin_name;
  const act = (action || '').trim().toUpperCase();
  if (!['APPROVE', 'VERIFY', 'REJECT', 'BYPASS'].includes(act)) {
    return {
      success: false,
      error_code: 'VALIDATION_ERROR',
      message: 'action must be APPROVE, REJECT or BYPASS.',
    };
  }

  const bypass = act === 'BYPASS';
  const approve = bypass || act === 'APPROVE' || act === 'VERIFY';

  if (bypass && !(reason || '').trim()) {
    return {
      success: false,
      error_code: 'REASON_REQUIRED',
      field: 'reason',
      message:
        'Say how this payment was received - it is the only record that it was not bank-verified.',
    };
  }

  let payment = null;
  let uid = user_id;
  if (payment_id) {
    payment = await db.selectOne('payments', `select=*&id=eq.${payment_id}`);
    if (!payment) {
      return { success: false, error_code: 'NOT_FOUND', message: 'Payment not found.' };
    }
    uid = payment.user_id;
  }

  const participant = await resolveParticipant({ registration_id, user_id: uid });
  if (!participant) {
    return { success: false, error_code: 'NOT_FOUND', message: 'Registration not found.' };
  }
  uid = participant.user_id;
  payment = payment || (await latestPayment(uid));

  if (!payment && bypass) {
    const inserted = await db.insert('payments', {
      user_id: uid,
      amount: REGISTRATION_FEE,
      status: 'PENDING',
    });
    payment = inserted?.[0] || {};
  }

  if (!payment || (!payment.txn_ref && !bypass)) {
    return {
      success: false,
      error_code: 'NO_PAYMENT',
      message: 'This participant has not submitted a payment reference yet.',
    };
  }

  const already = (participant.payment_status || '').toUpperCase();
  const nowIso = new Date().toISOString();

  if (approve) {
    if (already === 'APPROVED') {
      return {
        success: true,
        already_approved: true,
        ...(await publicView(participant, { payment, verified: true })),
        message: 'Already approved - nothing changed.',
      };
    }

    const approval = { status: 'APPROVED', approved_at: nowIso, reject_reason: null };
    if (/^[0-9a-fA-F-]{36}$/.test((admin_id || '').trim())) {
      approval.approved_by = admin_id.trim();
    }
    if (bypass) {
      let note = (reason || '').trim();
      if (note.toUpperCase().startsWith('ON-SPOT |')) {
        note = `Bypass: ${note}`;
      }
      approval.approval_note = note.slice(0, 500);
    }

    await db.update('payments', `id=eq.${payment.id}`, approval);
    await db.update('participants', `user_id=eq.${uid}`, { payment_status: 'APPROVED' });
    participant.payment_status = 'APPROVED';

    let emailSent = false;
    try {
      const mailRes = await sendMasterQrEmail(participant);
      emailSent = Boolean(mailRes?.success);
    } catch (e) {
      console.log(
        `[participant_service] confirmation email failed for ${uid}: ${e?.name || 'Error'}: ${e?.message || e}`
      );
    }

    return {
      success: true,
      ...(await publicView(participant, {
        payment: { ...payment, status: 'APPROVED' },
        verified: await emailIsVerified(uid),
      })),
      email_sent: emailSent,
      bypassed: bypass,
      message: bypass
        ? `Bypassed. Registration ${uid} is confirmed without a bank check, marked on the record, and the participant has been emailed.`
        : `Payment approved. Registration ${uid} confirmed and the participant has been emailed.`,
    };
  }

  const rejectReason =
    (reason || '').trim() || 'The transaction reference could not be matched to a received payment.';
  await db.update('payments', `id=eq.${payment.id}`, {
    status: 'REJECTED',
    reject_reason: rejectReason,
    approved_at: null,
    approved_by: null,
  });
  await db.update('participants', `user_id=eq.${uid}`, { payment_status: 'REJECTED' });
  participant.payment_status = 'REJECTED';

  let emailSent = false;
  try {
    const resubmit = `${APP_BASE_URL}/participant/payment?rid=${participant.master_qr_token}`;
    emailSent = await sendSimpleEmail(
      participant.email,
      'Zinnia 2026 - your payment could not be verified',
      `<p>Hi ${participant.name || ''},</p>` +
        '<p>The treasurer could not verify the payment reference you submitted.</p>' +
        `<p><strong>Reason:</strong> ${rejectReason}</p>` +
        '<p>Your registration is held, not cancelled. Please resubmit the correct ' +
        `transaction reference and screenshot here: <a href="${resubmit}">${resubmit}</a></p>`
    );
  } catch (e) {
    console.log(
      `[participant_service] rejection email failed for ${uid}: ${e?.name || 'Error'}: ${e?.message || e}`
    );
  }

  return {
    success: true,
    ...(await publicView(participant, {
      payment: { ...payment, status: 'REJECTED', reject_reason: rejectReason },
      verified: await emailIsVerified(uid),
    })),
    email_sent: emailSent,
    message: 'Payment rejected and the participant has been asked to resubmit.',
  };
}
