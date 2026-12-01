/**
 * Zinnia 2026 — on-spot registration desk (admin panel).
 */

import '../config/env.js';
import * as regs from './eventRegistrationService.js';
import * as rules from './rulesEngine.js';
import * as teams from './teamService.js';
import * as db from './zin26Db.js';
import { Zin26Error } from './zin26Db.js';
import { logAction } from './auditService.js';
import { EMAIL_RE, isValidUserId, _nextUserId, _validateDetails } from './participantService.js';
import { sendMasterQrEmail } from './emailService.js';
import * as pending from './pendingRegistration.js';

export const ON_SPOT_FEE = Number.parseInt(process.env.ON_SPOT_REGISTRATION_FEE || '300', 10);
export const SPOT_NOTE_PREFIX = 'ON-SPOT';
export const PAYMENT_METHODS = { CASH: 'Cash', UPI: 'UPI' };

const _SPOT_NOTE_RE = new RegExp(
  `^${SPOT_NOTE_PREFIX} \\| (${Object.values(PAYMENT_METHODS).join('|')}) \\| collected by `
);

export const PARTICIPANT_FIELDS =
  'user_id,name,email,phone,college,department,year,food_preference,' +
  'payment_status,master_qr_token,created_at';

export const EVENT_FIELDS = 'code,name,is_active,capacity,max_team,reg_closes_at';
export const DESK_SLOTS = [1, 2, 3, 4, 5, 6, 7, 8, 9];
export const DESK_ROLE = 'SPOT_DESK';

const _spotOverrides = {};

export function __setSpotOverrides(overrides = {}) {
  Object.assign(_spotOverrides, overrides);
}

export function __resetSpotOverrides() {
  for (const k of Object.keys(_spotOverrides)) {
    delete _spotOverrides[k];
  }
}

export function isSpotNote(note) {
  return _SPOT_NOTE_RE.test(String(note || ''));
}

async function together(calls) {
  const entries = Object.entries(calls);
  if (entries.length === 0) return {};
  const results = await Promise.all(entries.map(([, fn]) => fn()));
  const out = {};
  for (let i = 0; i < entries.length; i += 1) {
    out[entries[i][0]] = results[i];
  }
  return out;
}

function nowIso() {
  return _spotOverrides.nowIso ? _spotOverrides.nowIso() : new Date().toISOString();
}

function nowDate() {
  return _spotOverrides.nowDate ? _spotOverrides.nowDate() : new Date();
}

function fail(code, message, extra = {}) {
  return { success: false, error_code: code, message, ...extra };
}

function normaliseUserId(userId) {
  return String(userId || '').trim().toUpperCase();
}

async function getParticipant(userId) {
  return db.selectOne(
    'participants',
    `select=${PARTICIPANT_FIELDS}&user_id=eq.${db.enc(userId)}`
  );
}

async function eventRow(eventCode) {
  return db.selectOne('events', `select=${EVENT_FIELDS}&code=eq.${db.enc(eventCode)}`);
}

function closedByAdmin(event) {
  return Boolean(event) && event.is_active === false;
}

async function liveRows(eventCode, fields) {
  return db.select(
    'registrations',
    `select=${fields}&event_code=eq.${db.enc(eventCode)}&status=neq.CANCELLED&order=reg_id.asc`
  );
}

async function remainingSeats(event) {
  if (_spotOverrides._remainingSeats) {
    return _spotOverrides._remainingSeats(event);
  }
  if (!event || event.capacity === null || event.capacity === undefined) return null;
  let used;
  if ((event.max_team || 1) > 1) {
    const rows = await liveRows(event.code, 'team_id');
    const distinctTeams = new Set(rows.map((r) => r.team_id).filter(Boolean));
    const teamless = rows.filter((r) => !r.team_id).length;
    used = distinctTeams.size + teamless;
  } else {
    used = (await liveRows(event.code, 'reg_id')).length;
  }
  return Math.max(Number.parseInt(event.capacity, 10) - used, 0);
}

