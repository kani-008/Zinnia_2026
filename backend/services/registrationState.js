/**
 * Zinnia 2026 — participant registration lifecycle, derived from existing data.
 */

import '../config/env.js';
import * as db from './zin26Db.js';

export const DETAILS_SUBMITTED = 'DETAILS_SUBMITTED';
export const OTP_VERIFIED = 'OTP_VERIFIED';
export const PAYMENT_RECEIVED = 'PAYMENT_RECEIVED';
export const PAYMENT_FAILED = 'PAYMENT_FAILED';
export const REGISTRATION_CONFIRMED = 'REGISTRATION_CONFIRMED';

export const PARTICIPANT_FIELDS =
  'user_id,name,email,phone,college,department,year,food_preference,' +
  'payment_status,master_qr_token,created_at';

export const PAYMENT_FIELDS =
  'id,user_id,amount,txn_ref,status,reject_reason,screenshot_url,payee_upi,' +
  'approved_at,created_at';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function resolveParticipant({
  registration_id = '',
  user_id = '',
  email = '',
} = {}) {
  const regId = (registration_id || '').trim();
  const uid = (user_id || '').trim().toUpperCase();
  const mail = (email || '').trim().toLowerCase();

  if (regId) {
    if (!UUID_RE.test(regId)) return null;
    return db.selectOne(
      'participants',
      `select=${PARTICIPANT_FIELDS}&master_qr_token=eq.${regId}`
    );
  }
  if (uid) {
    return db.selectOne('participants', `select=${PARTICIPANT_FIELDS}&user_id=eq.${uid}`);
  }
  if (mail) {
    return db.selectOne('participants', `select=${PARTICIPANT_FIELDS}&email=eq.${db.enc(mail)}`);
  }
  return null;
}

export async function emailIsVerified(userId) {
  const uid = (userId || '').trim().toUpperCase();
  if (!uid) return false;
  const row = await db.selectOne(
    'login_otps',
    `select=id&user_id=eq.${uid}&consumed_at=not.is.null&limit=1`
  );
  return row !== null;
}

export async function latestPayment(userId) {
  return db.selectOne(
    'payments',
    `select=${PAYMENT_FIELDS}&user_id=eq.${userId}&order=created_at.desc`
  );
}

export function deriveStatus(participant, payment, verified) {
  const ps = (participant.payment_status || 'PENDING').toUpperCase();
  if (ps === 'APPROVED') return REGISTRATION_CONFIRMED;
  if (ps === 'REJECTED') return PAYMENT_FAILED;
  if (payment && payment.txn_ref) return PAYMENT_RECEIVED;
  if (verified) return OTP_VERIFIED;
  return DETAILS_SUBMITTED;
}

export async function publicView(participant, { payment = null, verified = null } = {}) {
  const isVerified = verified === null ? await emailIsVerified(participant.user_id) : verified;
  const pay = payment === null ? await latestPayment(participant.user_id) : payment;

  const status = deriveStatus(participant, pay, isVerified);
  const confirmed = status === REGISTRATION_CONFIRMED;
  const credentialReleased = Boolean(isVerified);

  const view = {
    registration_id: participant.master_qr_token,
    name: participant.name,
    email: participant.email,
    email_verified: Boolean(isVerified),
    payment_submitted: Boolean(pay && pay.txn_ref),
    payment_verified: confirmed,
    registration_status: status,
    user_id: credentialReleased ? participant.user_id : null,
  };

  if (confirmed) {
    view.whatsapp_url = (
      process.env.WHATSAPP_GROUP_URL ||
      'https://chat.whatsapp.com/DthX9rMcTk9BgLh3gQOHx6?s=sw&p=a&mlu=0&ilr=4'
    ).trim();
  }

  return view;
}

export function paymentView(payment) {
  if (!payment) return null;
  return {
    txn_ref: payment.txn_ref,
    amount: payment.amount,
    status: payment.status,
    reject_reason: payment.reject_reason,
    screenshot_url: payment.screenshot_url,
    payee_upi: payment.payee_upi,
    submitted_at: payment.created_at,
  };
}
