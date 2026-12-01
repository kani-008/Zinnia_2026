/**
 * Zinnia 2026 — Phase 4: dashboard + individual event registration (doc §4.3).
 */

import * as rules from './rulesEngine.js';
import * as db from './zin26Db.js';
import { Zin26Error } from './zin26Db.js';
import { getAdminContext } from '../config/requestContext.js';
import { latestAt, logAction } from './auditService.js';
import { publicView } from './registrationState.js';
import { sendSimpleEmail } from './emailService.js';

export const LINEUP_REOPEN = 'LINEUP_REOPEN';

const _eventRegOverrides = {};

export function __setEventRegOverrides(overrides = {}) {
  Object.assign(_eventRegOverrides, overrides);
}

export function __resetEventRegOverrides() {
  for (const k of Object.keys(_eventRegOverrides)) {
    delete _eventRegOverrides[k];
  }
}

export async function heldEventCodes(userId) {
  if (_eventRegOverrides.heldEventCodes) {
    return _eventRegOverrides.heldEventCodes(userId);
  }
  const rows = await db.select(
    'registrations',
    `select=event_code&user_id=eq.${userId}&status=neq.CANCELLED`
  );
  return rows.map((r) => r.event_code);
}

export async function capacityMap() {
  if (_eventRegOverrides.capacityMap) {
    return _eventRegOverrides.capacityMap();
  }
  const [events, rows] = await Promise.all([
    db.select('events', 'select=code,capacity,is_active,max_team'),
    db.select('registrations', 'select=event_code,team_id&status=neq.CANCELLED'),
  ]);

  const heads = {};
  const teams = {};
  const teamless = {};

  for (const row of rows) {
    const code = row.event_code;
    heads[code] = (heads[code] || 0) + 1;
    const teamId = row.team_id;
    if (teamId) {
      if (!teams[code]) teams[code] = new Set();
      teams[code].add(teamId);
    } else {
      teamless[code] = (teamless[code] || 0) + 1;
    }
  }

  const out = {};
  for (const e of events) {
    const code = e.code;
    const cap = e.capacity;
    if (cap === null || cap === undefined) {
      out[code] = null;
      continue;
    }
    const counted =
      (e.max_team || 1) > 1
        ? (teams[code]?.size || 0) + (teamless[code] || 0)
        : heads[code] || 0;
    out[code] = Math.max(cap - counted, 0);
  }
  return out;
}

function isoUtc(when) {
  return new Date(when).toISOString();
}

export async function lineupReopenedAt(userId) {
  const at = await latestAt(LINEUP_REOPEN, 'participant', userId);
  if (!at) return null;
  const parsed = new Date(at);
  return Number.isNaN(parsed.getTime()) ? at : isoUtc(parsed);
}

export async function reopenLineup(userId, reason) {
  const admin = getAdminContext();
  if (!admin) {
    return {
      success: false,
      error_code: 'NO_ADMIN_CONTEXT',
      message: 'A reopen has to be made by a signed-in admin.',
    };
  }
  const participant = await db.selectOne(
    'participants',
    `select=user_id,name&user_id=eq.${db.enc(userId)}`
  );
  if (!participant) {
    return { success: false, error_code: 'NOT_FOUND', message: `${userId} not found.` };
  }

  const written = await logAction(LINEUP_REOPEN, 'participant', userId, {
    reason,
    detail: { name: participant.name },
  });
  const at = written ? await lineupReopenedAt(userId) : null;
  if (!at) {
    return {
      success: false,
      error_code: 'AUDIT_WRITE_FAILED',
      message: `The reopen for ${userId} was not saved - try again.`,
    };
  }
  return {
    success: true,
    user_id: userId,
    name: participant.name,
    reopened_at: at,
    message:
      `Event picking reopened for ${participant.name} - they see the ` +
      'event list again the next time they open their dashboard.',
  };
}