async function withinCapacity(event, regId, teamId) {
  const cap = event.capacity;
  if (cap === null || cap === undefined) return true;
  let order;
  let mine;
  if ((event.max_team || 1) > 1) {
    order = [];
    const seen = new Set();
    for (const r of await liveRows(event.code, 'reg_id,team_id')) {
      const key = r.team_id || `reg:${r.reg_id}`;
      if (!seen.has(key)) {
        seen.add(key);
        order.push(key);
      }
    }
    mine = teamId || `reg:${regId}`;
  } else {
    order = (await liveRows(event.code, 'reg_id')).map((r) => String(r.reg_id));
    mine = String(regId);
  }
  const idx = order.indexOf(mine);
  return idx !== -1 && idx < Number.parseInt(cap, 10);
}

function personView(p) {
  return {
    user_id: p.user_id,
    name: p.name,
    email: p.email,
    phone: p.phone,
    college: p.college,
    department: p.department,
    year: p.year,
    food_preference: p.food_preference,
    payment_status: p.payment_status,
    created_at: p.created_at,
  };
}

function decisionError(decision) {
  return fail(decision.code, decision.message, {
    rule: decision.rule,
    ...(decision.user_id ? { user_id: decision.user_id } : {}),
  });
}

async function sendPassEmail(participant, onSpot = true) {
  try {
    const res = await sendMasterQrEmail(participant, { on_spot: onSpot });
    return Boolean(res?.success);
  } catch (e) {
    console.log(
      `[spot] pass email failed for ${participant?.user_id}: ${e?.name || 'Error'}: ${e?.message || e}`
    );
    return false;
  }
}

export function deskUpiAccounts() {
  const website = new Set(
    pending
      .knownAccounts()
      .map((a) => String(a.upi_id || '').trim().toLowerCase())
      .filter(Boolean)
  );
  const seen = new Set();
  const accounts = [];
  for (const n of DESK_SLOTS) {
    const upi = (process.env[`SPOT_DESK_${n}_UPI_ID`] || '').trim();
    if (!upi) continue;
    if (website.has(upi.toLowerCase())) {
      console.log(
        `[spot] SPOT_DESK_${n}_UPI_ID is one of the website's UPI accounts - ignored, desk ${n} takes cash only`
      );
      continue;
    }
    if (seen.has(upi.toLowerCase())) {
      console.log(`[spot] SPOT_DESK_${n}_UPI_ID repeats another desk's account - ignored`);
      continue;
    }
    seen.add(upi.toLowerCase());
    accounts.push({
      key: `D${n}`,
      label: `Desk ${n}`,
      upi_id: upi,
      admin: (process.env[`SPOT_DESK_${n}_ADMIN`] || '').trim().toLowerCase(),
      payee_name: (process.env[`SPOT_DESK_${n}_PAYEE_NAME`] || '').trim() || 'ZINNIA 2026',
    });
  }
  return accounts;
}

export function deskAccountByUpi(upi) {
  const wanted = String(upi || '').trim().toLowerCase();
  return wanted
    ? deskUpiAccounts().find((a) => a.upi_id.toLowerCase() === wanted) || null
    : null;
}

function upiChoices(admin) {
  const accounts = deskUpiAccounts();
  const username = String(admin?.username || '').trim().toLowerCase();
  const own = accounts.filter((a) => a.admin && a.admin === username);
  if (own.length > 0) return own.slice(0, 1);
  if (String(admin?.role || '').toUpperCase() === DESK_ROLE) return [];
  return accounts;
}

function publicAccount(a) {
  return { key: a.key, label: a.label, upi_id: a.upi_id, payee_name: a.payee_name };
}

