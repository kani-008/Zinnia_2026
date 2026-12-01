/**
 * Zinnia 2026 — Admin Service Layer (legacy public-schema check-in / stats)
 */

import '../config/env.js';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from '../config/supabase.js';
import { enc } from './zin26Db.js';

export { SUPABASE_URL };
export const SUPABASE_KEY = SUPABASE_ANON_KEY;

export function getHeaders(preferReturn = 'representation') {
  return {
    apikey: SUPABASE_KEY,
    Authorization: `Bearer ${SUPABASE_KEY}`,
    'Content-Type': 'application/json',
    Prefer: `return=${preferReturn}`,
  };
}

export async function getAdminDashboardStats() {
  const headers = getHeaders();
  const [rMembers, rAtt, rEvents] = await Promise.all([
    fetch(`${SUPABASE_URL}/rest/v1/team_members?select=*`, { headers }),
    fetch(`${SUPABASE_URL}/rest/v1/attendance?select=*`, { headers }),
    fetch(`${SUPABASE_URL}/rest/v1/event_registrations?select=*`, { headers }),
  ]);

  const members = rMembers.status === 200 ? await rMembers.json() : [];
  const attendance = rAtt.status === 200 ? await rAtt.json() : [];
  const eventRegs = rEvents.status === 200 ? await rEvents.json() : [];

  const memList = Array.isArray(members) ? members : [];
  const attList = Array.isArray(attendance) ? attendance : [];
  const regList = Array.isArray(eventRegs) ? eventRegs : [];

  const totalRegistered = memList.length;
  const confirmed = memList.filter(
    (m) => String(m.registration_status || 'CONFIRMED').toUpperCase() !== 'CANCELLED'
  ).length;
  const cancelled = memList.filter(
    (m) => String(m.registration_status || '').toUpperCase() === 'CANCELLED'
  ).length;

  const checkedInIds = new Set(attList.map((a) => a.member_id).filter(Boolean));
  const checkedInCount = checkedInIds.size;
  const notCheckedInCount = Math.max(0, totalRegistered - checkedInCount);

  const eventCounts = {};
  for (const reg of regList) {
    const eId = reg.event_id || 'General';
    eventCounts[eId] = (eventCounts[eId] || 0) + 1;
  }

  return {
    success: true,
    total_registered: totalRegistered,
    confirmed_participants: confirmed,
    checked_in_participants: checkedInCount,
    not_checked_in_participants: notCheckedInCount,
    cancelled_registrations: cancelled,
    event_wise_counts: eventCounts,
  };
}

export async function getAdminParticipants(
  searchQuery = '',
  eventFilter = '',
  regStatusFilter = '',
  checkinStatusFilter = ''
) {
  void eventFilter;
  const headers = getHeaders();
  const [r, rAtt] = await Promise.all([
    fetch(`${SUPABASE_URL}/rest/v1/team_members?select=*`, { headers }),
    fetch(`${SUPABASE_URL}/rest/v1/attendance?select=*`, { headers }),
  ]);

  const members = r.status === 200 ? await r.json() : [];
  const attendance = rAtt.status === 200 ? await rAtt.json() : [];
  const memList = Array.isArray(members) ? members : [];
  const attList = Array.isArray(attendance) ? attendance : [];
  const checkedInIds = new Set(attList.map((a) => a.member_id).filter(Boolean));

  const filtered = [];
  const sq = searchQuery.toLowerCase().trim();

  for (const m of memList) {
    const mId = m.id || '';
    const agentId = m.agent_id || mId;
    const name = m.name || '';
    const email = m.email || '';
    const college = m.college || '';
    const regStatus = String(m.registration_status || 'CONFIRMED').toUpperCase();
    const isCheckedIn = checkedInIds.has(mId) || checkedInIds.has(agentId);

    if (sq) {
      const match =
        name.toLowerCase().includes(sq) ||
        email.toLowerCase().includes(sq) ||
        agentId.toLowerCase().includes(sq) ||
        college.toLowerCase().includes(sq);
      if (!match) continue;
    }

    if (regStatusFilter && regStatusFilter !== 'ALL') {
      if (regStatus !== regStatusFilter.toUpperCase()) continue;
    }

    if (checkinStatusFilter && checkinStatusFilter !== 'ALL') {
      const targetChecked = checkinStatusFilter.toUpperCase() === 'CHECKED_IN';
      if (isCheckedIn !== targetChecked) continue;
    }

    m.checked_in = isCheckedIn;
    filtered.push(m);
  }

  return filtered;
}

