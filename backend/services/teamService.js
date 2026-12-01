/**
 * Zinnia 2026 — Phase 5: team events (doc §4.3, R8-R10, D2).
 */

import crypto from 'node:crypto';
import * as regs from './eventRegistrationService.js';
import * as rules from './rulesEngine.js';
import * as db from './zin26Db.js';
import { Zin26Error } from './zin26Db.js';
import { isValidUserId } from './participantService.js';

export const ACCEPT_TIMEOUT_HOURS = 24;

export const TEAM_ID_PREFIX = {
  PAPER_PRESENTATION: 'PP',
  GADGET_CODES: 'GC',
  BORDERLAND: 'BL',
  THINK_STRIKE_WIN: 'TS',
  PLOT_TWIST: 'PT',
};

const _TEAM_ID_ATTEMPTS = 8;

function nowIso() {
  return new Date().toISOString();
}

export async function lookupTeammate(requesterId, userId, eventCode) {
  const uid = (userId || '').trim().toUpperCase();
  const event = rules.EVENTS[eventCode];

  if (!event) {
    return { success: false, error_code: 'UNKNOWN_EVENT', message: 'Unknown event.' };
  }
  if (!uid) {
    return { success: false, error_code: 'VALIDATION_ERROR', message: 'Enter a UserID.' };
  }
  if (!isValidUserId(uid)) {
    return {
      success: false,
      error_code: 'INVALID_USER_ID',
      message: 'That UserID does not look right — check the spelling.',
    };
  }

  const participant = await db.selectOne(
    'participants',
    `select=user_id,name,college,payment_status&user_id=eq.${uid}`
  );
  if (!participant) {
    return {
      success: false,
      error_code: 'NOT_FOUND',
      message: `No participant with UserID ${uid}.`,
    };
  }

  if (uid === requesterId) {
    return {
      success: true,
      user_id: uid,
      name: participant.name,
      college: participant.college,
      blocked_reason: 'You are already the captain of this team.',
      blocked_rule: 'R9',
    };
  }

  const [held, capacity] = await Promise.all([regs.heldEventCodes(uid), regs.capacityMap()]);
  const decision = rules.canRegister({
    payment_status: participant.payment_status,
    event_code: eventCode,
    existing: held,
    remaining_capacity: capacity[eventCode] ?? null,
  });

  return {
    success: true,
    user_id: uid,
    name: participant.name,
    college: participant.college,
    blocked_reason: decision.ok ? null : decision.message,
    blocked_rule: decision.ok ? null : decision.rule,
  };
}