export function deskPayee(admin) {
  if (_spotOverrides.deskPayee) return _spotOverrides.deskPayee(admin);
  const choices = upiChoices(admin);
  if (choices.length === 0) {
    if (String(admin?.role || '').toUpperCase() === DESK_ROLE) {
      const who = admin?.username || 'this';
      return fail(
        'PAYEE_NOT_CONFIGURED',
        `No UPI account is set for the ${who} login. Take cash, or set its ` +
          'SPOT_DESK_n_UPI_ID and SPOT_DESK_n_ADMIN on the server.'
      );
    }
    return fail(
      'PAYEE_NOT_CONFIGURED',
      'No on-spot UPI account is set. Take cash, or set SPOT_DESK_1_UPI_ID on the server.'
    );
  }
  const username = String(admin?.username || '').trim().toLowerCase();
  return {
    success: true,
    fixed: choices.length === 1 && choices[0].admin === username,
    accounts: choices.map(publicAccount),
    amount: ON_SPOT_FEE,
  };
}

export async function checkEmail(email) {
  if (_spotOverrides.checkEmail) return _spotOverrides.checkEmail(email);
  const address = (email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(address)) {
    return fail('VALIDATION_ERROR', 'Enter a valid email address.', { field: 'email' });
  }
  const row = await db.selectOne(
    'participants',
    `select=user_id,name&email=eq.${db.enc(address)}`
  );
  return {
    success: true,
    email: address,
    registered: Boolean(row),
    user_id: row ? row.user_id : null,
    name: row ? row.name || '' : null,
  };
}

export async function registerParticipant(data, admin) {
  const invalid = _validateDetails(data);
  if (invalid) return invalid;

  const method = String(data.payment_method || '').trim().toUpperCase();
  if (!(method in PAYMENT_METHODS)) {
    return fail('VALIDATION_ERROR', 'Choose how the fee was paid: Cash or UPI.', {
      field: 'payment_method',
    });
  }

  let payeeUpi = '';
  if (method === 'UPI') {
    const payeeKey = String(data.payee_key || '').trim().toUpperCase();
    const account = upiChoices(admin).find((a) => a.key === payeeKey);
    if (!account) {
      return fail(
        'VALIDATION_ERROR',
        'That UPI account cannot take payments at this login. Reload the QR and take the ' +
          'payment again, or take cash.',
        { field: 'payment_method' }
      );
    }
    payeeUpi = account.upi_id;
  }

  const email = String(data.email).trim().toLowerCase();
  const phone = String(data.phone).replace(/\D/g, '');

  const first = await together({
    existing: () =>
      db.selectOne('participants', `select=user_id,name&email=eq.${db.enc(email)}`),
    user_id: () => _nextUserId(),
  });
  const existing = first.existing;
  if (existing) {
    return fail(
      'DUPLICATE_EMAIL',
      `${email} is already registered as ${existing.user_id} (${existing.name || ''}). Open that record instead.`,
      { field: 'email', user_id: existing.user_id }
    );
  }

  const userId = first.user_id;
  const now = nowIso();

  const undoParticipant = async () => {
    try {
      await db.del('participants', `user_id=eq.${db.enc(userId)}`);
    } catch (cleanup) {
      console.log(
        `[spot] could not roll back participant ${userId}: ${cleanup?.name || 'Error'}: ${cleanup?.message || cleanup}`
      );
    }
  };

  let rows;
  try {
    rows = await db.insert('participants', {
      user_id: userId,
      name: String(data.name).trim(),
      email,
      phone,
      college: String(data.college).trim(),
      department: String(data.department).trim(),
      year: String(data.year).trim(),
      food_preference: String(data.food_preference || 'VEG').trim().toUpperCase(),
      payment_status: 'PENDING',
    });
  } catch (e) {
    if (e instanceof Zin26Error) {
      if (e.code === 'DUPLICATE') {
        return fail('DUPLICATE_EMAIL', `${email} was registered a moment ago. Search for it instead.`, {
          field: 'email',
        });
      }
      await undoParticipant();
      throw e;
    }
    await undoParticipant();
    throw new Zin26Error(
      `The database did not answer in time. Search for ${email} before registering again.`,
      503,
      'DB_TIMEOUT'
    );
  }

  const participant =
    rows && rows.length > 0
      ? rows[0]
      : { user_id: userId, name: String(data.name).trim(), email };

  const adminName = String(admin?.name || admin?.username || 'admin');
  const payment = {
    user_id: userId,
    amount: ON_SPOT_FEE,
    status: 'APPROVED',
    approved_at: now,
    approval_note: `${SPOT_NOTE_PREFIX} | ${PAYMENT_METHODS[method]} | collected by ${adminName}`.slice(
      0,
      500
    ),
  };
  if (payeeUpi) payment.payee_upi = payeeUpi;
  const adminId = String(admin?.id || '').trim();
  if (/^[0-9a-fA-F-]{36}$/.test(adminId)) {
    payment.approved_by = adminId;
  }

  try {
    await db.insert('payments', payment);
    await db.update('participants', `user_id=eq.${db.enc(userId)}`, { payment_status: 'APPROVED' });
  } catch (e) {
    await undoParticipant();
    throw e;
  }
  participant.payment_status = 'APPROVED';

  const deferEmail = Boolean(data.defer_email);
  const emailSent = deferEmail ? null : await sendPassEmail(participant);

  await logAction('SPOT_REGISTER', 'participant', userId, {
    detail: {
      method,
      amount: ON_SPOT_FEE,
      payee: payeeUpi || null,
      email_sent: emailSent,
    },
  });

  let message;
  if (deferEmail) {
    message = `${userId} registered.`;
  } else if (emailSent) {
    message = `${userId} registered and the pass was emailed to ${email}.`;
  } else {
    message =
      `${userId} registered, but the pass email could NOT be sent. Show the pass on screen ` +
      'or use Resend pass.';
  }

  return {
    success: true,
    participant: personView(participant),
    amount: ON_SPOT_FEE,
    payment_method: method,
    email_sent: emailSent,
    message,
  };
}

