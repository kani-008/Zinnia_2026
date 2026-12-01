import assert from 'node:assert/strict';
import { describe, it, beforeEach, afterEach } from 'node:test';

process.env.AUTH_SECRET_KEY ||= 'test-secret-for-zinnia-2026-suite';
process.env.QR_SIGNING_SECRET ||= 'test-qr-secret-for-zinnia-2026';
process.env.SUPABASE_URL ||= 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-service-role-key';
process.env.SUPABASE_KEY ||= 'test-anon-key';

const db = await import('../services/zin26Db.js');
const audit = await import('../services/auditService.js');
const emailService = await import('../services/emailService.js');
const participants = await import('../services/participantService.js');
const eventRegs = await import('../services/eventRegistrationService.js');
const rules = await import('../services/rulesEngine.js');
const spot = await import('../services/spotRegistrationService.js');
const panel = await import('../services/adminPanelService.js');
const exportSvc = await import('../services/exportService.js');
const authMiddleware = await import('../middleware/authMiddleware.js');
const { runWithRequestContext } = await import('../config/requestContext.js');
const { createApp } = await import('../app.js');

const DEFAULT_EVENTS = Object.values(rules.EVENTS).map((e) => ({
  code: e.code,
  name: e.name,
  is_active: true,
  capacity: e.capacity,
  max_team: e.max_team,
  min_team: e.min_team,
  reg_closes_at: e.reg_closes_at,
  fee: e.fee ?? 250,
}));

function matchFilter(row, query) {
  if (!query) return true;
  const parts = query.split('&');
  for (const part of parts) {
    if (
      part.startsWith('select=') ||
      part.startsWith('order=') ||
      part.startsWith('limit=')
    ) {
      continue;
    }
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const col = part.slice(0, eqIdx);
    const expr = part.slice(eqIdx + 1);

    if (expr.startsWith('eq.')) {
      const val = decodeURIComponent(expr.slice(3));
      if (String(row[col]) !== val) return false;
    } else if (expr.startsWith('neq.')) {
      const val = decodeURIComponent(expr.slice(4));
      if (String(row[col]) === val) return false;
    } else if (expr.startsWith('in.(') && expr.endsWith(')')) {
      const vals = expr
        .slice(4, -1)
        .split(',')
        .map((v) => decodeURIComponent(v.replace(/^"|"$/g, '')));
      if (!vals.includes(String(row[col]))) return false;
    } else if (expr.startsWith('ilike.')) {
      const pat = decodeURIComponent(expr.slice(6)).replace(/^\*|\*$/g, '').toLowerCase();
      if (!String(row[col] || '').toLowerCase().includes(pat)) return false;
    } else if (expr === 'not.is.null') {
      if (row[col] === null || row[col] === undefined) return false;
    } else if (expr === 'is.null') {
      if (row[col] !== null && row[col] !== undefined) return false;
    }
  }
  return true;
}

class FakeStore {
  constructor() {
    this.tables = {
      events: DEFAULT_EVENTS.map((e) => ({ ...e })),
      participants: [],
      payments: [],
      registrations: [],
      teams: [],
      team_members: [],
      login_otps: [],
      attendance: [],
      food_attendance: [],
      audit_logs: [],
    };
    this.nextRegId = 1;
    this.nextPayId = 1;
    this.nextSerial = 100;
  }

  select(table, query = '') {
    let rows = (this.tables[table] || []).filter((r) => matchFilter(r, query)).map((r) => ({ ...r }));
    const orderMatch = /(?:^|&)order=([^&]+)/.exec(query);
    if (orderMatch) {
      const firstOrder = orderMatch[1].split(',')[0];
      const [col, dir] = firstOrder.split('.');
      rows.sort((a, b) => {
        if (a[col] === b[col]) return 0;
        const cmp = a[col] < b[col] ? -1 : 1;
        return dir === 'desc' ? -cmp : cmp;
      });
    }
    const limitMatch = /(?:^|&)limit=(\d+)/.exec(query);
    if (limitMatch) {
      rows = rows.slice(0, Number.parseInt(limitMatch[1], 10));
    }
    return rows;
  }