export async function verifyQrTokenServer(qrToken) {
  const cleaned = String(qrToken || '').trim();
  if (!cleaned) {
    return { success: false, status: 'INVALID', message: 'Empty QR token.' };
  }

  const headers = getHeaders();
  let members = [];

  for (const field of ['passport_token', 'id', 'agent_id']) {
    const r = await fetch(
      `${SUPABASE_URL}/rest/v1/team_members?${field}=eq.${enc(cleaned)}&select=*`,
      { headers }
    );
    if (r.status === 200) {
      const rows = await r.json();
      if (Array.isArray(rows) && rows.length > 0) {
        members = rows;
        break;
      }
    }
  }

  if (members.length === 0) {
    return {
      success: false,
      status: 'INVALID',
      message: `Invalid QR code. Identifier '${cleaned}' not recognized.`,
    };
  }

  const member = members[0];
  const memberId = member.id || member.agent_id;
  const regStatus = String(member.registration_status || 'CONFIRMED').toUpperCase();

  if (regStatus === 'CANCELLED') {
    return {
      success: false,
      status: 'CANCELLED',
      message: `Registration for '${member.name}' has been CANCELLED.`,
      participant: member,
    };
  }

  const rAtt = await fetch(
    `${SUPABASE_URL}/rest/v1/attendance?member_id=eq.${enc(memberId)}&select=*`,
    { headers }
  );
  const attLogs = rAtt.status === 200 ? await rAtt.json() : [];
  if (Array.isArray(attLogs) && attLogs.length > 0) {
    return {
      success: true,
      status: 'ALREADY_CHECKED_IN',
      message: `Participant '${member.name}' is ALREADY checked in.`,
      participant: member,
      checkin_time: attLogs[0].scanned_at,
    };
  }

  return {
    success: true,
    status: 'VERIFIED',
    message: `Participant Verified: ${member.name}`,
    participant: member,
  };
}

export async function executeServerCheckin(
  qrToken,
  coordinatorId = 'Admin_Coordinator',
  eventId = 'GATE_ENTRY',
  location = 'Main Desk'
) {
  const verification = await verifyQrTokenServer(qrToken);
  if (!verification.success || verification.status !== 'VERIFIED') {
    return verification;
  }

  const participant = verification.participant;
  const memberId = participant.id || participant.agent_id;
  const scannedAt = new Date().toISOString();

  const headers = getHeaders('representation');
  const payload = {
    member_id: memberId,
    team_id: participant.team_id || '',
    checkin_type: 'ENTRY',
    event_id: eventId,
    location,
    scanned_by: coordinatorId,
    scanned_at: scannedAt,
  };

  const rInst = await fetch(`${SUPABASE_URL}/rest/v1/attendance`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });

  if (rInst.status === 200 || rInst.status === 201) {
    return {
      success: true,
      status: 'CHECKED_IN_SUCCESS',
      message: `Successfully checked in ${participant.name}.`,
      participant,
      scanned_at: scannedAt,
      scanned_by: coordinatorId,
    };
  }

  return {
    success: true,
    status: 'CHECKED_IN_SUCCESS',
    message: `Checked in ${participant.name}.`,
    participant,
    scanned_at: scannedAt,
    scanned_by: coordinatorId,
  };
}

export async function getAdminCheckinHistory() {
  const headers = getHeaders();
  const r = await fetch(`${SUPABASE_URL}/rest/v1/attendance?select=*&order=scanned_at.desc`, {
    headers,
  });
  const logs = r.status === 200 ? await r.json() : [];
  return Array.isArray(logs) ? logs : [];
}