export async function getDashboard(userId) {
  const participant = await db.selectOne(
    'participants',
    `select=user_id,name,email,payment_status,master_qr_token,food_preference&user_id=eq.${userId}`
  );
  if (!participant) {
    return { success: false, error_code: 'NOT_FOUND', message: 'Participant not found.' };
  }

  const regs = await db.select(
    'registrations',
    `select=reg_id,event_code,status,team_id&user_id=eq.${userId}&status=neq.CANCELLED`
  );

  const teamIds = regs.map((r) => r.team_id).filter(Boolean);
  const teamNames = {};
  if (teamIds.length > 0) {
    const joined = teamIds.join(',');
    const teamRows = await db.select('teams', `select=team_id,team_name&team_id=in.(${joined})`);
    for (const t of teamRows) {
      teamNames[t.team_id] = t.team_name;
    }
  }

  const held = regs.map((r) => r.event_code);
  const countedUsed = held.filter(
    (c) => c in rules.EVENTS && rules.EVENTS[c].counts_toward_limit
  ).length;

  const [capacity, pubParticipant, invites, reopenedAt] = await Promise.all([
    capacityMap(),
    publicView(participant),
    pendingInvites(userId),
    lineupReopenedAt(userId),
  ]);

  const registrations = regs.map((r) => ({
    reg_id: r.reg_id,
    event_code: r.event_code,
    event_name: r.event_code in rules.EVENTS ? rules.EVENTS[r.event_code].name : r.event_code,
    status: r.status,
    team_id: r.team_id ?? null,
    team_name: teamNames[r.team_id || ''] ?? null,
  }));

  return {
    success: true,
    participant: pubParticipant,
    registrations,
    counted_used: countedUsed,
    counted_max: rules.DEFAULT_CONFIG.max_counted_events,
    capacity,
    catalog: rules.evaluateCatalog({
      payment_status: participant.payment_status,
      existing: held,
      capacity_by_event: capacity,
    }),
    pending_invites: invites,
    lineup_reopened_at: reopenedAt,
  };
}

export async function publicStatus() {
  const [capacity, eventRows] = await Promise.all([
    capacityMap(),
    db.select('events', 'select=code,is_active'),
  ]);
  const rows = Object.fromEntries(eventRows.map((r) => [r.code, r]));
  const now = new Date();

  const events = [];
  for (const [code, event] of Object.entries(rules.EVENTS)) {
    const row = rows[code];
    const left = capacity[code] ?? null;
    const closedByAdmin = Boolean(row) && row.is_active === false;
    const pastClose = now > new Date(event.reg_closes_at);
    events.push({
      code,
      open: !closedByAdmin && !pastClose,
      closed_by_organisers: closedByAdmin,
      full: left !== null && left <= 0,
      seats_left: left,
    });
  }
  return { success: true, events };
}

export async function pendingInvites(userId) {
  if (_eventRegOverrides.pendingInvites) {
    return _eventRegOverrides.pendingInvites(userId);
  }
  const rows = await db.select(
    'team_members',
    `select=team_id,invited_at&user_id=eq.${userId}&accept_status=eq.PENDING`
  );
  if (!rows.length) return [];

  const joined = rows.map((r) => r.team_id).join(',');
  const teamRows = await db.select(
    'teams',
    `select=team_id,team_name,event_code,captain_user_id,status&team_id=in.(${joined})`
  );
  const teams = Object.fromEntries(teamRows.map((t) => [t.team_id, t]));

  const captainIds = [...new Set(Object.values(teams).map((t) => t.captain_user_id))];
  const captains = {};
  if (captainIds.length > 0) {
    const capRows = await db.select(
      'participants',
      `select=user_id,name&user_id=in.(${captainIds.join(',')})`
    );
    for (const p of capRows) captains[p.user_id] = p.name;
  }

  const invites = [];
  for (const r of rows) {
    const team = teams[r.team_id];
    if (!team || team.status === 'CANCELLED') continue;
    invites.push({
      team_id: team.team_id,
      team_name: team.team_name,
      event_code: team.event_code,
      event_name:
        team.event_code in rules.EVENTS ? rules.EVENTS[team.event_code].name : team.event_code,
      captain_user_id: team.captain_user_id,
      captain_name: captains[team.captain_user_id] || '',
      invited_at: r.invited_at,
    });
  }
  return invites;
}