export async function createTeam(
  captainId,
  eventCode,
  teamName,
  memberUserIds,
  confirmWarnings = false,
  topic = ''
) {
  const event = rules.EVENTS[eventCode];
  if (!event) {
    return { success: false, error_code: 'UNKNOWN_EVENT', message: 'Unknown event.' };
  }
  if (event.max_team <= 1) {
    return {
      success: false,
      error_code: 'NOT_A_TEAM_EVENT',
      message: `${event.name} is an individual event.`,
    };
  }

  const cleanName = (teamName || '').trim();
  if (!cleanName) {
    return {
      success: false,
      error_code: 'VALIDATION_ERROR',
      field: 'team_name',
      message: 'Give your team a name.',
    };
  }

  const cleanTopic = rules.TOPIC_EVENTS.has(eventCode) ? (topic || '').trim() : '';
  if (rules.TOPIC_EVENTS.has(eventCode)) {
    if (!cleanTopic) {
      return {
        success: false,
        error_code: 'VALIDATION_ERROR',
        field: 'topic',
        message: 'Tell us the topic your team will present.',
      };
    }
    if (cleanTopic.length > rules.TOPIC_MAX_LEN) {
      return {
        success: false,
        error_code: 'VALIDATION_ERROR',
        field: 'topic',
        message: `Keep the topic under ${rules.TOPIC_MAX_LEN} characters.`,
      };
    }
  }

  const ids = [captainId];
  for (const raw of memberUserIds || []) {
    const uid = (raw || '').trim().toUpperCase();
    if (uid && !ids.includes(uid)) ids.push(uid);
  }

  const participants = await _loadParticipants(ids);
  const missing = ids.filter((uid) => !(uid in participants));
  if (missing.length > 0) {
    return {
      success: false,
      error_code: 'NOT_FOUND',
      message: `No participant with UserID ${missing[0]}.`,
      user_id: missing[0],
    };
  }

  const [capacity, heldList] = await Promise.all([
    regs.capacityMap(),
    Promise.all(ids.map((uid) => regs.heldEventCodes(uid))),
  ]);

  const membersForRules = ids.map((uid, i) => ({
    user_id: uid,
    payment_status: participants[uid].payment_status,
    existing: heldList[i],
  }));

  const decision = rules.canRegisterTeam({
    event_code: eventCode,
    members: membersForRules,
    remaining_capacity: capacity[eventCode] ?? null,
  });
  if (!decision.ok) {
    return {
      success: false,
      error_code: decision.code,
      rule: decision.rule,
      message: decision.message,
      user_id: decision.user_id || null,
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

  const teamRows = await _insertTeam(eventCode, cleanName, captainId, cleanTopic);
  if (!teamRows || teamRows.length === 0) {
    throw new Zin26Error('team insert returned nothing');
  }
  const teamId = teamRows[0].team_id;

  try {
    const respondedAt = nowIso();
    await db.insert(
      'team_members',
      ids.map((uid) => ({
        team_id: teamId,
        user_id: uid,
        role: uid === captainId ? 'CAPTAIN' : 'MEMBER',
        accept_status: uid === captainId ? 'ACCEPTED' : 'PENDING',
        responded_at: uid === captainId ? respondedAt : null,
      }))
    );

    for (const uid of ids) {
      await regs.rpcRegister(uid, eventCode, {
        team_id: teamId,
        status: 'PENDING_ACCEPTANCE',
      });
    }
  } catch (e) {
    if (e instanceof Zin26Error) {
      await _hardDeleteTeam(teamId);
    }
    throw e;
  }

  return { success: true, ...(await _teamView(teamId)) };
}

export async function respondToInvite(userId, teamId, accept) {
  const membership = await db.selectOne(
    'team_members',
    `select=*&team_id=eq.${teamId}&user_id=eq.${userId}`
  );
  if (!membership) {
    return {
      success: false,
      error_code: 'NOT_FOUND',
      message: 'No invitation for you on that team.',
    };
  }

  const team = await db.selectOne('teams', `select=*&team_id=eq.${teamId}`);
  if (!team || team.status === 'CANCELLED') {
    return {
      success: false,
      error_code: 'TEAM_CANCELLED',
      message: 'That team no longer exists.',
    };
  }

  if (membership.accept_status !== 'PENDING') {
    return {
      success: false,
      error_code: 'ALREADY_RESPONDED',
      message: `You already ${membership.accept_status.toLowerCase()} this invitation.`,
    };
  }

  const now = nowIso();
  await db.update('team_members', `team_id=eq.${teamId}&user_id=eq.${userId}`, {
    accept_status: accept ? 'ACCEPTED' : 'DECLINED',
    responded_at: now,
  });

  if (!accept) {
    await db.update(
      'registrations',
      `team_id=eq.${teamId}&user_id=eq.${userId}&status=neq.CANCELLED`,
      { status: 'CANCELLED', cancelled_at: now }
    );
    return {
      success: true,
      team_id: teamId,
      status: 'DECLINED',
      message: 'Invitation declined. The captain can pick someone else.',
    };
  }

  const outstanding = await db.count(
    'team_members',
    `select=user_id&team_id=eq.${teamId}&accept_status=neq.ACCEPTED`
  );
  if (outstanding === 0) {
    const confirmed = await rpcConfirmTeam(teamId);
    return {
      success: true,
      team_id: teamId,
      status: 'CONFIRMED',
      message: `Everyone accepted — your team is confirmed (${confirmed} members).`,
    };
  }

  return {
    success: true,
    team_id: teamId,
    status: 'PENDING_ACCEPTANCE',
    message: `Accepted. Waiting on ${outstanding} more teammate${outstanding !== 1 ? 's' : ''}.`,
  };
}

export async function swapMember(captainId, teamId, outUserId, inUserId) {
  const outUid = (outUserId || '').trim().toUpperCase();
  const inUid = (inUserId || '').trim().toUpperCase();

  const team = await db.selectOne('teams', `select=*&team_id=eq.${teamId}`);
  if (!team) return { success: false, error_code: 'NOT_FOUND', message: 'Team not found.' };
  if (team.captain_user_id !== captainId) {
    return {
      success: false,
      error_code: 'NOT_CAPTAIN',
      message: 'Only the captain can change the team.',
    };
  }
  if (team.status === 'CANCELLED') {
    return {
      success: false,
      error_code: 'TEAM_CANCELLED',
      message: 'That team no longer exists.',
    };
  }

  const outgoing = await db.selectOne(
    'team_members',
    `select=*&team_id=eq.${teamId}&user_id=eq.${outUid}`
  );
  if (!outgoing) {
    return {
      success: false,
      error_code: 'NOT_FOUND',
      message: `${outUid} is not on this team.`,
    };
  }
  if (outgoing.role === 'CAPTAIN') {
    return {
      success: false,
      error_code: 'CANNOT_SWAP_CAPTAIN',
      message: 'The captain cannot be swapped out. Cancel the team instead.',
    };
  }

  const invitedAt = new Date(outgoing.invited_at);
  const timedOut = (Date.now() - invitedAt.getTime()) / 1000 >= ACCEPT_TIMEOUT_HOURS * 3600;

  if (outgoing.accept_status === 'ACCEPTED') {
    return {
      success: false,
      error_code: 'ALREADY_ACCEPTED',
      message: `${outUid} has already accepted and cannot be swapped out.`,
    };
  }
  if (outgoing.accept_status === 'PENDING' && !timedOut) {
    return {
      success: false,
      error_code: 'STILL_WAITING',
      message: `${outUid} still has time to respond. You can swap them out ${ACCEPT_TIMEOUT_HOURS}h after the invitation.`,
    };
  }

  const incoming = await db.selectOne(
    'participants',
    `select=user_id,name,college,email,payment_status&user_id=eq.${inUid}`
  );
  if (!incoming) {
    return {
      success: false,
      error_code: 'NOT_FOUND',
      message: `No participant with UserID ${inUid}.`,
    };
  }

  const existingMember = await db.selectOne(
    'team_members',
    `select=user_id&team_id=eq.${teamId}&user_id=eq.${inUid}`
  );
  if (existingMember) {
    return {
      success: false,
      error_code: 'DUPLICATE_MEMBER',
      message: `${inUid} is already on this team.`,
    };
  }

  const [existing, capacity] = await Promise.all([
    regs.heldEventCodes(inUid),
    regs.capacityMap(),
  ]);
  const decision = rules.canRegister({
    payment_status: incoming.payment_status,
    event_code: team.event_code,
    existing,
    remaining_capacity: capacity[team.event_code] ?? null,
  });
  if (!decision.ok) {
    return {
      success: false,
      error_code: decision.code,
      rule: decision.rule,
      message: `${inUid}: ${decision.message}`,
      user_id: inUid,
    };
  }

  const now = nowIso();
  await db.update(
    'registrations',
    `team_id=eq.${teamId}&user_id=eq.${outUid}&status=neq.CANCELLED`,
    { status: 'CANCELLED', cancelled_at: now }
  );
  await db.del('team_members', `team_id=eq.${teamId}&user_id=eq.${outUid}`);

  await db.insert('team_members', {
    team_id: teamId,
    user_id: inUid,
    role: 'MEMBER',
    accept_status: 'PENDING',
  });
  await regs.rpcRegister(inUid, team.event_code, {
    team_id: teamId,
    status: 'PENDING_ACCEPTANCE',
  });

  return { success: true, ...(await _teamView(teamId)) };
}

export async function myTeams(userId) {
  const memberships = await db.select('team_members', `select=team_id&user_id=eq.${userId}`);
  const teamIds = memberships.map((m) => m.team_id);

  let teamsList = [];
  if (teamIds.length > 0) {
    const joined = teamIds.join(',');
    const rows = await db.select(
      'teams',
      `select=team_id&team_id=in.(${joined})&status=neq.CANCELLED`
    );
    teamsList = await Promise.all(rows.map((r) => _teamView(r.team_id)));
  }

  return {
    success: true,
    teams: teamsList,
    invites: await regs.pendingInvites(userId),
  };
}

export async function cancelTeam(captainId, teamId) {
  const team = await db.selectOne('teams', `select=*&team_id=eq.${teamId}`);
  if (!team) return { success: false, error_code: 'NOT_FOUND', message: 'Team not found.' };
  if (team.captain_user_id !== captainId) {
    return {
      success: false,
      error_code: 'NOT_CAPTAIN',
      message: 'Only the captain can cancel the team.',
    };
  }
  if (team.status === 'CANCELLED') {
    return {
      success: false,
      error_code: 'TEAM_CANCELLED',
      message: 'That team is already cancelled.',
    };
  }

  const eventCode = team.event_code;
  const members = await db.select('team_members', `select=user_id&team_id=eq.${teamId}`);

  for (const m of members) {
    const decision = rules.canCancel({
      event_code: eventCode,
      existing: await regs.heldEventCodes(m.user_id),
    });
    if (decision.ok) continue;
    return {
      success: false,
      error_code: decision.code,
      rule: decision.rule,
      message: `${m.user_id}: ${decision.message}`,
      user_id: m.user_id,
    };
  }

  const now = nowIso();
  await db.update('registrations', `team_id=eq.${teamId}&status=neq.CANCELLED`, {
    status: 'CANCELLED',
    cancelled_at: now,
  });
  await db.update('teams', `team_id=eq.${teamId}`, {
    status: 'CANCELLED',
    updated_at: now,
  });

  return {
    success: true,
    team_id: teamId,
    message: `${rules.EVENTS[eventCode].name} team cancelled for every member.`,
  };
}

export async function _loadParticipants(ids) {
  if (!ids || ids.length === 0) return {};
  const joined = ids.join(',');
  const rows = await db.select(
    'participants',
    `select=user_id,name,college,email,payment_status&user_id=in.(${joined})`
  );
  return Object.fromEntries(rows.map((r) => [r.user_id, r]));
}

export async function _teamView(teamId) {
  const team = await db.selectOne('teams', `select=*&team_id=eq.${teamId}`);
  if (!team) {
    throw new Zin26Error('team disappeared', 404, 'NOT_FOUND');
  }

  const rows = await db.select('team_members', `select=*&team_id=eq.${teamId}`);
  const people = await _loadParticipants(rows.map((r) => r.user_id));
  const event = rules.EVENTS[team.event_code];

  return {
    team_id: team.team_id,
    team_name: team.team_name,
    event_code: team.event_code,
    event_name: event ? event.name : team.event_code,
    status: team.status,
    captain_user_id: team.captain_user_id,
    topic: team.topic ?? null,
    created_at: team.created_at,
    members: rows.map((r) => ({
      user_id: r.user_id,
      name: people[r.user_id]?.name || '',
      college: people[r.user_id]?.college || '',
      role: r.role,
      accept_status: r.accept_status,
      invited_at: r.invited_at,
    })),
  };
}

export async function _hardDeleteTeam(teamId) {
  try {
    await db.del('registrations', `team_id=eq.${teamId}`);
    await db.del('team_members', `team_id=eq.${teamId}`);
    await db.del('teams', `team_id=eq.${teamId}`);
  } catch (e) {
    console.log(`[team_service] cleanup of half-built team ${teamId} failed: ${e?.message || e}`);
  }
}

async function rpcConfirmTeam(teamId) {
  const r = await db.httpRequest(`${db.SUPABASE_URL}/rest/v1/rpc/confirm_team`, {
    method: 'POST',
    headers: db.writeHeaders(),
    body: JSON.stringify({ p_team_id: teamId }),
  });

  if (r.status === 200 || r.status === 201) {
    let value = r.json();
    if (Array.isArray(value)) value = value.length > 0 ? value[0] : 0;
    return Number.parseInt(value || 0, 10);
  }

  const body = r.text || '';
  if (body.includes('ZIN26_TEAM_NOT_READY')) {
    throw new Zin26Error('Not every member has accepted yet.', 409, 'TEAM_NOT_READY');
  }
  if (body.includes('ZIN26_TEAM_UNKNOWN')) {
    throw new Zin26Error('Team not found.', 404, 'NOT_FOUND');
  }
  throw new Zin26Error(
    `could not confirm team - is migration 012 applied? HTTP ${r.status} ${body.slice(0, 200)}`
  );
}

function newTeamId(eventCode) {
  const prefix = TEAM_ID_PREFIX[eventCode] || eventCode.slice(0, 2).toUpperCase();
  const num = crypto.randomInt(0, 9999) + 1;
  return `ZIN26-${prefix}${String(num).padStart(4, '0')}`;
}

export async function _insertTeam(
  eventCode,
  teamName,
  captainId,
  topic = '',
  status = 'PENDING_ACCEPTANCE'
) {
  let last = null;
  for (let i = 0; i < _TEAM_ID_ATTEMPTS; i += 1) {
    try {
      return await db.insert('teams', {
        team_id: newTeamId(eventCode),
        event_code: eventCode,
        team_name: teamName,
        captain_user_id: captainId,
        status,
        ...(topic ? { topic } : {}),
      });
    } catch (e) {
      if (!(e instanceof Zin26Error) || e.code !== 'DUPLICATE') throw e;
      last = e;
    }
  }
  throw new Zin26Error(
    `could not allocate a team id for ${eventCode} after ${_TEAM_ID_ATTEMPTS} attempts: ${last?.message || ''}`
  );
}