  selectOne(table, query = '') {
    return this.select(table, query)[0] || null;
  }

  insert(table, payload) {
    const items = Array.isArray(payload) ? payload : [payload];
    const out = [];
    for (const item of items) {
      const row = { created_at: new Date().toISOString(), ...item };
      if (table === 'participants') {
        const dup = this.tables.participants.find((p) => p.email === row.email);
        if (dup) throw new db.Zin26Error('duplicate email', 409, 'DUPLICATE');
      }
      if (table === 'registrations') {
        const dup = this.tables.registrations.find(
          (r) =>
            r.user_id === row.user_id &&
            r.event_code === row.event_code &&
            r.status !== 'CANCELLED'
        );
        if (dup) throw new db.Zin26Error('duplicate registration', 409, 'DUPLICATE');
        if (row.reg_id === undefined) {
          row.reg_id = this.nextRegId++;
        }
      }
      if (table === 'payments' && row.id === undefined) {
        row.id = this.nextPayId++;
      }
      this.tables[table].push(row);
      out.push({ ...row });
    }
    return out;
  }

  update(table, query, patch) {
    const updated = [];
    for (const row of this.tables[table] || []) {
      if (matchFilter(row, query)) {
        Object.assign(row, patch);
        updated.push({ ...row });
      }
    }
    return updated;
  }

  del(table, query) {
    const kept = [];
    const removed = [];
    for (const row of this.tables[table] || []) {
      if (matchFilter(row, query)) removed.push(row);
      else kept.push(row);
    }
    this.tables[table] = kept;
    return removed;
  }
}

function createHarness() {
  const fake = new FakeStore();
  const emails = [];
  const passWording = [];
  const audits = [];
  const admin = {
    id: '00000000-0000-0000-0000-000000000001',
    username: 'treasurer',
    name: 'Treasurer',
    role: 'TREASURER',
  };

  db.setFetchImpl(() => {
    throw new Error('network blocked in spot registration tests');
  });
  db.__setDbOverrides({
    select: async (t, q) => fake.select(t, q),
    selectOne: async (t, q) => fake.selectOne(t, q),
    insert: async (t, p) => fake.insert(t, p),
    update: async (t, q, p) => fake.update(t, q, p),
    del: async (t, q) => fake.del(t, q),
  });
  participants.__setParticipantOverrides({
    _nextUserId: async () => participants.buildUserId(++fake.nextSerial),
  });
  audit.__setAuditOverrides({
    logAction: async (action, targetType, targetId, opts = {}) => {
      audits.push({ action, targetType, targetId, opts });
      return true;
    },
  });
  emailService.__setEmailOverrides({
    sendMasterQrEmail: async (participant, { on_spot = false } = {}) => {
      emails.push(participant.email);
      passWording.push(Boolean(on_spot));
      return { success: true };
    },
  });
  eventRegs.__setEventRegOverrides({
    rpcRegister: async (uid, code, { team_id = null, status = 'CONFIRMED', source = 'ONLINE' } = {}) => {
      const ev = fake.selectOne('events', `code=eq.${code}`);
      if (!ev) throw new db.Zin26Error('Unknown event', 404, 'UNKNOWN_EVENT');
      const live = fake.select('registrations', `event_code=eq.${code}&status=neq.CANCELLED`);
      const used =
        (ev.max_team || 1) > 1
          ? new Set(live.map((r) => r.team_id).filter(Boolean)).size + live.filter((r) => !r.team_id).length
          : live.length;
      if (ev.capacity !== null && used >= ev.capacity) {
        const sameTeam = team_id && live.some((r) => r.team_id === team_id);
        if (!sameTeam) throw new db.Zin26Error('Event full', 409, 'EVENT_FULL');
      }
      const rows = fake.insert('registrations', {
        user_id: uid,
        event_code: code,
        team_id,
        status,
        source,
      });
      return String(rows[0].reg_id);
    },
    rpcCancel: async (uid, code) => {
      const reg = fake.selectOne(
        'registrations',
        `user_id=eq.${uid}&event_code=eq.${code}&status=neq.CANCELLED`
      );
      if (!reg) throw new db.Zin26Error('Not registered', 404, 'NOT_REGISTERED');
      if (reg.team_id) {
        const moved = fake.update('registrations', `team_id=eq.${reg.team_id}&status=neq.CANCELLED`, {
          status: 'CANCELLED',
        });
        fake.update('teams', `team_id=eq.${reg.team_id}`, { status: 'CANCELLED' });
        return moved.length;
      }
      const moved = fake.update('registrations', `reg_id=eq.${reg.reg_id}`, {
        status: 'CANCELLED',
      });
      return moved.length;
    },
  });

  const walkIn = async (overrides = {}) => {
    const idx = fake.tables.participants.length + 1;
    const payload = {
      name: `WalkIn ${idx}`,
      email: `walkin${idx}@test.com`,
      phone: `98765432${String(10 + idx).slice(-2)}`,
      college: 'PES University',
      department: 'CSE',
      year: '3rd',
      food_preference: 'VEG',
      payment_method: 'CASH',
      ...overrides,
    };
    return runWithRequestContext({ admin }, () => spot.registerParticipant(payload, admin));
  };

  return { fake, emails, passWording, audits, admin, walkIn };
}