export async function sendPass(userId) {
  if (_spotOverrides.sendPass) {
    return _spotOverrides.sendPass(userId);
  }
  const uid = normaliseUserId(userId);
  if (!isValidUserId(uid)) {
    return fail('INVALID_USER_ID', 'That UserID does not look right - check it.');
  }

  const got = await together({
    person: () => getParticipant(uid),
    payment: () =>
      db.selectOne('payments', `select=approval_note&user_id=eq.${db.enc(uid)}&order=created_at.desc`),
  });
  const person = got.person;
  if (!person) return fail('NOT_FOUND', `No participant with UserID ${uid}.`);
  if (String(person.payment_status || '').toUpperCase() !== 'APPROVED') {
    return fail('NOT_APPROVED', 'No pass is issued until the payment is approved.');
  }

  const onSpot = isSpotNote(got.payment?.approval_note);
  const sent = await sendPassEmail(person, onSpot);
  await logAction('SPOT_PASS_EMAIL', 'participant', uid, { detail: { sent, on_spot: onSpot } });
  if (!sent) {
    return fail(
      'EMAIL_FAILED',
      `The pass email to ${person.email} could not be sent. Show the pass on screen, or try Resend pass email.`
    );
  }
  return { success: true, sent: true, message: `Pass emailed to ${person.email}.` };
}

export async function search(q, admin = null) {
  if (_spotOverrides.search) return _spotOverrides.search(q, admin);
  const term = (q || '').trim();
  if (term.length < 3) {
    return fail('VALIDATION_ERROR', 'Type at least 3 characters: a UserID, email, phone or name.');
  }

  const fields = 'select=user_id,name,email,phone,college,payment_status';
  const upper = term.toUpperCase();
  const digits = term.replace(/\D/g, '');
  const exactOnly = String(admin?.role || '').toUpperCase() === DESK_ROLE;

  if (
    exactOnly &&
    !(
      isValidUserId(upper) ||
      term.includes('@') ||
      (digits.length >= 10 && !/[A-Za-z]/.test(term))
    )
  ) {
    return fail(
      'VALIDATION_ERROR',
      'At the desk, search by the full UserID (from the pass), email or 10-digit phone number.'
    );
  }

  let query;
  if (isValidUserId(upper)) {
    query = `${fields}&user_id=eq.${db.enc(upper)}`;
  } else if (upper.startsWith('ZIN26')) {
    query = `${fields}&user_id=ilike.${db.enc(`*${upper}*`)}`;
  } else if (term.includes('@')) {
    query = `${fields}&email=eq.${db.enc(term.toLowerCase())}`;
  } else if (digits.length >= 10 && !/[A-Za-z]/.test(term)) {
    query = `${fields}&phone=eq.${db.enc(digits.slice(-10))}`;
  } else {
    query = `${fields}&name=ilike.${db.enc(`*${term}*`)}`;
  }

  const rows = await db.select('participants', `${query}&order=created_at.desc&limit=10`);
  return { success: true, results: rows };
}

