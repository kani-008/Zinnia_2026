/**
 * Registration details held OUTSIDE the database until the emailed code is proven.
 */

import '../config/env.js';
import crypto from 'node:crypto';

const AUTH_SECRET_KEY = process.env.AUTH_SECRET_KEY;
if (!AUTH_SECRET_KEY) {
  throw new Error('CRITICAL SECURITY ERROR: AUTH_SECRET_KEY environment variable is missing!');
}

export const PENDING_TTL_SECONDS = 10 * 60;
export const VERIFIED_TTL_SECONDS = 6 * 60 * 60;
export const RESEND_GRACE_SECONDS = 24 * 60 * 60;

const _PBKDF2_ROUNDS = 240_000;
const _PREFIX = 'pend1';
const _FIELDS = ['name', 'email', 'phone', 'college', 'department', 'year', 'food_preference'];

function b64e(raw) {
  return Buffer.from(raw).toString('base64url');
}

function b64d(value) {
  return Buffer.from(value, 'base64url');
}

function sortedJson(obj) {
  const ordered = {};
  for (const k of Object.keys(obj).sort()) {
    const v = obj[k];
    ordered[k] =
      v && typeof v === 'object' && !Array.isArray(v)
        ? Object.keys(v)
            .sort()
            .reduce((acc, subKey) => {
              acc[subKey] = v[subKey];
              return acc;
            }, {})
        : v;
  }
  return JSON.stringify(ordered);
}

function otpHash(email, otp) {
  return b64e(
    crypto.pbkdf2Sync(
      Buffer.from(`${email}:${otp}`, 'utf8'),
      Buffer.from(`${AUTH_SECRET_KEY}:${email}`, 'utf8'),
      _PBKDF2_ROUNDS,
      32,
      'sha256'
    )
  );
}

function sign(body) {
  return crypto.createHmac('sha256', AUTH_SECRET_KEY).update(body).digest('hex').slice(0, 32);
}