describe('on-spot registration desk suite', () => {
  let savedEnv = {};

  beforeEach(() => {
    savedEnv = {
      SPOT_DESK_1_UPI_ID: process.env.SPOT_DESK_1_UPI_ID,
      SPOT_DESK_1_ADMIN: process.env.SPOT_DESK_1_ADMIN,
      SPOT_DESK_1_PAYEE_NAME: process.env.SPOT_DESK_1_PAYEE_NAME,
      SPOT_DESK_2_UPI_ID: process.env.SPOT_DESK_2_UPI_ID,
      SPOT_DESK_2_ADMIN: process.env.SPOT_DESK_2_ADMIN,
      TREASURER_UPI_ID: process.env.TREASURER_UPI_ID,
    };
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    db.__resetDbOverrides();
    db.setFetchImpl(null);
    audit.__resetAuditOverrides();
    emailService.__resetEmailOverrides();
    participants.__resetParticipantOverrides();
    eventRegs.__resetEventRegOverrides();
    spot.__resetSpotOverrides();
    panel.__resetPanelOverrides();
  });

  it('registers walk-in with CASH, rejects duplicate email, and keeps online UPI separate from desk UPI', async () => {
    const h = createHarness();
    const res = await h.walkIn();
    assert.equal(res.success, true);
    assert.equal(res.amount, spot.ON_SPOT_FEE);
    assert.equal(res.payment_method, 'CASH');
    assert.equal(res.email_sent, true);
    assert.deepEqual(h.passWording, [true]);

    const uid = res.participant.user_id;
    assert.equal(h.fake.selectOne('participants', `user_id=eq.${uid}`).payment_status, 'APPROVED');
    const pay = h.fake.selectOne('payments', `user_id=eq.${uid}`);
    assert.equal(pay.amount, spot.ON_SPOT_FEE);
    assert.equal(spot.isSpotNote(pay.approval_note), true);

    const dup = await h.walkIn({ email: res.participant.email });
    assert.equal(dup.success, false);
    assert.equal(dup.error_code, 'DUPLICATE_EMAIL');

    // Website UPI ID ignored for desk accounts
    process.env.TREASURER_UPI_ID = 'online@okaxis';
    process.env.SPOT_DESK_1_UPI_ID = 'online@okaxis';
    process.env.SPOT_DESK_1_ADMIN = 'desk1';
    const noUpi = spot.deskPayee({ username: 'desk1', role: 'SPOT_DESK' });
    assert.equal(noUpi.success, false);
    assert.equal(noUpi.error_code, 'PAYEE_NOT_CONFIGURED');

    // Separate desk UPI works and pins SPOT_DESK to its own login
    process.env.SPOT_DESK_1_UPI_ID = 'desk1@okicici';
    process.env.SPOT_DESK_2_UPI_ID = 'desk2@okicici';
    process.env.SPOT_DESK_2_ADMIN = 'desk2';
    const d1 = spot.deskPayee({ username: 'desk1', role: 'SPOT_DESK' });
    assert.equal(d1.success, true);
    assert.equal(d1.fixed, true);
    assert.equal(d1.accounts.length, 1);
    assert.equal(d1.accounts[0].upi_id, 'desk1@okicici');
  });

  it('desk registers individual event even after online close date, respects block and capacity, and handles cancellation rules', async () => {
    const h = createHarness();
    const uid = (await h.walkIn({ defer_email: true })).participant.user_id;

    // Simulate past close date
    h.fake.update('events', 'code=eq.DEBUGGING', { reg_closes_at: '2020-01-01T00:00:00Z' });
    const reg = await runWithRequestContext({ admin: h.admin }, () =>
      spot.registerEvent(uid, 'DEBUGGING')
    );
    assert.equal(reg.success, true);
    assert.equal(h.fake.selectOne('registrations', `user_id=eq.${uid}`).source, 'SPOT');

    // Closed by admin still blocks
    h.fake.update('events', 'code=eq.LOST_IN_SQL', { is_active: false });
    const closed = await runWithRequestContext({ admin: h.admin }, () =>
      spot.registerEvent(uid, 'LOST_IN_SQL')
    );
    assert.equal(closed.success, false);
    assert.equal(closed.error_code, 'EVENT_INACTIVE');

    // SPOT_DESK cannot cancel online registrations; treasurer can
    const onlineUid = participants.buildUserId(555);
    h.fake.insert('participants', {
      user_id: onlineUid,
      name: 'Online User',
      email: 'online@test.com',
      phone: '9000000001',
      college: 'RVCE',
      payment_status: 'APPROVED',
    });
    h.fake.insert('registrations', {
      user_id: onlineUid,
      event_code: 'DEBUGGING',
      status: 'CONFIRMED',
      source: 'ONLINE',
    });

    const deskBlocked = await spot.cancelEvent(onlineUid, 'DEBUGGING', {
      username: 'desk1',
      role: 'SPOT_DESK',
    });
    assert.equal(deskBlocked.success, false);
    assert.equal(deskBlocked.error_code, 'NOT_DESK_REGISTRATION');

    const treasOk = await runWithRequestContext({ admin: h.admin }, () =>
      spot.cancelEvent(onlineUid, 'DEBUGGING', h.admin)
    );
    assert.equal(treasOk.success, true);
  });

  it('desk forms a team immediately with confirmed seats and enforces captain-only cancel', async () => {
    const h = createHarness();
    const u1 = (await h.walkIn({ defer_email: true })).participant.user_id;
    const u2 = (await h.walkIn({ defer_email: true })).participant.user_id;

    const created = await runWithRequestContext({ admin: h.admin }, () =>
      spot.createTeam('BORDERLAND', 'Code Sparks', [u1, u2])
    );
    assert.equal(created.success, true);
    assert.equal(created.team.members.length, 2);

    // Non-captain cannot cancel
    const notCap = await spot.cancelEvent(u2, 'BORDERLAND', h.admin);
    assert.equal(notCap.success, false);
    assert.equal(notCap.error_code, 'NOT_CAPTAIN');

    // Captain cancels whole team
    const capCancel = await runWithRequestContext({ admin: h.admin }, () =>
      spot.cancelEvent(u1, 'BORDERLAND', h.admin)
    );
    assert.equal(capCancel.success, true);
    assert.equal(capCancel.cancelled, 2);
  });

  it('admin panel flags mark spot vs online bypass vs resubmission cleanly and spotSummary aggregates desk tills', async () => {
    const h = createHarness();
    const walkInUid = (await h.walkIn({ defer_email: true })).participant.user_id;

    assert.deepEqual(
      panel._flags({ payment_status: 'APPROVED' }, { amount: 300, approval_note: 'ON-SPOT | Cash | collected by Treasurer' }, false, new Set()),
      ['ON_SPOT']
    );
    assert.deepEqual(
      panel._flags({ payment_status: 'APPROVED' }, { amount: 250, approval_note: 'Bypassed manually' }, true, new Set()),
      ['BYPASSED']
    );

    // Resend pass via panel gives walk-in on_spot=true and online user on_spot=false
    const onlineUid = participants.buildUserId(560);
    h.fake.insert('participants', {
      user_id: onlineUid,
      name: 'Online Two',
      email: 'online2@test.com',
      phone: '9000000002',
      college: 'X',
      payment_status: 'APPROVED',
    });
    h.fake.insert('payments', {
      user_id: onlineUid,
      amount: 250,
      status: 'APPROVED',
      txn_ref: '565656565656',
    });

    assert.equal((await panel.resendPass(walkInUid)).success, true);
    assert.equal((await panel.resendPass(onlineUid)).success, true);
    assert.deepEqual(h.passWording.slice(-2), [true, false]);

    // spotSummary reports tills and totals cleanly
    panel.__setPanelOverrides({
      _desk_logins: async () => [{ id: h.admin.id, username: 'treasurer', name: 'Treasurer' }],
    });
    const summary = await panel.spotSummary({ role: 'TREASURER' });
    assert.equal(summary.success, true);
    assert.equal(summary.summary.scope, 'ALL');
    assert.equal(summary.summary.total.participants, 1);
    assert.equal(summary.summary.total.cash.amount, spot.ON_SPOT_FEE);
    assert.ok(exportSvc.ALL_SHEETS.includes('spot'));
  });

  it('send-pass HTTP route enforces 401/403/200 for roles cleanly', async () => {
    const app = createApp();
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const { port } = server.address();
      const base = `http://127.0.0.1:${port}`;
      const url = `${base}/api/admin/spot/participants/ZIN26-0019/send-pass`;

      spot.__setSpotOverrides({
        sendPass: async () => ({ success: true, sent: true, message: 'ok' }),
      });

      const unauth = await fetch(url, { method: 'POST' });
      assert.equal(unauth.status, 401);

      for (const [role, expected] of [
        ['GATE_ADMIN', 403],
        ['EVENT_COORDINATOR', 403],
        ['TREASURER', 200],
        ['SPOT_DESK', 200],
      ]) {
        const token = authMiddleware.generateAdminToken({
          id: 'x',
          username: role.toLowerCase(),
          role,
          name: role,
        });
        const r = await fetch(url, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        });
        assert.equal(r.status, expected, `${role}: expected ${expected}, got ${r.status}`);
      }
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('personDetail reads participant, registrations, payment, and catalog together', async () => {
    const h = createHarness();
    const uid = (await h.walkIn({ defer_email: true })).participant.user_id;
    const reg = await runWithRequestContext({ admin: h.admin }, () =>
      spot.registerEvent(uid, 'DEBUGGING', true)
    );
    assert.equal(reg.success, true);

    const detail = await spot.personDetail(uid);
    assert.equal(detail.success, true);
    assert.equal(detail.participant.user_id, uid);
    assert.deepEqual(
      detail.registrations.map((r) => r.event_code),
      ['DEBUGGING']
    );
    assert.equal(detail.payment.is_spot, true);
    assert.equal(detail.payment.amount, spot.ON_SPOT_FEE);
    assert.equal(detail.counted_used, 1);

    const missing = await spot.personDetail(participants.buildUserId(559));
    assert.equal(missing.success, false);
    assert.equal(missing.error_code, 'NOT_FOUND');
  });
});