export async function personDetail(userId, admin = null) {
  const uid = normaliseUserId(userId);
  if (!isValidUserId(uid)) {
    return fail('INVALID_USER_ID', 'That UserID does not look right - check it.');
  }

  const first = await together({
    participant: () => getParticipant(uid),
    live: () =>
      db.select(
        'registrations',
        `select=reg_id,event_code,status,team_id,source,created_at&user_id=eq.${db.enc(uid)}&status=neq.CANCELLED`
      ),
    events: () => db.select('events', `select=${EVENT_FIELDS}`),
    payment: () =>
      db.selectOne(
        'payments',
        `select=amount,status,txn_ref,approval_note,created_at&user_id=eq.${db.enc(uid)}&order=created_at.desc`
      ),
  });

  const participant = first.participant;
  if (!participant) return fail('NOT_FOUND', `No participant with UserID ${uid}.`);

  const { live, events } = first;
  let { payment } = first;

  const teamIds = [...new Set(live.map((r) => r.team_id).filter(Boolean))].sort();
  const capped = events.filter((e) => e.capacity !== null && e.capacity !== undefined);

  const secondCalls = {};
  for (const e of capped) {
    secondCalls[`seats:${e.code}`] = () => remainingSeats(e);
  }
  if (teamIds.length > 0) {
    secondCalls.teams = () =>
      db.select(
        'teams',
        `select=team_id,team_name,captain_user_id,status,topic&team_id=in.(${teamIds.join(',')})`
      );
  }
  const second = await together(secondCalls);

  const teamRows = Object.fromEntries((second.teams || []).map((t) => [t.team_id, t]));
  const registrations = live.map((r) => {
    const team = teamRows[r.team_id || ''] || {};
    const event = rules.EVENTS[r.event_code];
    return {
      reg_id: r.reg_id,
      event_code: r.event_code,
      event_name: event ? event.name : r.event_code,
      status: r.status,
      source: r.source || 'ONLINE',
      team_id: r.team_id,
      team_name: team.team_name ?? null,
      team_status: team.status ?? null,
      is_captain: Boolean(team.captain_user_id) && team.captain_user_id === uid,
      captain_user_id: team.captain_user_id ?? null,
    };
  });

  const held = live.map((r) => r.event_code);
  const active = Object.fromEntries(events.map((e) => [e.code, e.is_active]));
  const capacity = Object.fromEntries(capped.map((e) => [e.code, second[`seats:${e.code}`]]));

  const catalog = rules.evaluateCatalog({
    payment_status: participant.payment_status,
    existing: held,
    capacity_by_event: capacity,
    ignore_close_date: true,
  });
  for (const card of catalog) {
    card.asks_topic = rules.TOPIC_EVENTS.has(card.event_code);
    if (card.state === 'AVAILABLE' && active[card.event_code] === false) {
      Object.assign(card, {
        state: 'BLOCKED',
        reason: 'Closed by the organisers',
        rule: 'R12',
        warnings: [],
      });
    }
  }

  if (payment) {
    payment = { ...payment, is_spot: isSpotNote(payment.approval_note) };
    if (!payment.is_spot && String(admin?.role || '').toUpperCase() === DESK_ROLE) {
      delete payment.txn_ref;
      delete payment.approval_note;
    }
  }

  return {
    success: true,
    participant: personView(participant),
    payment,
    registrations,
    catalog,
    counted_used: held.filter((c) => c in rules.EVENTS && rules.EVENTS[c].counts_toward_limit)
      .length,
    counted_max: rules.DEFAULT_CONFIG.max_counted_events,
  };
}

