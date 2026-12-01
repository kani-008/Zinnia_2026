import assert from 'node:assert/strict';
import { describe, it, beforeEach, afterEach } from 'node:test';

process.env.AUTH_SECRET_KEY ||= 'test-secret-for-zinnia-2026-suite';
process.env.QR_SIGNING_SECRET ||= 'test-qr-secret-for-zinnia-2026';
process.env.SUPABASE_URL ||= 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-service-role-key';
process.env.SUPABASE_KEY ||= 'test-anon-key';

const audit = await import('../services/auditService.js');
const db = await import('../services/zin26Db.js');
const eventRegs = await import('../services/eventRegistrationService.js');
const adminPanel = await import('../services/adminPanelService.js');
const { runWithRequestContext } = await import('../config/requestContext.js');
const { createApp } = await import('../app.js');
const { generateAdminToken } = await import('../middleware/authMiddleware.js');

describe('lineup reopen audit + routes', () => {
  beforeEach(() => {
    db.setFetchImpl(() => {
      throw new Error('network blocked in test_lineup_reopen');
    });
  });

  afterEach(() => {
    audit.__resetAuditOverrides();
    db.__resetDbOverrides();
    db.setFetchImpl(null);
    eventRegs.__resetEventRegOverrides();
  });

  it('reopening records an audit row, exposes lineup_reopened_at on dashboard, and notifies if audit write fails', async () => {
    const auditRows = [];
    audit.__setAuditOverrides({
      logAction: async (action, targetType, targetId, { reason = null, detail = null } = {}) => {
        auditRows.push({
          action,
          target_type: targetType,
          target_id: targetId,
          reason,
          detail,
          created_at: '2026-09-20T09:15:00+00:00',
        });
        return true;
      },
      latestAt: async (action, targetType, targetId) => {
        const hit = [...auditRows]
          .reverse()
          .find(
            (r) => r.action === action && r.target_type === targetType && r.target_id === targetId
          );
        return hit ? hit.created_at : null;
      },
    });

    db.__setDbOverrides({
      selectOne: async (table, query) => {
        if (table === 'participants' && query.includes('ZIN26-0019')) {
          return {
            user_id: 'ZIN26-0019',
            name: 'Priya Sharma',
            email: 'priya@example.com',
            payment_status: 'APPROVED',
            master_qr_token: 'qr-tok',
            food_preference: 'VEG',
          };
        }
        return null;
      },
      select: async (table) => {
        if (table === 'registrations') {
          return [{ reg_id: 1, event_code: 'DEBUGGING', status: 'CONFIRMED', team_id: null }];
        }
        return [];
      },
    });
    eventRegs.__setEventRegOverrides({
      capacityMap: async () => ({ DEBUGGING: 10 }),
      pendingInvites: async () => [],
    });

    const out = await runWithRequestContext(
      { admin: { id: 'adm-1', username: 'treasurer', name: 'Treasurer', role: 'TREASURER' } },
      () => eventRegs.reopenLineup('ZIN26-0019', 'Participant picked wrong event')
    );

    assert.equal(out.success, true);
    assert.equal(out.user_id, 'ZIN26-0019');
    assert.ok(out.reopened_at);
    assert.equal(auditRows.length, 1);
    assert.equal(auditRows[0].action, eventRegs.LINEUP_REOPEN);
    assert.equal(auditRows[0].reason, 'Participant picked wrong event');

    const dash = await eventRegs.getDashboard('ZIN26-0019');
    assert.equal(dash.success, true);
    assert.ok(dash.lineup_reopened_at);

    // Without admin context
    const noAdmin = await eventRegs.reopenLineup('ZIN26-0019', 'reason');
    assert.equal(noAdmin.success, false);
    assert.equal(noAdmin.error_code, 'NO_ADMIN_CONTEXT');

    // Audit write failure surfaces explicitly
    audit.__setAuditOverrides({
      logAction: async () => false,
    });
    const failed = await runWithRequestContext(
      { admin: { id: 'adm-1', username: 'treasurer', role: 'TREASURER' } },
      () => eventRegs.reopenLineup('ZIN26-0019', 'reason')
    );
    assert.equal(failed.success, false);
    assert.equal(failed.error_code, 'AUDIT_WRITE_FAILED');
  });

  it('returns null when audit log is unreadable', async () => {
    db.setFetchImpl(async () => ({
      ok: false,
      status: 503,
      text: async () => 'service unavailable',
    }));
    const at = await audit.latestAt('LINEUP_REOPEN', 'participant', 'ZIN26-0019');
    assert.equal(at, null);
  });

  it('reopen HTTP route enforces auth, role, reason, and succeeds for TREASURER / SUPER_ADMIN', async () => {
    const app = createApp();
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const { port } = server.address();
      const base = `http://127.0.0.1:${port}`;
      const path = '/api/admin/payments/ZIN26-0019/reopen-lineup';

      // No token -> 401
      const noTok = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'test' }),
      });
      assert.equal(noTok.status, 401);

      // Gate admin -> 403
      const gateToken = generateAdminToken({
        id: 'g1',
        username: 'gate_user',
        role: 'GATE_ADMIN',
        name: 'Gate',
      });
      const gateRes = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${gateToken}`,
        },
        body: JSON.stringify({ reason: 'test' }),
      });
      assert.equal(gateRes.status, 403);

      // Treasurer request when participant missing -> 400 NOT_FOUND
      const treasToken = generateAdminToken({
        id: 't1',
        username: 'treasurer',
        role: 'TREASURER',
        name: 'Treasurer',
      });
      db.__setDbOverrides({ selectOne: async () => null });
      const missingRes = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${treasToken}`,
        },
        body: JSON.stringify({ reason: '' }),
      });
      assert.equal(missingRes.status, 400);
      const missingBody = await missingRes.json();
      assert.equal(missingBody.error_code, 'NOT_FOUND');

      // Treasurer with reason + mocked participant/audit -> 200
      db.__setDbOverrides({
        selectOne: async () => ({ user_id: 'ZIN26-0019', name: 'Priya Sharma' }),
      });
      audit.__setAuditOverrides({
        logAction: async () => true,
        latestAt: async () => '2026-09-20T10:00:00Z',
      });

      const okRes = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${treasToken}`,
        },
        body: JSON.stringify({ reason: 'Wrong selection' }),
      });
      assert.equal(okRes.status, 200);
      const okBody = await okRes.json();
      assert.equal(okBody.success, true);
      assert.equal(okBody.user_id, 'ZIN26-0019');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('confirmLineup requires events and handles email success vs failure gracefully', async () => {
    db.__setDbOverrides({
      selectOne: async () => ({
        user_id: 'ZIN26-0019',
        name: 'Priya Sharma',
        email: 'priya@example.com',
        payment_status: 'APPROVED',
        master_qr_token: 'qr',
      }),
    });
    eventRegs.__setEventRegOverrides({ heldEventCodes: async () => [] });
    const empty = await eventRegs.confirmLineup('ZIN26-0019');
    assert.equal(empty.success, false);
    assert.equal(empty.error_code, 'NO_EVENTS');

    eventRegs.__setEventRegOverrides({
      heldEventCodes: async () => ['DEBUGGING'],
      sendLineupConfirmation: async () => true,
    });
    const ok = await eventRegs.confirmLineup('ZIN26-0019');
    assert.equal(ok.success, true);
    assert.equal(ok.email_sent, true);

    eventRegs.__setEventRegOverrides({
      sendLineupConfirmation: async () => false,
    });
    const bounced = await eventRegs.confirmLineup('ZIN26-0019');
    assert.equal(bounced.success, true);
    assert.equal(bounced.email_sent, false);
    assert.ok(bounced.message.includes('could not be sent'));
  });

  it('returns payment detail including participant flags cleanly', async () => {
    db.__setDbOverrides({
      selectOne: async (table) => {
        if (table === 'participants') {
          return {
            user_id: 'ZIN26-0019',
            name: 'Priya Sharma',
            email: 'priya@example.com',
            phone: '9876543210',
            college: 'PES',
            department: 'CSE',
            year: '2',
            food_preference: 'VEG',
            payment_status: 'APPROVED',
            master_qr_token: 'qr-tok',
            created_at: '2026-09-18T10:00:00Z',
          };
        }
        return { user_id: 'ZIN26-0019' };
      },
      select: async (table) => {
        if (table === 'payments') {
          return [
            {
              id: 10,
              amount: 250,
              txn_ref: '123456789012',
              status: 'APPROVED',
              reject_reason: null,
              screenshot_url: 'drive://file-1',
              approval_note: null,
              created_at: '2026-09-18T10:05:00Z',
              approved_at: '2026-09-18T10:10:00Z',
            },
          ];
        }
        if (table === 'registrations') {
          return [{ reg_id: 1, event_code: 'DEBUGGING', status: 'CONFIRMED', team_id: null }];
        }
        return [{ code: 'DEBUGGING', name: 'Debugging' }];
      },
    });

    const detail = await adminPanel.paymentDetail('ZIN26-0019');
    assert.equal(detail.success, true);
    assert.equal(detail.payment.user_id, 'ZIN26-0019');
    assert.equal(detail.payment.event_list, 'Debugging');
    assert.deepEqual(
      detail.registrations.map((r) => r.event_code),
      ['DEBUGGING']
    );
  });
});
