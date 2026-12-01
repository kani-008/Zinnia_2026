/**
 * Zinnia 2026 — Admin Panel Service Layer (zin26, PostgREST only)
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { getAdminContext } from '../config/requestContext.js';
import { SUPABASE_URL, getHeaders } from '../config/supabase.js';
import * as db from './zin26Db.js';
import { logAction } from './auditService.js';
import * as proofReference from './proofReference.js';
import * as pending from './pendingRegistration.js';
import { treasurerReviewPayment } from './participantService.js';
import { sendMasterQrEmail } from './emailService.js';
import * as pubClient from './supabaseClient.js';
import {
  ON_SPOT_FEE,
  deskAccountByUpi,
  deskUpiAccounts,
  isSpotNote,
} from './spotRegistrationService.js';

export const QUEUE_PAGE_SIZE = 50;
export const QUEUE_MAX_PAGE_SIZE = 500;
export const REGISTRATION_FEE = 250;
const LIVE_REG = 'status=neq.CANCELLED';

const snapshotStorage = new AsyncLocalStorage();

function nowIso() {
  return new Date().toISOString();
}

function parseDate(value) {
  if (!value) return null;
  const d = new Date(String(value));
  return Number.isNaN(d.getTime()) ? null : d;
}

function hoursSince(value) {
  const d = parseDate(value);
  if (!d) return 0.0;
  return (Date.now() - d.getTime()) / (1000 * 3600);
}

function getSnapshot() {
  return snapshotStorage.getStore() || null;
}

const _READERS = {
  events: () =>
    db.select(
      'events',
      'select=code,name,capacity,capacity_is_locked,is_active,reg_closes_at,' +
        'min_team,max_team,sort_order,category,type&order=sort_order'
    ),
  registrations: () =>
    db.select('registrations', `select=reg_id,user_id,event_code,team_id,status&${LIVE_REG}`),
  teams: () =>
    db.select('teams', 'select=team_id,event_code,team_name,captain_user_id,status,topic,created_at'),
  team_members: () => db.select('team_members', 'select=team_id,user_id,role,accept_status'),
  participants: () =>
    db.select(
      'participants',
      'select=user_id,name,email,phone,college,department,year,food_preference,' +
        'payment_status,master_qr_token,created_at'
    ),
  payments: () =>
    db.select(
      'payments',
      'select=id,user_id,amount,txn_ref,status,reject_reason,screenshot_url,' +
        'payee_upi,approval_note,created_at,approved_at&order=created_at.asc'
    ),
  verified_emails: () => db.select('login_otps', 'select=user_id&consumed_at=not.is.null'),
  spot_payments: () =>
    db.select(
      'payments',
      `select=user_id,amount,status,approval_note,payee_upi,approved_by,created_at&approval_note=like.${db.enc('ON-SPOT | *')}`
    ),
  spot_registrations: () =>
    db.select('registrations', `select=user_id,event_code,team_id&source=eq.SPOT&${LIVE_REG}`),
};

export async function cachedReads(fn) {
  const outer = getSnapshot();
  const snap = outer === null ? {} : outer;
  return snapshotStorage.run(snap, fn);
}

export async function prefetch(...keys) {
  const snap = getSnapshot();
  if (!snap) return;
  const todo = keys.filter((k) => !(k in snap) && k in _READERS);
  if (todo.length === 0) return;
  const results = await Promise.all(todo.map((k) => _READERS[k]()));
  for (let i = 0; i < todo.length; i += 1) {
    snap[todo[i]] = results[i];
  }
}

async function cached(key, fetchFn) {
  const snap = getSnapshot();
  if (!snap) return fetchFn();
  if (!(key in snap)) {
    snap[key] = await fetchFn();
  }
  return snap[key];
}

export function _events() {
  return cached('events', _READERS.events);
}
export function _registrations() {
  return cached('registrations', _READERS.registrations);
}
export function _teams() {
  return cached('teams', _READERS.teams);
}
export function _team_members() {
  return cached('team_members', _READERS.team_members);
}
export function _participants() {
  return cached('participants', _READERS.participants);
}

async function latestPayments() {
  const rows = await cached('payments', _READERS.payments);
  const latest = {};
  const attempts = {};
  for (const r of rows) {
    const uid = r.user_id;
    latest[uid] = { ...r };
    if (r.txn_ref) attempts[uid] = (attempts[uid] || 0) + 1;
  }
  for (const [uid, row] of Object.entries(latest)) {
    row.attempt_no = attempts[uid] || 0;
  }
  return latest;
}

async function verifiedEmails() {
  const rows = await cached('verified_emails', _READERS.verified_emails);
  return new Set(rows.map((r) => r.user_id));
}

function capacityUnit(event) {
  return (event.max_team || 1) > 1 ? 'TEAMS' : 'PARTICIPANTS';
}

async function closureNotes() {
  const [ok, rows] = await pubClient.get(
    'admin_audit_log?select=admin_name,reason,created_at,action,target_id' +
      '&target_type=eq.event&action=in.(EVENT_CLOSE,EVENT_OPEN)' +
      '&order=created_at.desc&limit=200'
  );
  const out = {};
  if (ok && Array.isArray(rows)) {
    for (const r of rows) {
      if (!(r.target_id in out)) out[r.target_id] = r;
    }
  }
  return out;
}

async function buildEventRows(admin = null) {
  const adm = admin || getAdminContext() || {};
  const [events, regs, teams, peopleRows, notes] = await Promise.all([
    _events(),
    _registrations(),
    _teams(),
    _participants(),
    closureNotes(),
  ]);
  const participants = Object.fromEntries(peopleRows.map((p) => [p.user_id, p]));

  const heads = {};
  const held = {};
  const paid = {};
  const addSet = (map, key, val) => {
    if (!map[key]) map[key] = new Set();
    map[key].add(val);
  };

  for (const r of regs) {
    const code = r.event_code;
    const uid = r.user_id;
    addSet(heads, code, uid);
    if (String(r.status || '').toUpperCase() === 'HELD') addSet(held, code, uid);
    if (String(participants[uid]?.payment_status || '').toUpperCase() === 'APPROVED') {
      addSet(paid, code, uid);
    }
  }

  const teamAll = {};
  const teamConf = {};
  const teamPend = {};
  for (const t of teams) {
    const st = String(t.status || '').toUpperCase();
    if (st === 'CANCELLED') continue;
    const code = t.event_code;
    addSet(teamAll, code, t.team_id);
    addSet(st === 'CONFIRMED' ? teamConf : teamPend, code, t.team_id);
  }

  const now = new Date();
  let out = [];

  for (const e of events) {
    const code = e.code;
    const unit = capacityUnit(e);
    const used = unit === 'TEAMS' ? teamAll[code]?.size || 0 : heads[code]?.size || 0;
    const cap = e.capacity;
    const closes = parseDate(e.reg_closes_at);
    const note = notes[code] || {};

    let state;
    if (!e.is_active) {
      state = cap !== null && cap !== undefined && used >= cap ? 'FULL' : 'CLOSED';
    } else if (cap && used >= cap) {
      state = 'FULL';
    } else if (cap && used >= cap * 0.9) {
      state = 'NEARLY_FULL';
    } else if (closes && closes < now) {
      state = 'CLOSED';
    } else {
      state = 'OPEN';
    }

    const headsCount = heads[code]?.size || 0;
    const heldCount = held[code]?.size || 0;
    const isCloseNote = note.action === 'EVENT_CLOSE';

    out.push({
      event_code: code,
      name: e.name,
      category: e.category,
      capacity: cap,
      capacity_unit: unit,
      capacity_is_locked: Boolean(e.capacity_is_locked),
      is_active: Boolean(e.is_active),
      registration_open: Boolean(e.is_active),
      reg_closes_at: e.reg_closes_at,
      min_team: e.min_team,
      max_team: e.max_team,
      participants_confirmed: headsCount - heldCount,
      participants_held: heldCount,
      participants_used: headsCount,
      teams_confirmed: teamConf[code]?.size || 0,
      teams_pending: teamPend[code]?.size || 0,
      teams_used: teamAll[code]?.size || 0,
      paid_confirmed: paid[code]?.size || 0,
      used,
      remaining: cap === null || cap === undefined ? null : Math.max(0, cap - used),
      pct: !cap ? null : Math.min(999, Math.round((used / cap) * 100)),
      state,
      closed_by: isCloseNote ? note.admin_name : null,
      closed_reason: isCloseNote ? note.reason : null,
      closed_at: isCloseNote ? note.created_at : null,
    });
  }

  if (String(adm.role || '').toUpperCase() === 'EVENT_COORDINATOR') {
    const allowed = new Set(adm.allowed_events || []);
    out = out.filter((e) => allowed.has(e.event_code));
  }
  return out;
}

export async function listEvents(admin = null) {
  return { success: true, events: await buildEventRows(admin) };
}

async function oneEvent(eventCode) {
  const rows = await buildEventRows({});
  return rows.find((e) => e.event_code === eventCode) || null;
}

export async function setCapacity(
  eventCode,
  { capacity = '__unset__', reg_closes_at = '__unset__', capacity_unit = null } = {}
) {
  void capacity_unit;
  const current = await oneEvent(eventCode);
  if (!current) {
    return { success: false, error_code: 'NOT_FOUND', message: `Unknown event '${eventCode}'.` };
  }

  const patch = {};
  if (capacity !== '__unset__') {
    if (current.capacity_is_locked) {
      return {
        success: false,
        error_code: 'CAPACITY_LOCKED',
        message: 'This event\'s capacity is fixed by the timetable and cannot be changed here.',
      };
    }
    if (capacity === null || capacity === '') {
      patch.capacity = null;
    } else {
      const capInt = Number(capacity);
      if (!Number.isInteger(capInt) || String(capacity).trim() === '') {
        return {
          success: false,
          error_code: 'VALIDATION_ERROR',
          message: 'Capacity must be a whole number, or blank for unlimited.',
        };
      }
      if (capInt < 0) {
        return {
          success: false,
          error_code: 'VALIDATION_ERROR',
          message: 'Capacity cannot be negative.',
        };
      }
      const used = current.used;
      if (capInt < used) {
        const unit = current.capacity_unit === 'TEAMS' ? 'teams' : 'participants';
        return {
          success: false,
          error_code: 'CAPACITY_BELOW_CURRENT',
          message: `${used} ${unit} are already registered. Close registration instead, or set ${used} or more.`,
        };
      }
      patch.capacity = capInt;
    }
  }

  if (reg_closes_at !== '__unset__') {
    patch.reg_closes_at = reg_closes_at || null;
  }

  if (Object.keys(patch).length === 0) {
    return { success: true, message: 'Nothing to change.' };
  }

  await db.update('events', `code=eq.${eventCode}`, patch);
  await logAction('EVENT_CAPACITY_SET', 'event', eventCode, { detail: patch });
  return { success: true, message: 'Saved.', changed: patch };
}

export async function setOpen(
  eventCode,
  isOpen,
  { reason = '', acknowledge_overfill = false } = {}
) {
  const current = await oneEvent(eventCode);
  if (!current) {
    return { success: false, error_code: 'NOT_FOUND', message: `Unknown event '${eventCode}'.` };
  }

  if (isOpen) {
    const { capacity: cap, used } = current;
    if (cap !== null && cap !== undefined && used >= cap && !acknowledge_overfill) {
      return {
        success: false,
        error_code: 'WOULD_OVERFILL',
        message: `${used} of ${cap} places are already taken. Reopening will allow registrations beyond capacity.`,
      };
    }
  } else if (!(reason || '').trim()) {
    return {
      success: false,
      error_code: 'REASON_REQUIRED',
      message: 'A reason is required so the audit log explains the closure.',
    };
  }

  await db.update('events', `code=eq.${eventCode}`, { is_active: Boolean(isOpen) });
  await logAction(isOpen ? 'EVENT_OPEN' : 'EVENT_CLOSE', 'event', eventCode, {
    reason: reason || null,
  });
  return {
    success: true,
    message: isOpen ? 'Registration reopened.' : 'Registration closed.',
  };
}

export async function eventRoster(eventCode, admin = null) {
  const adm = admin || getAdminContext() || {};
  if (
    String(adm.role || '').toUpperCase() === 'EVENT_COORDINATOR' &&
    !(adm.allowed_events || []).includes(eventCode)
  ) {
    return {
      success: false,
      error_code: 'FORBIDDEN',
      message: 'You are not a coordinator for this event.',
    };
  }
  const [ev, roster] = await Promise.all([oneEvent(eventCode), _event_roster_rows(eventCode)]);
  return { success: true, event: ev, roster };
}

export async function _event_roster_rows(eventCode) {
  const allRegs = await _registrations();
  const regs = allRegs.filter((r) => r.event_code === eventCode);
  if (regs.length === 0) return [];

  const [peopleRows, teamRows, memberRows] = await Promise.all([
    _participants(),
    _teams(),
    _team_members(),
  ]);
  const people = Object.fromEntries(peopleRows.map((p) => [p.user_id, p]));
  const teams = Object.fromEntries(teamRows.map((t) => [t.team_id, t]));
  const members = Object.fromEntries(memberRows.map((m) => [`${m.team_id}::${m.user_id}`, m]));

  const out = regs.map((r) => {
    const p = people[r.user_id] || {};
    const t = teams[r.team_id || ''] || {};
    const m = members[`${r.team_id}::${r.user_id}`] || {};
    return {
      event_code: eventCode,
      team_name: t.team_name ?? null,
      team_status: t.status ?? null,
      topic: t.topic ?? null,
      user_id: r.user_id,
      name: p.name ?? null,
      email: p.email ?? null,
      phone: p.phone ?? null,
      college: p.college ?? null,
      food: p.food_preference ?? null,
      payment_status: p.payment_status ?? null,
      role: m.role ?? null,
      accept_status: m.accept_status ?? null,
    };
  });

  out.sort((a, b) => {
    const ta = a.team_name || '~';
    const tb = b.team_name || '~';
    if (ta !== tb) return ta < tb ? -1 : 1;
    const na = a.name || '';
    const nb = b.name || '';
    return na < nb ? -1 : na > nb ? 1 : 0;
  });
  return out;
}

const _panelOverrides = {};

export function __setPanelOverrides(overrides = {}) {
  Object.assign(_panelOverrides, overrides);
}

export function __resetPanelOverrides() {
  for (const k of Object.keys(_panelOverrides)) {
    delete _panelOverrides[k];
  }
}

export function _flags(p, pay, verified, dupRefs) {
  return flagsFor(p, pay, verified, dupRefs);
}

export function _payee_bank(payeeUpi) {
  if (!payeeUpi) return '';
  const desk = deskAccountByUpi(payeeUpi);
  if (desk) return desk.label;
  return pending.payeeByUpi(String(payeeUpi)).bank || '';
}

function flagsFor(p, pay, verified, dupRefs) {
  const spot = isSpotNote(pay.approval_note);
  const flags = [];
  const amount = pay.amount;
  const expected = spot ? ON_SPOT_FEE : REGISTRATION_FEE;
  if (amount !== null && amount !== undefined && Number(amount) !== Number(expected)) {
    flags.push('AMOUNT_MISMATCH');
  }
  if (pay.txn_ref && dupRefs.has(pay.txn_ref)) {
    flags.push('DUPLICATE_REF');
  }
  if ((pay.attempt_no || 0) > 1) {
    flags.push('RESUBMISSION');
  }
  if (pay.txn_ref && !pay.screenshot_url && !spot) {
    flags.push('NO_SCREENSHOT');
  }
  if (!verified && !spot) {
    flags.push('EMAIL_UNVERIFIED');
  }
  if (spot) {
    flags.push('ON_SPOT');
  } else if (pay.approval_note) {
    flags.push('BYPASSED');
  }
  return flags;
}

export async function _queue_rows() {
  const [people, pays, verified, eventRows, regRows] = await Promise.all([
    _participants(),
    latestPayments(),
    verifiedEmails(),
    _events(),
    _registrations(),
  ]);

  const seen = {};
  for (const pay of Object.values(pays)) {
    if (pay.txn_ref) seen[pay.txn_ref] = (seen[pay.txn_ref] || 0) + 1;
  }
  const dupRefs = new Set(
    Object.entries(seen)
      .filter(([, n]) => n > 1)
      .map(([ref]) => ref)
  );

  const events = Object.fromEntries(eventRows.map((e) => [e.code, e.name]));
  const byUser = {};
  for (const r of regRows) {
    if (!byUser[r.user_id]) byUser[r.user_id] = [];
    byUser[r.user_id].push(events[r.event_code] || r.event_code);
  }

  return people.map((p) => {
    const uid = p.user_id;
    const pay = pays[uid] || {};
    const ev = [...(byUser[uid] || [])].sort();
    return {
      ...p,
      registration_id: p.master_qr_token,
      registered_at: p.created_at,
      payment_id: pay.id ?? null,
      amount: pay.amount ?? null,
      txn_ref: pay.txn_ref ?? null,
      payment_attempt_status: pay.status ?? null,
      reject_reason: pay.reject_reason ?? null,
      screenshot_url: pay.screenshot_url ?? null,
      payee_bank: _payee_bank(pay.payee_upi),
      approval_note: pay.approval_note ?? null,
      submitted_at: pay.txn_ref ? pay.created_at : null,
      approved_at: pay.approved_at ?? null,
      attempt_no: pay.attempt_no || 0,
      email_verified: verified.has(uid),
      events_count: ev.length,
      event_list: ev.join(', ') || null,
      flags: flagsFor(p, pay, verified.has(uid), dupRefs),
    };
  });
}

export async function paymentsQueue({
  status = 'PENDING',
  q = '',
  flag = '',
  page = 1,
  page_size = QUEUE_PAGE_SIZE,
} = {}) {
  let rows = await cachedReads(async () => {
    await prefetch('participants', 'payments', 'verified_emails', 'events', 'registrations');
    return _queue_rows();
  });

  const targetStatus = (status || 'PENDING').toUpperCase();
  const bucket = (r) => {
    if (!r.txn_ref && !isSpotNote(r.approval_note)) return 'UNPAID';
    return String(r.payment_status || 'PENDING').toUpperCase();
  };

  const counts = { PENDING: 0, APPROVED: 0, REJECTED: 0, UNPAID: 0 };
  for (const r of rows) {
    const b = bucket(r);
    counts[b] = (counts[b] || 0) + 1;
  }

  if (targetStatus !== 'ALL') {
    rows = rows.filter((r) => bucket(r) === targetStatus);
  }
  if (flag) {
    const fUpper = flag.toUpperCase();
    rows = rows.filter((r) => (r.flags || []).includes(fUpper));
  }
  if (q) {
    const t = q.trim().toLowerCase();
    rows = rows.filter((r) =>
      ['user_id', 'name', 'email', 'phone', 'txn_ref', 'college'].some((f) =>
        String(r[f] || '')
          .toLowerCase()
          .includes(t)
      )
    );
  }

  const desc = targetStatus !== 'PENDING';
  rows.sort((a, b) => {
    const ka = a.submitted_at || a.registered_at || '';
    const kb = b.submitted_at || b.registered_at || '';
    if (ka === kb) return 0;
    return desc ? (ka < kb ? 1 : -1) : ka < kb ? -1 : 1;
  });

  const p = Math.max(1, Number.parseInt(page || 1, 10));
  const size = Math.max(
    1,
    Math.min(Number.parseInt(page_size || QUEUE_PAGE_SIZE, 10), QUEUE_MAX_PAGE_SIZE)
  );
  const start = (p - 1) * size;
  return {
    success: true,
    payments: rows.slice(start, start + size),
    page: p,
    page_size: size,
    total: rows.length,
    counts,
  };
}

async function sharesTxnRef(uid, txnRef) {
  const matches = await db.select('payments', `select=user_id&txn_ref=eq.${db.enc(txnRef)}`);
  const others = [...new Set(matches.map((r) => r.user_id).filter((id) => id !== uid))].sort();
  if (others.length === 0) return false;

  const rows = await db.select(
    'payments',
    `select=user_id,txn_ref&user_id=in.(${others.join(',')})&order=created_at.asc`
  );
  const latest = {};
  for (const r of rows) latest[r.user_id] = r.txn_ref;
  return Object.values(latest).some((ref) => ref === txnRef);
}

export async function paymentDetail(userId) {
  const uid = userId.trim().toUpperCase();
  const encUid = db.enc(uid);

  const [participant, attempts, registrations, otpRow, eventRows] = await Promise.all([
    db.selectOne(
      'participants',
      'select=user_id,name,email,phone,college,department,year,food_preference,' +
        `payment_status,master_qr_token,created_at&user_id=eq.${encUid}`
    ),
    db.select(
      'payments',
      'select=id,amount,txn_ref,status,reject_reason,screenshot_url,approval_note,' +
        `created_at,approved_at&user_id=eq.${encUid}&order=created_at.desc`
    ),
    db.select(
      'registrations',
      `select=reg_id,event_code,status,team_id,created_at&user_id=eq.${encUid}&${LIVE_REG}`
    ),
    db.selectOne('login_otps', `select=user_id&user_id=eq.${encUid}&consumed_at=not.is.null`),
    _events(),
  ]);

  if (!participant) {
    return { success: false, error_code: 'NOT_FOUND', message: 'Registration not found.' };
  }

  const verified = Boolean(otpRow);
  const pay = attempts.length > 0 ? { ...attempts[0] } : {};
  pay.attempt_no = attempts.filter((a) => a.txn_ref).length;

  const dupRefs = new Set();
  if (pay.txn_ref && (await sharesTxnRef(uid, pay.txn_ref))) {
    dupRefs.add(pay.txn_ref);
  }

  const events = Object.fromEntries(eventRows.map((e) => [e.code, e.name]));
  const ev = registrations.map((r) => events[r.event_code] || r.event_code).sort();

  const row = {
    ...participant,
    registration_id: participant.master_qr_token,
    registered_at: participant.created_at,
    payment_id: pay.id ?? null,
    amount: pay.amount ?? null,
    txn_ref: pay.txn_ref ?? null,
    payment_attempt_status: pay.status ?? null,
    reject_reason: pay.reject_reason ?? null,
    screenshot_url: pay.screenshot_url ?? null,
    approval_note: pay.approval_note ?? null,
    submitted_at: pay.txn_ref ? pay.created_at : null,
    approved_at: pay.approved_at ?? null,
    attempt_no: pay.attempt_no,
    email_verified: verified,
    events_count: ev.length,
    event_list: ev.join(', ') || null,
    flags: flagsFor(participant, pay, verified, dupRefs),
  };

  return { success: true, payment: row, attempts, registrations };
}

export async function screenshotUrl(userId) {
  const row = await db.selectOne(
    'payments',
    `select=screenshot_url&user_id=eq.${db.enc(userId.trim().toUpperCase())}` +
      '&screenshot_url=not.is.null&order=created_at.desc'
  );
  if (!row || !row.screenshot_url) {
    return {
      success: false,
      error_code: 'NO_SCREENSHOT',
      message: 'No payment screenshot was submitted.',
    };
  }
  return proofReference.resolve(row.screenshot_url);
}

export async function reviewPayment(
  userId,
  approve,
  { reason = '', bypass = false } = {}
) {
  const admin = getAdminContext() || {};
  const res = await treasurerReviewPayment({
    user_id: userId,
    action: bypass ? 'BYPASS' : approve ? 'APPROVE' : 'REJECT',
    reason,
    admin_name: admin.name || 'Treasurer',
    admin_id: String(admin.id || ''),
  });

  if (res.success) {
    await logAction(
      bypass ? 'PAYMENT_BYPASS' : approve ? 'PAYMENT_APPROVE' : 'PAYMENT_REJECT',
      'participant',
      userId,
      {
        reason: reason || null,
        detail: {
          already_approved: Boolean(res.already_approved),
          email_sent: res.email_sent,
        },
      }
    );

    if (approve && !res.already_approved && res.email_sent === false) {
      res.email_failed = true;
      res.message =
        `Payment approved for ${userId}, but the confirmation email could NOT be ` +
        'sent. Their pass has not reached them — use Resend pass.';
    }
  }
  return res;
}

export async function resendPass(userId) {
  const uid = (userId || '').trim().toUpperCase();
  const participant = await db.selectOne(
    'participants',
    `select=user_id,name,email,payment_status,master_qr_token&user_id=eq.${uid}`
  );
  if (!participant) {
    return { success: false, error_code: 'NOT_FOUND', message: 'Registration not found.' };
  }
  if (String(participant.payment_status || '').toUpperCase() !== 'APPROVED') {
    return {
      success: false,
      error_code: 'NOT_APPROVED',
      message: 'The pass is only issued once the payment is approved.',
    };
  }

  const latest = await db.selectOne(
    'payments',
    `select=approval_note&user_id=eq.${db.enc(uid)}&order=created_at.desc`
  );
  const res =
    (await sendMasterQrEmail(participant, { on_spot: isSpotNote(latest?.approval_note) })) || {};
  if (!res.success) {
    await logAction('PASS_RESEND_FAILED', 'participant', uid, {
      detail: { error: res.error, status: res.status },
    });
    return {
      success: false,
      error_code: res.status || 'EMAIL_FAILED',
      message: res.error || 'The email could not be sent.',
    };
  }

  await logAction('PASS_RESEND', 'participant', uid, { detail: { to: participant.email } });
  return { success: true, message: `Pass re-sent to ${participant.email}.` };
}

export async function bulkApprove(userIds) {
  const ids = (userIds || []).map((u) => String(u).trim().toUpperCase()).filter(Boolean);
  if (ids.length === 0) {
    return {
      success: false,
      error_code: 'VALIDATION_ERROR',
      message: 'No registrations selected.',
    };
  }
  if (ids.length > 100) {
    return { success: false, error_code: 'TOO_MANY', message: 'Approve at most 100 at a time.' };
  }

  const queueRows = await _queue_rows();
  const byId = Object.fromEntries(queueRows.map((r) => [r.user_id, r]));
  const approved = [];
  const skipped = [];

  for (const uid of ids) {
    const row = byId[uid];
    if (!row) {
      skipped.push({ user_id: uid, why: 'not found' });
    } else if (row.flags && row.flags.length > 0) {
      skipped.push({
        user_id: uid,
        why: row.flags.map((f) => f.toLowerCase().replace(/_/g, ' ')).join(', '),
      });
    } else if (!row.txn_ref) {
      skipped.push({ user_id: uid, why: 'no payment submitted' });
    } else {
      const res = await reviewPayment(uid, true);
      if (res.success) {
        approved.push(uid);
      } else {
        skipped.push({ user_id: uid, why: res.message || 'failed' });
      }
    }
  }

  return {
    success: true,
    approved,
    skipped,
    message: `Approved ${approved.length}, skipped ${skipped.length}.`,
  };
}

export async function dashboard(mode = 'registration', admin = null) {
  const adm = admin || getAdminContext() || {};
  const role = String(adm.role || '').toUpperCase();

  const [people, pays, events, regs, teams] = await Promise.all([
    _participants(),
    latestPayments(),
    buildEventRows({}),
    _registrations(),
    _teams(),
  ]);

  const npay = (s) =>
    people.filter((p) => String(p.payment_status || '').toUpperCase() === s).length;
  const payVals = Object.values(pays);
  const awaiting = payVals.filter(
    (pay) => pay.txn_ref && String(pay.status || '').toUpperCase() === 'PENDING'
  ).length;

  const totals = {
    participants: people.length,
    payment_approved: npay('APPROVED'),
    payment_pending: npay('PENDING'),
    payment_rejected: npay('REJECTED'),
    awaiting_review: awaiting,
    veg: people.filter((p) => String(p.food_preference || '').toUpperCase() === 'VEG').length,
    non_veg: people.filter((p) => String(p.food_preference || '').toUpperCase() === 'NON_VEG')
      .length,
    event_registrations: regs.length,
    teams_confirmed: teams.filter((t) => String(t.status || '').toUpperCase() === 'CONFIRMED').length,
    teams_awaiting: teams.filter(
      (t) => String(t.status || '').toUpperCase() === 'PENDING_ACCEPTANCE'
    ).length,
  };

  const revenue = {
    collected: payVals
      .filter((p) => String(p.status || '').toUpperCase() === 'APPROVED')
      .reduce((acc, p) => acc + Number(p.amount || 0), 0),
    pending: payVals
      .filter((p) => p.txn_ref && String(p.status || '').toUpperCase() === 'PENDING')
      .reduce((acc, p) => acc + Number(p.amount || 0), 0),
  };

  const trendMap = {};
  const collegesMap = {};
  for (const p of people) {
    const d = (p.created_at || '').slice(0, 10);
    if (d) trendMap[d] = (trendMap[d] || 0) + 1;
    const col = p.college || '—';
    collegesMap[col] = (collegesMap[col] || 0) + 1;
  }

  let timedOut = 0;
  const pendingTeamIds = new Set(
    teams
      .filter((t) => String(t.status || '').toUpperCase() === 'PENDING_ACCEPTANCE')
      .map((t) => t.team_id)
  );
  if (pendingTeamIds.size > 0) {
    const members = await db.select('team_members', 'select=team_id,accept_status,invited_at');
    for (const m of members) {
      if (
        pendingTeamIds.has(m.team_id) &&
        String(m.accept_status || '').toUpperCase() === 'PENDING' &&
        hoursSince(m.invited_at) > 24
      ) {
        timedOut += 1;
      }
    }
  }

  const now = new Date();
  const in48h = new Date(now.getTime() + 48 * 3600 * 1000);
  const attention = {
    payments_over_24h: payVals.filter(
      (pay) =>
        pay.txn_ref &&
        String(pay.status || '').toUpperCase() === 'PENDING' &&
        hoursSince(pay.created_at) > 24
    ).length,
    payments_pending: awaiting,
    payments_rejected: totals.payment_rejected,
    held_registrations: regs.filter((r) => String(r.status || '').toUpperCase() === 'HELD').length,
    teams_timed_out: timedOut,
    events_near_full: events.filter((e) => e.state === 'NEARLY_FULL').length,
    events_full: events.filter((e) => e.state === 'FULL').length,
    events_closing_48h: events.filter((e) => {
      const c = parseDate(e.reg_closes_at);
      return e.is_active && c && now <= c && c <= in48h;
    }).length,
  };

  const notJuniors =
    role === 'SUPER_ADMIN' ? '' : '&or=(target_type.is.null,target_type.neq.junior)';
  const [ok, recent] = await pubClient.get(
    `admin_audit_log?select=admin_name,action,target_type,target_id,created_at${notJuniors}&order=created_at.desc&limit=12`
  );

  let data = {
    generated_at: nowIso(),
    mode,
    role,
    totals,
    revenue,
    capacity: events,
    trend: Object.entries(trendMap)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([d, n]) => ({ d, n })),
    colleges: Object.entries(collegesMap)
      .sort(([, a], [, b]) => b - a)
      .slice(0, 10)
      .map(([college, n]) => ({ college, n })),
    attention,
    recent: ok && Array.isArray(recent) ? recent : [],
  };

  if (role === 'EVENT_COORDINATOR') {
    const allowed = new Set(adm.allowed_events || []);
    data.capacity = data.capacity.filter((e) => allowed.has(e.event_code));
    delete data.revenue;
    delete data.colleges;
    delete data.recent;
    delete attention.payments_over_24h;
    delete attention.payments_pending;
    delete attention.payments_rejected;
  } else if (role === 'GATE_ADMIN' || role === 'FOOD_ADMIN') {
    data = { generated_at: data.generated_at, mode, role, totals };
  } else if (role === 'TREASURER') {
    delete data.colleges;
  }

  return { success: true, dashboard: data };
}

function deskNoteParts(note) {
  const parts = String(note || '').split(' | ', 3);
  const method = parts.length > 1 ? parts[1] : '';
  const who =
    parts.length > 2 && parts[2].startsWith('collected by ')
      ? parts[2].slice('collected by '.length)
      : '';
  return [method, who.trim() || 'unknown'];
}

async function deskLogins() {
  if (_panelOverrides._desk_logins) {
    return _panelOverrides._desk_logins();
  }
  const [ok, rows] = await pubClient.get(
    'admin_users?select=id,username,name&role=eq.SPOT_DESK&is_active=eq.true&order=username'
  );
  return ok && Array.isArray(rows) ? rows : [];
}

export async function spotSummary(admin = null) {
  const adm = admin || getAdminContext() || {};
  const { pays, spotRegs, capacity, logins } = await cachedReads(async () => {
    await prefetch(
      'events',
      'registrations',
      'teams',
      'participants',
      'spot_payments',
      'spot_registrations'
    );
    const [rawPays, sRegs, cap, lgs] = await Promise.all([
      cached('spot_payments', _READERS.spot_payments),
      cached('spot_registrations', _READERS.spot_registrations),
      buildEventRows({ role: 'SUPER_ADMIN' }),
      deskLogins(),
    ]);
    return {
      pays: rawPays.filter(
        (p) => isSpotNote(p.approval_note) && String(p.status || '').toUpperCase() === 'APPROVED'
      ),
      spotRegs: sRegs,
      capacity: cap,
      logins: lgs,
    };
  });

  const money = (rows) => ({
    count: rows.length,
    amount: rows.reduce((acc, r) => acc + Number(r.amount || 0), 0),
  });
  const figures = (rows) => ({
    participants: new Set(rows.map((r) => r.user_id)).size,
    cash: money(rows.filter((r) => deskNoteParts(r.approval_note)[0] === 'Cash')),
    upi: money(rows.filter((r) => deskNoteParts(r.approval_note)[0] === 'UPI')),
    total: money(rows),
  });

  const upiByLogin = Object.fromEntries(
    deskUpiAccounts()
      .filter((a) => a.admin)
      .map((a) => [a.admin, a])
  );

  const byId = Object.fromEntries(logins.map((l) => [String(l.id), l]));
  const byName = Object.fromEntries(logins.map((l) => [String(l.name || ''), l]));
  const rowsFor = Object.fromEntries(logins.map((l) => [l.username, []]));
  const others = {};

  for (const p of pays) {
    const [, who] = deskNoteParts(p.approval_note);
    const login =
      byId[String(p.approved_by || '')] || (p.approved_by ? null : byName[who]);
    if (login) {
      rowsFor[login.username].push(p);
    } else {
      if (!others[who]) others[who] = [];
      others[who].push(p);
    }
  }

  const tills = logins.map((l) => {
    const account = upiByLogin[String(l.username).toLowerCase()];
    return {
      username: l.username,
      name: l.name || l.username,
      upi_account: account ? { label: account.label, upi_id: account.upi_id } : null,
      ...figures(rowsFor[l.username] || []),
    };
  });

  for (const who of Object.keys(others).sort((a, b) =>
    a.toLowerCase().localeCompare(b.toLowerCase())
  )) {
    tills.push({ username: null, name: who, upi_account: null, ...figures(others[who]) });
  }

  const deskHeads = {};
  const deskTeams = {};
  for (const r of spotRegs) {
    if (!deskHeads[r.event_code]) deskHeads[r.event_code] = new Set();
    deskHeads[r.event_code].add(r.user_id);
    if (r.team_id) {
      if (!deskTeams[r.event_code]) deskTeams[r.event_code] = new Set();
      deskTeams[r.event_code].add(r.team_id);
    }
  }
  for (const e of capacity) {
    const code = e.event_code;
    e.desk_used =
      e.capacity_unit === 'TEAMS' ? deskTeams[code]?.size || 0 : deskHeads[code]?.size || 0;
  }

  const summary = { generated_at: nowIso(), fee: ON_SPOT_FEE, capacity };
  if (String(adm.role || '').toUpperCase() === 'SPOT_DESK') {
    const username = String(adm.username || '').trim().toLowerCase();
    let mine = tills.find((t) => String(t.username || '').toLowerCase() === username) || null;
    if (!mine) {
      const account = upiByLogin[username];
      mine = {
        username: adm.username,
        name: adm.name || adm.username,
        upi_account: account ? { label: account.label, upi_id: account.upi_id } : null,
        ...figures(pays.filter((p) => String(p.approved_by || '') === String(adm.id || ''))),
      };
    }
    Object.assign(summary, { scope: 'MINE', me: mine });
  } else {
    Object.assign(summary, { scope: 'ALL', tills, total: figures(pays) });
  }

  return { success: true, summary };
}

export const ALLOWED_SETTINGS = new Set([
  'registration_fee',
  'default_reg_closes_at',
  'short_film_closes_at',
  'event_date',
  'allow_tight_b1',
  'warn_tight_b1',
  'team_accept_timeout_h',
]);

export async function getSettings() {
  return { success: true, settings: await pubClient.getSettings() };
}

export async function updateSettings(patch) {
  const unknown = Object.keys(patch).filter((k) => !ALLOWED_SETTINGS.has(k));
  if (unknown.length > 0) {
    return {
      success: false,
      error_code: 'UNKNOWN_SETTING',
      message: `Not a known setting: ${unknown.sort().join(', ')}.`,
    };
  }

  const admin = getAdminContext() || {};
  for (const [key, value] of Object.entries(patch)) {
    await fetch(`${SUPABASE_URL}/rest/v1/app_settings?key=eq.${key}`, {
      method: 'PATCH',
      headers: getHeaders('minimal'),
      body: JSON.stringify({
        value,
        updated_by: admin.name || 'admin',
        updated_at: nowIso(),
      }),
      signal: AbortSignal.timeout(6000),
    });
  }
  await logAction('SETTINGS_UPDATE', 'setting', Object.keys(patch).sort().join(','), {
    detail: patch,
  });
  return { success: true, message: 'Settings saved.' };
}