export async function registerIndividual(userId, eventCode, confirmWarnings = false) {
  const participant = await db.selectOne(
    'participants',
    `select=user_id,name,email,payment_status,master_qr_token&user_id=eq.${userId}`
  );
  if (!participant) {
    return { success: false, error_code: 'NOT_FOUND', message: 'Participant not found.' };
  }

  const event = rules.EVENTS[eventCode];
  if (!event) {
    return { success: false, error_code: 'UNKNOWN_EVENT', message: 'Unknown event.' };
  }

  if (event.min_team > 1) {
    const rng =
      event.min_team === event.max_team
        ? String(event.min_team)
        : `${event.min_team}-${event.max_team}`;
    return {
      success: false,
      error_code: 'TEAM_EVENT',
      message: `${event.name} needs a team of ${rng} — use the team registration flow.`,
    };
  }

  const [capacity, existing] = await Promise.all([capacityMap(), heldEventCodes(userId)]);
  const decision = rules.canRegister({
    payment_status: participant.payment_status,
    event_code: eventCode,
    existing,
    remaining_capacity: capacity[eventCode] ?? null,
  });

  if (!decision.ok) {
    return {
      success: false,
      error_code: decision.code,
      rule: decision.rule,
      message: decision.message,
    };
  }

  if (decision.warnings.length > 0 && !confirmWarnings) {
    return {
      success: false,
      error_code: 'CONFIRMATION_REQUIRED',
      message: decision.warnings[0].message,
      warnings: decision.warnings.map((w) => w.message),
    };
  }

  const regId = await (_eventRegOverrides.rpcRegister || rpcRegister)(userId, eventCode);
  return {
    success: true,
    reg_id: regId,
    event_code: eventCode,
    message: `You're registered for ${event.name}.`,
  };
}

export async function cancelRegistration(userId, eventCode) {
  const event = rules.EVENTS[eventCode];
  if (!event) {
    return { success: false, error_code: 'UNKNOWN_EVENT', message: 'Unknown event.' };
  }

  const reg = await db.selectOne(
    'registrations',
    `select=reg_id,team_id,status&user_id=eq.${userId}&event_code=eq.${eventCode}&status=neq.CANCELLED`
  );
  if (!reg) {
    return {
      success: false,
      error_code: 'NOT_REGISTERED',
      message: `You are not registered for ${event.name}.`,
    };
  }

  const decision = rules.canCancel({
    event_code: eventCode,
    existing: await heldEventCodes(userId),
  });
  if (!decision.ok) {
    return {
      success: false,
      error_code: decision.code,
      rule: decision.rule,
      message: decision.message,
    };
  }

  if (reg.team_id) {
    const team = await db.selectOne(
      'teams',
      `select=captain_user_id&team_id=eq.${reg.team_id}`
    );
    if (team && team.captain_user_id !== userId) {
      return {
        success: false,
        error_code: 'NOT_CAPTAIN',
        message: 'Only the team captain can cancel this registration.',
      };
    }
  }

  const moved = await (_eventRegOverrides.rpcCancel || rpcCancel)(userId, eventCode, event.name);
  return {
    success: true,
    event_code: eventCode,
    cancelled: moved,
    message: reg.team_id
      ? `${event.name} team cancelled for every member.`
      : `${event.name} cancelled. The seat has been returned.`,
  };
}

export async function rpcCancel(userId, eventCode, eventName) {
  if (_eventRegOverrides.rpcCancel) {
    return _eventRegOverrides.rpcCancel(userId, eventCode, eventName);
  }
  const r = await db.httpRequest(`${db.SUPABASE_URL}/rest/v1/rpc/cancel_participant_event`, {
    method: 'POST',
    headers: db.writeHeaders(),
    body: JSON.stringify({ p_user_id: userId, p_event_code: eventCode }),
  });

  if (r.status === 200 || r.status === 201) {
    let value = r.json();
    if (Array.isArray(value)) value = value.length > 0 ? value[0] : 0;
    const moved = Number.parseInt(value || 0, 10);
    if (moved === 0) {
      throw new Zin26Error(
        `${eventName} was not cancelled — nothing changed in the database. Reload the page and try again.`,
        409,
        'CANCEL_FAILED'
      );
    }
    return moved;
  }

  const body = r.text || '';
  if (body.includes('PGRST202') || r.status === 404) {
    console.log(
      '[event_registration] zin26.cancel_participant_event is missing - apply supabase/migrations/013; falling back to PATCH'
    );
    return cancelByPatch(userId, eventCode, eventName);
  }
  if (body.includes('ZIN26_NOT_REGISTERED')) {
    throw new Zin26Error(`You are not registered for ${eventName}.`, 404, 'NOT_REGISTERED');
  }
  if (body.includes('ZIN26_NOT_CAPTAIN')) {
    throw new Zin26Error('Only the team captain can cancel this registration.', 403, 'NOT_CAPTAIN');
  }
  throw new Zin26Error(
    `could not cancel - is migration 013 applied? HTTP ${r.status} ${body.slice(0, 200)}`
  );
}

