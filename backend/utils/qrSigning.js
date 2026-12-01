/**
 * Zinnia 2026 — HMAC-signed QR payload helpers shared by passportService and emailService.
 */

import '../config/env.js';
import crypto from 'node:crypto';

export const QR_SIGNING_SECRET = process.env.QR_SIGNING_SECRET;
if (!QR_SIGNING_SECRET) {
  throw new Error('CRITICAL SECURITY ERROR: QR_SIGNING_SECRET environment variable is missing!');
}

export const EVENT_CODE_MAPPINGS = {
  debugging: '01',
  'the-last-signal': '02',
  'lost-at-sql': '03',
  'gadget-codes': '04',
  'paper-presentation': '05',
  'borderland-at-gcee': '06',
  'think-strike-and-win': '07',
  'plot-twist': '08',
  'short-flim': '09',
};

export function signQrContent(passportToken, memberId, foodPref, eventCodes) {
  const upper = String(foodPref).toUpperCase();
  const fVal = upper === 'N' || upper.startsWith('NON') ? 'N' : 'V';
  const eCodes = [...new Set(eventCodes)].sort();
  const sigPayload = `1|${passportToken}|${memberId}|${fVal}|${eCodes.join(',')}`;
  return crypto
    .createHmac('sha256', QR_SIGNING_SECRET)
    .update(sigPayload, 'utf8')
    .digest('hex')
    .slice(0, 16);
}

export function generateSignedQrPayloadForMember(member, registeredEvents) {
  const token = member.passport_token || member.id || '';
  const memberId = String(member.id ?? '');
  const foodPref = (member.food_preference || 'VEG').toUpperCase();
  const fVal = foodPref === 'N' || foodPref.startsWith('NON') ? 'N' : 'V';

  const eventCodes = [];
  for (const ev of registeredEvents || []) {
    const evId =
      ev.event_id || (ev.events && typeof ev.events === 'object' ? ev.events.id : null);
    if (evId && evId in EVENT_CODE_MAPPINGS) {
      eventCodes.push(EVENT_CODE_MAPPINGS[evId]);
    } else if (evId) {
      eventCodes.push(String(evId).slice(0, 2).toUpperCase());
    }
  }

  const sig = signQrContent(token, memberId, fVal, eventCodes);
  const payload = {
    v: 1,
    t: token,
    m: memberId,
    f: fVal,
    e: [...new Set(eventCodes)].sort(),
    s: sig,
  };
  return JSON.stringify(payload);
}