export async function checkMember(userId, eventCode) {
  const event = rules.EVENTS[eventCode || ''];
  if (!event) return fail('UNKNOWN_EVENT', 'Unknown event.');

  const uid = normaliseUserId(userId);
  if (!isValidUserId(uid)) {
    return fail('INVALID_USER_ID', 'That UserID does not look right - check it.');
  }

  const participant = await getParticipant(uid);
  if (!participant) return fail('NOT_FOUND', `No participant with UserID ${uid}.`);

  const [existing, evRow] = await Promise.all([
    regs.heldEventCodes(uid),
    eventRow(event.code),
  ]);
  const decision = rules.canRegister({
    payment_status: participant.payment_status,
    event_code: event.code,
    existing,
    remaining_capacity: await remainingSeats(evRow),
    ignore_close_date: true,
  });

  return {
    success: true,
    user_id: uid,
    name: participant.name,
    college: participant.college,
    payment_status: participant.payment_status,
    blocked_reason: decision.ok ? null : decision.message,
    blocked_rule: decision.ok ? null : decision.rule,
  };
}

function pastOnlineClose(event) {
  const closes = event?.reg_closes_at;
  if (!closes) return false;
  const d = new Date(String(closes));
  if (Number.isNaN(d.getTime())) return false;
  return nowDate() >= d;
}

export async function _claimSeat(userId, eventCode, teamId = null) {
  if (_spotOverrides._claimSeat) {
    return _spotOverrides._claimSeat(userId, eventCode, teamId);
  }
  const event = await eventRow(eventCode);
  if (!pastOnlineClose(event)) {
    try {
      return await regs.rpcRegister(userId, eventCode, {
        team_id: teamId,
        status: 'CONFIRMED',
        source: 'SPOT',
      });
    } catch (e) {
      if (!(e instanceof Zin26Error) || e.code !== 'UNKNOWN_EVENT') throw e;
    }
  }

  const name = eventCode in rules.EVENTS ? rules.EVENTS[eventCode].name : eventCode;
  if (!event) throw new Zin26Error('Unknown event', 404, 'UNKNOWN_EVENT');
  if (closedByAdmin(event)) {
    throw new Zin26Error(`${name} has been closed by the organisers.`, 409, 'EVENT_INACTIVE');
  }

  const joiningTeam =
    Boolean(teamId) &&
    Boolean(
      await db.selectOne(
        'registrations',
        `select=reg_id&event_code=eq.${db.enc(eventCode)}&team_id=eq.${db.enc(teamId)}&status=neq.CANCELLED`
      )
    );
  const remaining = await remainingSeats(event);
  if (remaining !== null && remaining <= 0 && !joiningTeam) {
    throw new Zin26Error(`${name} is full.`, 409, 'EVENT_FULL');
  }

  const row = {
    user_id: userId,
    event_code: eventCode,
    status: 'CONFIRMED',
    source: 'SPOT',
  };
  if (teamId) row.team_id = teamId;

  let rows;
  try {
    rows = await db.insert('registrations', row);
  } catch (e) {
    if (e instanceof Zin26Error && e.code === 'DUPLICATE') {
      throw new Zin26Error('Already registered', 409, 'ALREADY_REGISTERED');
    }
    throw e;
  }
  const regId = rows && rows.length > 0 ? rows[0].reg_id ?? '' : '';

  if (
    remaining !== null &&
    !joiningTeam &&
    regId !== '' &&
    !(await withinCapacity(event, regId, teamId))
  ) {
    await db.del('registrations', `reg_id=eq.${db.enc(regId)}`);
    throw new Zin26Error(`${name} is full.`, 409, 'EVENT_FULL');
  }
  return String(regId);
}