async function cancelByPatch(userId, eventCode, eventName) {
  const reg = await db.selectOne(
    'registrations',
    `select=reg_id,team_id&user_id=eq.${userId}&event_code=eq.${eventCode}&status=neq.CANCELLED`
  );
  if (!reg) {
    throw new Zin26Error(`You are not registered for ${eventName}.`, 404, 'NOT_REGISTERED');
  }

  const now = new Date().toISOString();
  let rows;
  if (reg.team_id) {
    rows = await db.update(
      'registrations',
      `team_id=eq.${reg.team_id}&status=neq.CANCELLED`,
      { status: 'CANCELLED', cancelled_at: now }
    );
    await db.update('teams', `team_id=eq.${reg.team_id}`, {
      status: 'CANCELLED',
      updated_at: now,
    });
  } else {
    rows = await db.update(
      'registrations',
      `reg_id=eq.${reg.reg_id}&status=neq.CANCELLED`,
      { status: 'CANCELLED', cancelled_at: now }
    );
  }

  if (!rows || rows.length === 0) {
    throw new Zin26Error(`${eventName} was already cancelled. Reload the page.`, 409, 'NOT_REGISTERED');
  }
  return rows.length;
}

export async function rpcRegister(
  userId,
  eventCode,
  { team_id = null, status = 'CONFIRMED', source = 'ONLINE' } = {}
) {
  if (_eventRegOverrides.rpcRegister) {
    return _eventRegOverrides.rpcRegister(userId, eventCode, { team_id, status, source });
  }
  const r = await db.httpRequest(`${db.SUPABASE_URL}/rest/v1/rpc/register_participant_event`, {
    method: 'POST',
    headers: db.writeHeaders(),
    body: JSON.stringify({
      p_user_id: userId,
      p_event_code: eventCode,
      p_team_id: team_id,
      p_source: source,
      p_status: status,
    }),
  });

  if (r.status === 200 || r.status === 201) {
    let value = r.json();
    if (Array.isArray(value)) value = value.length > 0 ? value[0] : '';
    return String(value);
  }

  const body = r.text || '';
  if (body.includes('ZIN26_EVENT_FULL')) {
    throw new Zin26Error('Event full', 409, 'EVENT_FULL');
  }
  if (body.includes('ZIN26_ALREADY_REGISTERED')) {
    throw new Zin26Error('Already registered', 409, 'ALREADY_REGISTERED');
  }
  if (body.includes('ZIN26_EVENT_UNKNOWN')) {
    throw new Zin26Error('Unknown event', 404, 'UNKNOWN_EVENT');
  }
  if (body.includes('23505')) {
    throw new Zin26Error('Already registered', 409, 'ALREADY_REGISTERED');
  }
  throw new Zin26Error(
    `could not register - is migration 012 applied? HTTP ${r.status} ${body.slice(0, 200)}`
  );
}

export async function confirmLineup(userId) {
  const participant = await db.selectOne(
    'participants',
    `select=user_id,name,email,payment_status,master_qr_token&user_id=eq.${userId}`
  );
  if (!participant) {
    return { success: false, error_code: 'NOT_FOUND', message: 'Participant not found.' };
  }

  const held = await heldEventCodes(userId);
  if (!held.length) {
    return {
      success: false,
      error_code: 'NO_EVENTS',
      message: 'Pick at least one event before confirming.',
    };
  }

  const sent = await sendLineupConfirmation(participant, held);
  return {
    success: true,
    confirmed_at: isoUtc(new Date()),
    event_count: held.length,
    email_sent: sent,
    message: sent
      ? 'Your events are confirmed - we have emailed the list to you.'
      : 'Your events are confirmed. The email could not be sent just now.',
  };
}

async function sendLineupConfirmation(participant, eventCodes) {
  if (_eventRegOverrides.sendLineupConfirmation) {
    return _eventRegOverrides.sendLineupConfirmation(participant, eventCodes);
  }
  try {
    const names = eventCodes.filter((c) => c in rules.EVENTS).map((c) => rules.EVENTS[c].name);
    const items = names.map((n) => `<li>${n}</li>`).join('');
    return await sendSimpleEmail(
      participant.email,
      'Zinnia 2026 - your events are confirmed',
      `<p>Hi ${participant.name || ''},</p>` +
        `<p>Your events are confirmed:</p><ul>${items}</ul>` +
        `<p>Your UserID is <strong>${participant.user_id}</strong>. Bring the master QR ` +
        'from your registration email - the same pass works at the gate, at every event ' +
        'desk and at the food counter.</p>'
    );
  } catch (e) {
    console.log(
      `[event_registration] line-up email failed for ${participant.user_id}: ${e?.name || 'Error'}: ${e?.message || e}`
    );
    return false;
  }
}
