/**
 * Zinnia 2026 — Passport, Security & Check-in Service Layer
 */

import '../config/env.js';
import crypto from 'node:crypto';
import { SUPABASE_URL, SUPABASE_KEY, getHeaders } from '../config/supabase.js';
import {
  EVENT_CODE_MAPPINGS,
  QR_SIGNING_SECRET,
  generateSignedQrPayloadForMember,
  signQrContent,
} from '../utils/qrSigning.js';
import {
  APP_BASE_URL,
  generateQrPngBytes,
  sendParticipantPassportEmail,
} from './emailService.js';
import { enc } from './zin26Db.js';

export const N8N_WEBHOOK_URL = process.env.N8N_WEBHOOK_URL || '';
export {
  SUPABASE_URL,
  SUPABASE_KEY,
  QR_SIGNING_SECRET,
  EVENT_CODE_MAPPINGS,
  getHeaders,
  signQrContent,
  generateSignedQrPayloadForMember,
};

function timingEqualStr(a, b) {
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

export function parseAndValidateScanPayload(rawScan) {
  const cleaned = String(rawScan || '').trim();
  if (!cleaned) return ['', null, false, 'Empty scan data.'];

  if (cleaned.startsWith('{') && cleaned.endsWith('}')) {
    try {
      const data = JSON.parse(cleaned);
      const token = data.t || data.token || data.passport_token || data.id || '';
      const memberId = String(data.m ?? data.member_id ?? '');
      const fVal = data.f ?? 'V';
      const eCodes = data.e ?? [];
      const signature = data.s ?? '';

      if (['f', 'e', 's', 'v', 'm'].some((k) => k in data)) {
        if (!signature || !token || !memberId) {
          return [
            token || cleaned,
            data,
            false,
            'REJECTED: Structured QR badge missing cryptographic signature.',
          ];
        }
        const expectedSig = signQrContent(token, memberId, fVal, eCodes);
        if (timingEqualStr(signature, expectedSig)) {
          return [token, data, true, 'Valid cryptographic QR signature.'];
        }
        return [
          token,
          data,
          false,
          'WARNING: QR cryptographic signature invalid! Potential badge forgery.',
        ];
      }

      return [token, data, true, 'Plain JSON payload.'];
    } catch {
      // Fall through to URL/raw checks
    }
  }

  if (cleaned.includes('?')) {
    try {
      const parsed = new URL(cleaned, 'http://localhost');
      const token =
        parsed.searchParams.get('token') ||
        parsed.searchParams.get('t') ||
        parsed.searchParams.get('id') ||
        '';
      if (token) return [token.trim(), null, true, 'URL token parameter.'];
    } catch {
      // Fall through
    }
  }

  return [cleaned, null, true, 'Raw token/ID string.'];
}

export async function lookupMember(identifier) {
  const cleaned = String(identifier || '').trim();
  if (!cleaned) return [null, null];

  const headers = getHeaders();
  let members = [];

  const r1 = await fetch(
    `${SUPABASE_URL}/rest/v1/team_members?passport_token=eq.${enc(cleaned)}&select=*`,
    { headers }
  );
  if (r1.status === 200) {
    const j = await r1.json();
    if (Array.isArray(j)) members = j;
  }

  if (members.length === 0) {
    const r2 = await fetch(`${SUPABASE_URL}/rest/v1/team_members?id=eq.${enc(cleaned)}&select=*`, {
      headers,
    });
    if (r2.status === 200) {
      const j = await r2.json();
      if (Array.isArray(j)) members = j;
    }
  }

  if (members.length === 0) {
    const r3 = await fetch(
      `${SUPABASE_URL}/rest/v1/team_members?email=eq.${enc(cleaned)}&select=*`,
      { headers }
    );
    if (r3.status === 200) {
      const j = await r3.json();
      if (Array.isArray(j)) members = j;
    }
  }

  if (members.length === 0) return [null, null];

  const member = members[0];
  const teamId = member.team_id;
  let team = null;
  if (teamId) {
    const tr = await fetch(`${SUPABASE_URL}/rest/v1/teams?team_id=eq.${enc(teamId)}&select=*`, {
      headers,
    });
    if (tr.status === 200) {
      const teams = await tr.json();
      if (Array.isArray(teams) && teams.length > 0) team = teams[0];
    }
  }
  return [member, team];
}

export async function getTeamRegisteredEvents(teamId) {
  const headers = getHeaders();
  const r = await fetch(
    `${SUPABASE_URL}/rest/v1/event_registrations?team_id=eq.${enc(teamId)}&select=*,events(*)`,
    { headers }
  );
  if (r.status === 200) {
    const j = await r.json();
    if (Array.isArray(j)) return j;
  }
  return [];
}

export async function processEntryCheckin({
  scan_input = '',
  scanned_by = 'Gate Reception Desk',
  location = 'Main Campus Gate',
  token_or_id = null,
} = {}) {
  const rawScan = token_or_id !== null ? token_or_id : scan_input;
  const [resolvedToken, , sigValid, sigMsg] = parseAndValidateScanPayload(rawScan);
  if (!sigValid) {
    return { success: false, reason: sigMsg, security_warning: true };
  }

  const [member, team] = await lookupMember(resolvedToken);
  if (!member) {
    return {
      success: false,
      reason: `No attendee found matching credential '${resolvedToken}'.`,
      member: null,
    };
  }

  const paymentStatus = team ? team.payment_status : null;
  const isPaid = team ? Boolean(team.payment) : false;
  if (paymentStatus !== 'VERIFIED' && !isPaid) {
    return {
      success: false,
      reason: `Gate entry denied. Team payment is ${paymentStatus || 'UNPAID'} (requires treasurer verification).`,
      member,
      team,
    };
  }

  const memberId = member.id;
  const teamId = member.team_id;
  const memberName = member.name;
  const college = team?.college || 'GCE Erode';
  const headers = getHeaders();

  const checkR = await fetch(
    `${SUPABASE_URL}/rest/v1/attendance?member_id=eq.${enc(memberId)}&checkin_type=eq.ENTRY&select=*`,
    { headers }
  );
  if (checkR.status === 200) {
    const recs = await checkR.json();
    if (Array.isArray(recs) && recs.length > 0) {
      const rec = recs[0];
      return {
        success: false,
        reason: `Already checked in at campus entry on ${rec.scanned_at || 'earlier'} by ${rec.scanned_by || 'Gate Terminal'}.`,
        member,
        team,
        attendance_record: rec,
      };
    }
  }

  const nowIso = new Date().toISOString();
  const payload = {
    team_id: teamId,
    member_id: memberId,
    passport_token_used: resolvedToken,
    participant_name: memberName,
    college,
    checkin_type: 'ENTRY',
    scanned_by,
    location,
    scanned_at: nowIso,
  };

  const insertR = await fetch(`${SUPABASE_URL}/rest/v1/attendance`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  if (insertR.status === 200 || insertR.status === 201) {
    return {
      success: true,
      reason: `Campus entry granted! Welcome to Zinnia 2026, ${memberName}.`,
      member,
      team,
      attendance: payload,
    };
  }
  const errText = await insertR.text();
  if (errText.includes('ux_attendance_entry_once') || insertR.status === 409) {
    return {
      success: false,
      reason: 'Already checked in (entry limit reached).',
      member,
      team,
    };
  }
  return { success: false, reason: `Attendance record error: ${errText}`, member };
}

export async function processEventCheckin({
  scan_input = '',
  event_id = '',
  scanned_by = 'Event Coordinator',
  location = 'Event Venue',
  admin_user = null,
  token_or_id = null,
} = {}) {
  const rawScan = token_or_id !== null ? token_or_id : scan_input;
  if (!event_id) {
    return { success: false, reason: 'Missing event_id in checkin request.', member: null };
  }

  if (admin_user && admin_user.role === 'EVENT_COORDINATOR') {
    const allowed = admin_user.allowed_events || [];
    if (!allowed.includes(event_id)) {
      return {
        success: false,
        reason: `Authorization error: Coordinator '${admin_user.name}' is not assigned to manage event '${event_id}'.`,
        member: null,
      };
    }
  }

  const [resolvedToken, , sigValid, sigMsg] = parseAndValidateScanPayload(rawScan);
  if (!sigValid) {
    return { success: false, reason: sigMsg, security_warning: true };
  }

  const [member, team] = await lookupMember(resolvedToken);
  if (!member) {
    return {
      success: false,
      reason: `No attendee found matching credential '${resolvedToken}'.`,
      member: null,
    };
  }

  const memberId = member.id;
  const teamId = member.team_id;
  const memberName = member.name;
  const college = team?.college || 'GCE Erode';
  const headers = getHeaders();

  const evR = await fetch(`${SUPABASE_URL}/rest/v1/events?id=eq.${enc(event_id)}&select=*`, {
    headers,
  });
  let eventObj = null;
  if (evR.status === 200) {
    const evRows = await evR.json();
    if (Array.isArray(evRows) && evRows.length > 0) eventObj = evRows[0];
  }
  const eventName = eventObj ? eventObj.mission_name || eventObj.title : event_id;

  const regR = await fetch(
    `${SUPABASE_URL}/rest/v1/event_registrations?team_id=eq.${enc(teamId)}&select=*,events(*)`,
    { headers }
  );
  const registeredEvents = regR.status === 200 ? await regR.json() : [];
  const regList = Array.isArray(registeredEvents) ? registeredEvents : [];

  let isRegistered = regList.some((r) => r.event_id === event_id);
  if (!isRegistered && team && Array.isArray(team.registered_events)) {
    isRegistered = team.registered_events.includes(event_id);
  }

  if (!isRegistered) {
    return {
      success: false,
      reason: `Team '${team?.team_name || teamId}' is NOT registered for track '${eventName}'.`,
      member,
      team,
      registered_events: regList,
    };
  }

  const checkR = await fetch(
    `${SUPABASE_URL}/rest/v1/attendance?member_id=eq.${enc(memberId)}&event_id=eq.${enc(event_id)}&checkin_type=eq.EVENT&select=*`,
    { headers }
  );
  if (checkR.status === 200) {
    const recs = await checkR.json();
    if (Array.isArray(recs) && recs.length > 0) {
      const rec = recs[0];
      return {
        success: false,
        reason: `Already checked into ${eventName} at ${rec.scanned_at || 'earlier'} by ${rec.scanned_by || 'Coordinator'}.`,
        member,
        team,
        registered_events: regList,
        attendance_record: rec,
      };
    }
  }

  const nowIso = new Date().toISOString();
  const payload = {
    team_id: teamId,
    member_id: memberId,
    passport_token_used: resolvedToken,
    participant_name: memberName,
    college,
    checkin_type: 'EVENT',
    event_id,
    event_name: eventName,
    scanned_by,
    location,
    scanned_at: nowIso,
  };

  const insertR = await fetch(`${SUPABASE_URL}/rest/v1/attendance`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  if (insertR.status === 200 || insertR.status === 201) {
    return {
      success: true,
      reason: `Admitted to ${eventName}. Track check-in confirmed!`,
      member,
      team,
      event: eventObj,
      registered_events: regList,
      attendance: payload,
    };
  }
  const errText = await insertR.text();
  if (errText.includes('ux_attendance_event_once') || insertR.status === 409) {
    return { success: false, reason: `Already checked in for ${eventName}.`, member, team };
  }
  return { success: false, reason: `Database insertion error: ${errText}`, member };
}

export async function processFoodCheckin({
  scan_input = '',
  scanned_by = 'Dining Staff',
  location = 'Dining Counter A',
  token_or_id = null,
} = {}) {
  const rawScan = token_or_id !== null ? token_or_id : scan_input;
  const [resolvedToken, qrData, sigValid, sigMsg] = parseAndValidateScanPayload(rawScan);
  if (!sigValid) {
    return { success: false, reason: sigMsg, security_warning: true };
  }

  const [member, team] = await lookupMember(resolvedToken);
  if (!member) {
    return {
      success: false,
      reason: `No attendee found matching credential '${resolvedToken}'.`,
      member: null,
    };
  }

  const memberId = member.id;
  const memberName = member.name;

  const dbPref = (member.food_preference || '').trim().toUpperCase();
  let resolvedPreference;
  if (['NON_VEG', 'NON-VEG', 'NONVEG', 'N'].includes(dbPref) || dbPref.startsWith('NON')) {
    resolvedPreference = 'NON_VEG';
  } else if (['VEG', 'V'].includes(dbPref)) {
    resolvedPreference = 'VEG';
  } else {
    const qrF = (qrData && sigValid ? qrData.f || '' : '').toUpperCase();
    resolvedPreference = qrF === 'N' ? 'NON_VEG' : 'VEG';
  }

  const isNonVeg = resolvedPreference === 'NON_VEG';
  const headers = getHeaders();
  const nowIso = new Date().toISOString();

  const checkR = await fetch(
    `${SUPABASE_URL}/rest/v1/attendance?member_id=eq.${enc(memberId)}&checkin_type=eq.FOOD&select=*`,
    { headers }
  );
  const attRecs = checkR.status === 200 ? await checkR.json() : [];
  if ((Array.isArray(attRecs) && attRecs.length > 0) || member.food_collected) {
    let claimedAt = 'earlier';
    if (Array.isArray(attRecs) && attRecs.length > 0) {
      claimedAt = attRecs[0].scanned_at || 'earlier';
    } else if (member.food_collected_at) {
      claimedAt = member.food_collected_at;
    }
    return {
      success: false,
      reason: `Meal token already claimed at ${claimedAt}. Single issuance limit reached.`,
      member,
      team,
      food_preference: resolvedPreference,
    };
  }

  const teamId = member.team_id || '';
  const college = team?.college || 'GCE Erode';
  const attendancePayload = {
    team_id: teamId,
    member_id: memberId,
    passport_token_used: resolvedToken,
    participant_name: memberName,
    college,
    checkin_type: 'FOOD',
    scanned_by,
    location,
    scanned_at: nowIso,
  };
  await fetch(`${SUPABASE_URL}/rest/v1/attendance`, {
    method: 'POST',
    headers,
    body: JSON.stringify(attendancePayload),
  });

  try {
    await fetch(`${SUPABASE_URL}/rest/v1/team_members?id=eq.${enc(memberId)}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ food_collected: true, food_collected_at: nowIso }),
    });
  } catch {
    // Best-effort update
  }

  member.food_collected = true;
  member.food_collected_at = nowIso;

  return {
    success: true,
    reason: `Meal token validated for ${memberName}. Issue ${isNonVeg ? '🍗 NON-VEG' : '🌱 VEG'} meal!`,
    member,
    team,
    food_preference: resolvedPreference,
  };
}

export async function triggerPassportDispatch(
  teamId,
  appBaseUrl = '',
  forceResend = false
) {
  const base = (appBaseUrl || APP_BASE_URL).replace(/\/+$/, '');
  const headers = getHeaders();

  const r = await fetch(`${SUPABASE_URL}/rest/v1/team_members?team_id=eq.${enc(teamId)}&select=*`, {
    headers,
  });
  if (r.status !== 200) {
    return { success: false, error: `Failed to fetch team members: ${await r.text()}` };
  }
  const members = await r.json();
  if (!Array.isArray(members)) {
    return { success: false, error: 'Failed to fetch team members: invalid response' };
  }

  const tr = await fetch(`${SUPABASE_URL}/rest/v1/teams?team_id=eq.${enc(teamId)}&select=*`, {
    headers,
  });
  const teams = tr.status === 200 ? await tr.json() : [];
  const team =
    Array.isArray(teams) && teams.length > 0
      ? teams[0]
      : { team_id: teamId, team_name: `Team ${teamId}` };

  const registeredEvents = await getTeamRegisteredEvents(teamId);

  const dispatchRows = [];
  const emailResults = [];
  const nowIso = new Date().toISOString();

  for (const m of members) {
    if (m.passport_sent_at && !forceResend) {
      emailResults.push({
        success: true,
        status: 'SKIPPED_ALREADY_SENT',
        member_id: m.id,
        email: m.email,
      });
      continue;
    }

    const mailRes = await sendParticipantPassportEmail({
      member: m,
      team,
      registered_events: registeredEvents,
      app_base_url: base,
      force_resend: forceResend,
    });
    emailResults.push(mailRes);

    const dispatchStatus = mailRes.success ? 'SENT' : 'FAILED';
    dispatchRows.push({
      member_id: m.id,
      channel: 'EMAIL',
      status: dispatchStatus,
      provider_ref: mailRes.status,
      error_message: mailRes.error || null,
      created_at: nowIso,
      sent_at: dispatchStatus === 'SENT' ? nowIso : null,
    });

    if (mailRes.success) {
      await fetch(`${SUPABASE_URL}/rest/v1/team_members?id=eq.${enc(m.id)}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ passport_sent_at: nowIso }),
      });
    }
  }

  if (dispatchRows.length > 0) {
    try {
      await fetch(`${SUPABASE_URL}/rest/v1/passport_dispatch`, {
        method: 'POST',
        headers,
        body: JSON.stringify(dispatchRows),
      });
    } catch (e) {
      console.log(`[Dispatch Log Error] ${e?.message || e}`);
    }
  }

  return {
    success: true,
    team_id: teamId,
    dispatched_count: dispatchRows.length,
    results: emailResults,
  };
}

export async function updateDispatchStatus({
  member_id,
  status,
  channel = 'EMAIL',
  provider_ref = null,
  error_message = null,
}) {
  const headers = getHeaders();
  const nowIso = new Date().toISOString();
  const record = {
    member_id,
    channel,
    status,
    provider_ref,
    error_message,
    sent_at: status === 'SENT' ? nowIso : null,
  };
  try {
    await fetch(`${SUPABASE_URL}/rest/v1/passport_dispatch`, {
      method: 'POST',
      headers,
      body: JSON.stringify([record]),
    });
    if (status === 'SENT') {
      await fetch(`${SUPABASE_URL}/rest/v1/team_members?id=eq.${enc(member_id)}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ passport_sent_at: nowIso }),
      });
    }
  } catch (e) {
    console.log(`[Dispatch Status Update Error] ${e?.message || e}`);
  }
  return { success: true, record };
}

export async function generateQrImageBytes(data) {
  return generateQrPngBytes(data);
}