export async function registerEvent(userId, eventCode, confirmWarnings = false) {
  const uid = normaliseUserId(userId);
  if (!isValidUserId(uid)) {
    return fail('INVALID_USER_ID', 'That UserID does not look right - check it.');
  }

  const participant = await getParticipant(uid);
  if (!participant) return fail('NOT_FOUND', `No participant with UserID ${uid}.`);

  const event = rules.EVENTS[eventCode || ''];
  if (!event) return fail('UNKNOWN_EVENT', 'Unknown event.');

  if (event.min_team > 1) {
    const size =
      event.min_team === event.max_team
        ? String(event.min_team)
        : `${event.min_team}-${event.max_team}`;
    return fail('TEAM_EVENT', `${event.name} needs a team of ${size}. Use Form team.`);
  }

  const row = await eventRow(event.code);
  if (closedByAdmin(row)) {
    return fail('EVENT_INACTIVE', `${event.name} has been closed by the organisers.`);
  }

  const decision = rules.canRegister({
    payment_status: participant.payment_status,
    event_code: event.code,
    existing: await regs.heldEventCodes(uid),
    remaining_capacity: await remainingSeats(row),
    ignore_close_date: true,
  });
  if (!decision.ok) return decisionError(decision);

  if (decision.warnings.length > 0 && !confirmWarnings) {
    return fail('CONFIRMATION_REQUIRED', decision.warnings[0].message, {
      warnings: decision.warnings.map((w) => w.message),
    });
  }

  const regId = await _claimSeat(uid, event.code);
  await logAction('SPOT_EVENT_REGISTER', 'participant', uid, {
    detail: { event: event.code, reg_id: regId },
  });

  return {
    success: true,
    reg_id: regId,
    event_code: event.code,
    message: `${participant.name || uid} is registered for ${event.name}.`,
  };
}

export async function createTeam(
  eventCode,
  teamName,
  memberUserIds,
  { topic = '', confirm_warnings = false } = {}
) {
  const event = rules.EVENTS[eventCode || ''];
  if (!event) return fail('UNKNOWN_EVENT', 'Unknown event.');
  if (event.max_team <= 1) {
    return fail('NOT_A_TEAM_EVENT', `${event.name} is an individual event.`);
  }

  const cleanName = (teamName || '').trim();
  if (!cleanName) {
    return fail('VALIDATION_ERROR', 'Give the team a name.', { field: 'team_name' });
  }

  const cleanTopic = rules.TOPIC_EVENTS.has(event.code) ? (topic || '').trim() : '';
  if (rules.TOPIC_EVENTS.has(event.code)) {
    if (!cleanTopic) {
      return fail('VALIDATION_ERROR', 'Enter the topic the team will present.', { field: 'topic' });
    }
    if (cleanTopic.length > rules.TOPIC_MAX_LEN) {
      return fail('VALIDATION_ERROR', `Keep the topic under ${rules.TOPIC_MAX_LEN} characters.`, {
        field: 'topic',
      });
    }
  }

  const ids = [];
  for (const raw of memberUserIds || []) {
    const uid = normaliseUserId(raw);
    if (!uid || ids.includes(uid)) continue;
    if (!isValidUserId(uid)) {
      return fail('INVALID_USER_ID', `${uid} does not look like a UserID - check it.`, {
        user_id: uid,
      });
    }
    ids.push(uid);
  }

  if (ids.length === 0) {
    return fail('VALIDATION_ERROR', "Add the team members' UserIDs.");
  }

  const row = await eventRow(event.code);
  if (closedByAdmin(row)) {
    return fail('EVENT_INACTIVE', `${event.name} has been closed by the organisers.`);
  }

  const people = await teams._loadParticipants(ids);
  const missing = ids.filter((uid) => !(uid in people));
  if (missing.length > 0) {
    return fail('NOT_FOUND', `No participant with UserID ${missing[0]}.`, {
      user_id: missing[0],
    });
  }

  const existingList = await Promise.all(ids.map((uid) => regs.heldEventCodes(uid)));
  const decision = rules.canRegisterTeam({
    event_code: event.code,
    members: ids.map((uid, idx) => ({
      user_id: uid,
      payment_status: people[uid].payment_status,
      existing: existingList[idx],
    })),
    remaining_capacity: await remainingSeats(row),
    ignore_close_date: true,
  });
  if (!decision.ok) return decisionError(decision);

  if (decision.warnings.length > 0 && !confirm_warnings) {
    return fail('CONFIRMATION_REQUIRED', decision.warnings[0].message, {
      warnings: decision.warnings.map((w) => w.message),
    });
  }

  const captain = ids[0];
  const teamRows = await teams._insertTeam(
    event.code,
    cleanName,
    captain,
    cleanTopic,
    'CONFIRMED'
  );
  if (!teamRows || teamRows.length === 0) {
    throw new Zin26Error('team insert returned nothing');
  }
  const teamId = teamRows[0].team_id;

  const now = nowIso();
  try {
    await db.insert(
      'team_members',
      ids.map((uid) => ({
        team_id: teamId,
        user_id: uid,
        role: uid === captain ? 'CAPTAIN' : 'MEMBER',
        accept_status: 'ACCEPTED',
        responded_at: now,
      }))
    );
    for (const uid of ids) {
      await _claimSeat(uid, event.code, teamId);
    }
  } catch (e) {
    await teams._hardDeleteTeam(teamId);
    throw e;
  }

  await logAction('SPOT_TEAM_CREATE', 'team', teamId, {
    detail: { event: event.code, members: ids },
  });

  const view = await teams._teamView(teamId);
  return {
    success: true,
    team: view,
    message: `Team ${cleanName} is registered for ${event.name} (${ids.length} members).`,
  };
}