function timingEqualStr(a, b) {
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

function isAscii(str) {
  for (let i = 0; i < str.length; i += 1) {
    if (str.charCodeAt(i) > 127) return false;
  }
  return true;
}

export function isPendingToken(value) {
  return (value || '').startsWith(`${_PREFIX}.`);
}

export const PAYEE_A = 'A';
export const PAYEE_B = 'B';
export const PAYEE_C = 'C';

const _SUFFIX = { [PAYEE_A]: '', [PAYEE_B]: '_2', [PAYEE_C]: '_3' };
const _TRUE = new Set(['1', 'true', 'yes', 'on']);

export function thirdAccountEnabled() {
  return _TRUE.has((process.env.TREASURER_UPI_3_ENABLED || '').trim().toLowerCase());
}

function accountFor(key) {
  const suffix = _SUFFIX[key];
  return {
    key,
    upi_id: (process.env[`TREASURER_UPI_ID${suffix}`] || '').trim(),
    payee_name: (process.env[`TREASURER_PAYEE_NAME${suffix}`] || '').trim(),
    payee_phone: (process.env[`TREASURER_PAYEE_PHONE${suffix}`] || '').trim(),
    bank: (process.env[`TREASURER_BANK_LABEL${suffix}`] || '').trim() || key,
  };
}

export function knownAccounts() {
  const primary = accountFor(PAYEE_A);
  const rest = [accountFor(PAYEE_B), accountFor(PAYEE_C)].filter((a) => a.upi_id);
  return [primary, ...rest];
}

export function payeeAccounts() {
  return knownAccounts().filter((a) => a.key !== PAYEE_C || thirdAccountEnabled());
}

export function choosePayee(email) {
  const active = new Set(payeeAccounts().map((a) => a.key));
  if (active.size < 2) return PAYEE_A;
  const digest = crypto
    .createHmac('sha256', AUTH_SECRET_KEY)
    .update(`payee:${(email || '').trim().toLowerCase()}`)
    .digest();
  if (active.has(PAYEE_C) && !active.has(PAYEE_B)) {
    return (digest[digest.length - 1] & 1) !== 0 ? PAYEE_C : PAYEE_A;
  }
  const twoWay = (digest[digest.length - 1] & 1) !== 0 ? PAYEE_B : PAYEE_A;
  if (active.has(PAYEE_C) && digest[0] % 3 === 0) return PAYEE_C;
  return twoWay;
}

export function payeeFor(payload) {
  const accounts = knownAccounts();
  const wanted = String(payload?.p || '') || PAYEE_A;
  for (const acc of accounts) {
    if (acc.key === wanted) return { ...acc };
  }
  return { ...accounts[0] };
}

export function payeeByUpi(upiId) {
  const stored = (upiId || '').trim();
  const accounts = knownAccounts();
  if (!stored) return { ...accounts[0] };
  for (const acc of accounts) {
    if (acc.upi_id && acc.upi_id.toLowerCase() === stored.toLowerCase()) {
      return { ...acc };
    }
  }
  return { key: '', upi_id: stored, payee_name: '', bank: '', payee_phone: '' };
}

export function payeeOf(payload) {
  return String(payload?.p || '');
}

export function mint(details, otp, { ttl = PENDING_TTL_SECONDS, payee = '' } = {}) {
  const email = String(details.email || '').trim().toLowerCase();
  const d = {};
  for (const k of _FIELDS) d[k] = details[k] ?? null;
  const payload = {
    d,
    h: otpHash(email, otp),
    x: Math.floor(Date.now() / 1000) + ttl,
  };
  if (payee) payload.p = payee;
  const body = b64e(Buffer.from(sortedJson(payload), 'utf8'));
  return `${_PREFIX}.${body}.${sign(body)}`;
}

export function openToken(token, { grace = 0 } = {}) {
  if (!isPendingToken(token)) return [null, 'NOT_PENDING'];
  if (typeof token !== 'string' || !isAscii(token)) return [null, 'MALFORMED'];

  const firstDot = token.indexOf('.');
  const secondDot = token.indexOf('.', firstDot + 1);
  if (firstDot === -1 || secondDot === -1) return [null, 'MALFORMED'];
  const body = token.slice(firstDot + 1, secondDot);
  const sig = token.slice(secondDot + 1);
  if (!body || !sig) return [null, 'MALFORMED'];

  if (!timingEqualStr(sig, sign(body))) return [null, 'BAD_SIGNATURE'];

  let payload;
  try {
    payload = JSON.parse(b64d(body).toString('utf8'));
  } catch {
    return [null, 'MALFORMED'];
  }

  if (Number.parseInt(payload.x || 0, 10) + Math.max(grace, 0) < Math.floor(Date.now() / 1000)) {
    return [null, 'EXPIRED'];
  }
  return [payload, ''];
}

export function mintVerified(details, { payee = '' } = {}) {
  const d = {};
  for (const k of _FIELDS) d[k] = details[k] ?? null;
  const payload = {
    d,
    p: payee || choosePayee(String(details.email || '')),
    v: 1,
    x: Math.floor(Date.now() / 1000) + VERIFIED_TTL_SECONDS,
  };
  const body = b64e(Buffer.from(sortedJson(payload), 'utf8'));
  return `${_PREFIX}.${body}.${sign(body)}`;
}

export function resolvePayee(email, payload = null, tickets = null) {
  return carriedPayee(payload) || payeeFromTickets(tickets, email) || choosePayee(email);
}

export function carriedPayee(payload) {
  const p = payeeOf(payload || {});
  const known = new Set(knownAccounts().map((a) => a.key));
  return known.has(p) ? p : '';
}

export const PAYEE_TICKET_TTL_SECONDS = 30 * 24 * 60 * 60;
export const MAX_TICKETS_READ = 10;
const _TICKET_PREFIX = 'pay1';

function ticketSig(body) {
  return crypto
    .createHmac('sha256', AUTH_SECRET_KEY)
    .update(`payee-ticket:${body}`)
    .digest('hex')
    .slice(0, 32);
}

function emailTag(email) {
  return crypto
    .createHmac('sha256', AUTH_SECRET_KEY)
    .update(`ticket-email:${(email || '').trim().toLowerCase()}`)
    .digest('hex')
    .slice(0, 24);
}

export function payeeTicket(email, payee) {
  const body = b64e(
    Buffer.from(
      sortedJson({
        e: emailTag(email),
        p: payee,
        x: Math.floor(Date.now() / 1000) + PAYEE_TICKET_TTL_SECONDS,
      }),
      'utf8'
    )
  );
  return `${_TICKET_PREFIX}.${body}.${ticketSig(body)}`;
}

export function payeeFromTickets(tickets, email) {
  let list = tickets;
  if (typeof list === 'string') list = [list];
  if (!Array.isArray(list)) return '';

  const known = new Set(knownAccounts().map((a) => a.key));
  const tag = emailTag(email);
  const nowSec = Math.floor(Date.now() / 1000);

  for (const ticket of list.slice(0, MAX_TICKETS_READ)) {
    if (typeof ticket !== 'string' || !isAscii(ticket) || ticket.length > 512) continue;
    try {
      const firstDot = ticket.indexOf('.');
      const secondDot = ticket.indexOf('.', firstDot + 1);
      if (firstDot === -1 || secondDot === -1) continue;
      const prefix = ticket.slice(0, firstDot);
      const body = ticket.slice(firstDot + 1, secondDot);
      const sig = ticket.slice(secondDot + 1);
      if (prefix !== _TICKET_PREFIX || !timingEqualStr(sig, ticketSig(body))) continue;
      const data = JSON.parse(b64d(body).toString('utf8'));
      if (Number.parseInt(data.x || 0, 10) < nowSec) continue;
      if (!timingEqualStr(String(data.e || ''), tag)) continue;
      const p = String(data.p || '');
      if (known.has(p)) return p;
    } catch {
      continue;
    }
  }
  return '';
}

export function _b64e(raw) {
  return b64e(raw);
}

export function _b64d(value) {
  return b64d(value);
}

export function _emailTag(email) {
  return emailTag(email);
}

export function _ticketSig(body) {
  return ticketSig(body);
}

export function isVerifiedPayload(payload) {
  return Boolean(payload) && Number.parseInt(payload.v || 0, 10) === 1;
}

export function detailsOf(payload) {
  return { ...(payload?.d || {}) };
}

export function checkOtp(payload, otp) {
  const email = String(detailsOf(payload).email || '').trim().toLowerCase();
  const expected = String(payload?.h || '');
  return Boolean(expected) && timingEqualStr(expected, otpHash(email, (otp || '').trim()));
}