export async function cancelEvent(userId, eventCode, admin = null) {
  const uid = normaliseUserId(userId);
  if (!isValidUserId(uid)) {
    return fail('INVALID_USER_ID', 'That UserID does not look right - check it.');
  }

  const event = rules.EVENTS[eventCode || ''];
  if (!event) return fail('UNKNOWN_EVENT', 'Unknown event.');

  const reg = await db.selectOne(
    'registrations',
    `select=reg_id,team_id,source&user_id=eq.${db.enc(uid)}&event_code=eq.${db.enc(event.code)}&status=neq.CANCELLED`
  );
  if (!reg) return fail('NOT_REGISTERED', `${uid} is not registered for ${event.name}.`);

  if (
    String(admin?.role || '').toUpperCase() === DESK_ROLE &&
    (reg.source || 'ONLINE') !== 'SPOT'
  ) {
    return fail(
      'NOT_DESK_REGISTRATION',
      `${event.name} was registered online. Ask the treasurer to remove it.`
    );
  }

  let affected = [uid];
  if (reg.team_id) {
    const team = await db.selectOne(
      'teams',
      `select=captain_user_id&team_id=eq.${db.enc(reg.team_id)}`
    );
    if (team && team.captain_user_id !== uid) {
      return fail(
        'NOT_CAPTAIN',
        `Only the captain can cancel this team. Open ${team.captain_user_id} to cancel it.`,
        { captain_user_id: team.captain_user_id }
      );
    }
    const members = await db.select(
      'team_members',
      `select=user_id&team_id=eq.${db.enc(reg.team_id)}`
    );
    affected = members.length > 0 ? members.map((m) => m.user_id) : [uid];
  }

  for (const member of affected) {
    const held = await regs.heldEventCodes(member);
    if (!held.includes(event.code)) continue;
    const decision = rules.canCancel({
      event_code: event.code,
      existing: held,
      ignore_close_date: true,
    });
    if (!decision.ok) {
      const message = member === uid ? decision.message : `${member}: ${decision.message}`;
      return fail(decision.code, message, { rule: decision.rule, user_id: member });
    }
  }

  const moved = await regs.rpcCancel(uid, event.code, event.name);
  await logAction('SPOT_EVENT_CANCEL', 'participant', uid, {
    detail: {
      event: event.code,
      team_id: reg.team_id,
      source: reg.source || 'ONLINE',
      members: affected,
      rows: moved,
    },
  });

  return {
    success: true,
    cancelled: moved,
    message: reg.team_id
      ? `${event.name} team cancelled for every member.`
      : `${event.name} removed for ${uid}.`,
  };
}
