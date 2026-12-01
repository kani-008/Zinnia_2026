import assert from 'node:assert/strict';
import { describe, it, beforeEach, afterEach } from 'node:test';
import ExcelJS from 'exceljs';

process.env.AUTH_SECRET_KEY ||= 'test-secret-for-zinnia-2026-suite';
process.env.QR_SIGNING_SECRET ||= 'test-qr-secret-for-zinnia-2026';
process.env.SUPABASE_URL ||= 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-service-role-key';
process.env.SUPABASE_KEY ||= 'test-anon-key';

const db = await import('../services/zin26Db.js');
const audit = await import('../services/auditService.js');
const emailService = await import('../services/emailService.js');
const juniors = await import('../services/juniorService.js');
const exportSvc = await import('../services/exportService.js');
const { createApp } = await import('../app.js');
const { generateAdminToken } = await import('../middleware/authMiddleware.js');

async function makeXlsxBuffer(rows) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Juniors');
  for (const r of rows) ws.addRow(r);
  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out);
}

describe('junior lunch passes (upload, store, invite email, gate, export, routes)', () => {
  beforeEach(() => {
    db.setFetchImpl(() => {
      throw new Error('network blocked in test_juniors');
    });
  });

  afterEach(() => {
    db.__resetDbOverrides();
    db.setFetchImpl(null);
    audit.__resetAuditOverrides();
    emailService.__resetEmailOverrides();
    juniors.__resetJuniorOverrides();
  });

  it('parses CSV (including BOM) and XLSX workbooks, flags problems and keeps good rows', async () => {
    const csv =
      '\uFEFFFull Name,Email Address,Veg / Non-Veg\n' +
      'Ananya Iyer,ANANYA@example.com,Veg\n' +
      'Rohan Das,rohan@example.com,Non-veg\n' +
      ',missing@example.com,Veg\n' +
      'Bad Mail,not-email,Veg\n' +
      'Dup Mail,ananya@example.com,NV\n' +
      'Bad Food,badfood@example.com,Vegan\n';

    const [rows, why] = await juniors.readSheet('juniors.csv', Buffer.from(csv, 'utf8'));
    assert.equal(why, '');
    assert.equal(rows.length, 6);
    assert.equal(rows[0].email, 'ananya@example.com');
    assert.equal(rows[0].food_preference, 'VEG');
    assert.equal(rows[0].problem, '');
    assert.equal(rows[1].food_preference, 'NON_VEG');
    assert.equal(rows[1].problem, '');
    assert.match(rows[2].problem, /Name is missing/);
    assert.match(rows[3].problem, /email does not look right/i);
    assert.match(rows[4].problem, /Same email as row 2/);
    assert.match(rows[5].problem, /Food must be Veg or Non-veg/);

    const xlsx = await makeXlsxBuffer([
      ['Name', 'Email', 'Food'],
      ['Meera Nair', 'meera@example.com', 'Non Veg'],
    ]);
    const [xRows, xWhy] = await juniors.readSheet('juniors.xlsx', xlsx);
    assert.equal(xWhy, '');
    assert.equal(xRows.length, 1);
    assert.deepEqual(xRows[0], {
      row: 2,
      name: 'Meera Nair',
      email: 'meera@example.com',
      food_preference: 'NON_VEG',
      problem: '',
    });
  });

  it('refuses oversized upload before parsing, and rejects bad extensions and over-300 rows', async () => {
    let called = false;
    juniors.__setJuniorOverrides({
      _table_from_upload: async () => {
        called = true;
        return [];
      },
    });
    const huge = Buffer.alloc(juniors.MAX_UPLOAD_BYTES + 1, 'a');
    const [, whyHuge] = await juniors.readSheet('big.csv', huge);
    assert.match(whyHuge, /over 1 MB/i);
    assert.equal(called, false);
    juniors.__resetJuniorOverrides();

    const [, whyBadExt] = await juniors.readSheet('juniors.txt', Buffer.from('Name,Email,Food\na,a@b.co,Veg'));
    assert.match(whyBadExt, /\.xlsx or \.csv/i);

    const manyRows = ['Name,Email,Food'];
    for (let i = 0; i < juniors.MAX_ROWS + 5; i += 1) {
      manyRows.push(`Junior ${i},j${i}@example.com,Veg`);
    }
    const [, whyMany] = await juniors.readSheet('many.csv', Buffer.from(manyRows.join('\n'), 'utf8'));
    assert.match(whyMany, /more than 300 rows/i);
  });

  it('preview detects existing juniors and Zinnia participants', async () => {
    db.__setDbOverrides({
      select: async (table) => {
        if (table === 'juniors') return [{ junior_id: 'ZIN26-J001', email: 'already@example.com' }];
        if (table === 'participants') return [{ user_id: 'ZIN26-0019', email: 'senior@example.com' }];
        return [];
      },
    });

    const csv =
      'Name,Email,Food\n' +
      'Fresh Kid,fresh@example.com,Veg\n' +
      'Old Junior,already@example.com,Veg\n' +
      'Senior Participant,senior@example.com,Non-veg\n';

    const out = await juniors.preview('juniors.csv', Buffer.from(csv, 'utf8'));
    assert.equal(out.success, true);
    assert.equal(out.ready, 1);
    assert.equal(out.skipped, 2);
    assert.equal(out.rows[0].problem, '');
    assert.match(out.rows[1].problem, /ZIN26-J001/);
    assert.match(out.rows[2].problem, /ZIN26-0019/);
  });

  it('add assigns sequential ZIN26-J codes, retries duplicate conflict once, and logs audit', async () => {
    const store = [{ junior_id: 'ZIN26-J002', email: 'existing@example.com' }];
    const audits = [];
    let attempt = 0;

    audit.__setAuditOverrides({
      logAction: async (action, targetType, targetId, opts) => {
        audits.push({ action, targetType, targetId, opts });
        return true;
      },
    });
    db.__setDbOverrides({
      select: async (table, query) => {
        if (table === 'juniors' && query.includes('order=junior_id.desc')) {
          return [{ junior_id: store[store.length - 1].junior_id }];
        }
        if (table === 'juniors') return store;
        return [];
      },
      insert: async (table, payload) => {
        assert.equal(table, 'juniors');
        attempt += 1;
        if (attempt === 1) {
          throw new db.Zin26Error('duplicate key', 409, 'DUPLICATE');
        }
        const rows = Array.isArray(payload) ? payload : [payload];
        store.push(...rows);
        return rows;
      },
    });

    const out = await juniors.add(
      [
        { name: 'One', email: 'one@example.com', food_preference: 'VEG' },
        { name: 'Dup', email: 'existing@example.com', food_preference: 'NON_VEG' },
        { name: 'Two', email: 'two@example.com', food_preference: 'NON_VEG' },
      ],
      { username: 'admin' }
    );

    assert.equal(out.success, true);
    assert.equal(out.added.length, 2);
    assert.equal(out.skipped, 1);
    assert.match(out.added[0].junior_id, /^ZIN26-J\d{3}$/);
    assert.match(out.added[1].junior_id, /^ZIN26-J\d{3}$/);
    assert.notEqual(out.added[0].junior_id, out.added[1].junior_id);
    assert.notEqual(out.added[0].junior_id, 'ZIN26-J002');
    assert.notEqual(out.added[1].junior_id, 'ZIN26-J002');
    assert.equal(audits[0].action, 'JUNIORS_ADD');
  });

  it('listing joins lunch collection timestamps and aggregates counts', async () => {
    db.__setDbOverrides({
      select: async (table) => {
        if (table === 'juniors') {
          return [
            { junior_id: 'ZIN26-J001', name: 'A', email: 'a@x.in', food_preference: 'VEG', invite_status: 'SENT' },
            { junior_id: 'ZIN26-J002', name: 'B', email: 'b@x.in', food_preference: 'NON_VEG', invite_status: 'FAILED' },
            { junior_id: 'ZIN26-J003', name: 'C', email: 'c@x.in', food_preference: 'VEG', invite_status: 'PENDING' },
          ];
        }
        return [{ user_id: 'ZIN26-J001', collected_at: '2026-09-25T13:00:00Z' }];
      },
    });

    const res = await juniors.listing();
    assert.equal(res.success, true);
    assert.deepEqual(res.counts, {
      total: 3,
      sent: 1,
      failed: 1,
      pending: 1,
      veg: 2,
      non_veg: 1,
      lunch: 1,
    });
    assert.equal(res.juniors[0].lunch_at, '2026-09-25T13:00:00Z');
    assert.equal(res.juniors[1].lunch_at, null);
  });

  it('send enforces ALREADY_SENT unless resend=true, handles BUSY lock, EMAIL_FAILED, and remove lunch guard', async () => {
    const row = {
      junior_id: 'ZIN26-J001',
      name: 'Kiran',
      email: 'kiran@example.com',
      food_preference: 'VEG',
      invite_status: 'PENDING',
      updated_at: '2026-09-20T00:00:00Z',
    };
    const audits = [];
    audit.__setAuditOverrides({
      logAction: async (action, targetType, targetId, opts) => {
        audits.push({ action, targetType, targetId, opts });
        return true;
      },
    });

    db.__setDbOverrides({
      selectOne: async (table) => {
        if (table === 'juniors') return { ...row };
        if (table === 'food_attendance') return { id: 9 };
        return null;
      },
      update: async (_table, _q, patch) => {
        Object.assign(row, patch);
        return [{ ...row }];
      },
      del: async () => [],
    });
    emailService.__setEmailOverrides({
      sendJuniorInviteEmail: async () => ({ success: true }),
    });

    const first = await juniors.send('ZIN26-J001', { username: 'admin' });
    assert.equal(first.success, true);
    assert.equal(first.invite_status, 'SENT');

    const dup = await juniors.send('ZIN26-J001', { username: 'admin' });
    assert.equal(dup.success, false);
    assert.equal(dup.error_code, 'ALREADY_SENT');

    emailService.__setEmailOverrides({
      sendJuniorInviteEmail: async () => ({ success: false, error: 'SMTP down' }),
    });
    const failResend = await juniors.send('ZIN26-J001', { username: 'admin' }, { resend: true });
    assert.equal(failResend.success, false);
    assert.equal(failResend.error_code, 'EMAIL_FAILED');
    assert.equal(row.invite_status, 'FAILED');

    // Lock contention -> BUSY
    db.__setDbOverrides({
      selectOne: async () => ({ ...row }),
      update: async () => [],
    });
    const busy = await juniors.send('ZIN26-J001', { username: 'admin' }, { resend: true });
    assert.equal(busy.success, false);
    assert.equal(busy.error_code, 'BUSY');

    // Remove refused once lunch collected
    db.__setDbOverrides({
      selectOne: async (table) => (table === 'juniors' ? { ...row } : { id: 1 }),
    });
    const blocked = await juniors.remove('ZIN26-J001', { username: 'admin' });
    assert.equal(blocked.success, false);
    assert.equal(blocked.error_code, 'LUNCH_TAKEN');
  });

  it('HTTP routes require SUPER_ADMIN on junior endpoints', async () => {
    const app = createApp();
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const { port } = server.address();
      const base = `http://127.0.0.1:${port}`;
      const path = '/api/admin/juniors';

      const unauth = await fetch(`${base}${path}`);
      assert.equal(unauth.status, 401);

      const treasToken = generateAdminToken({
        id: 't1',
        username: 'treasurer',
        role: 'TREASURER',
        name: 'Treasurer',
      });
      const forbidden = await fetch(`${base}${path}`, {
        headers: { Authorization: `Bearer ${treasToken}` },
      });
      assert.equal(forbidden.status, 403);

      juniors.__setJuniorOverrides({
        listing: async () => ({ success: true, juniors: [], counts: { total: 0 } }),
      });
      const superToken = generateAdminToken({
        id: 's1',
        username: 'admin',
        role: 'SUPER_ADMIN',
        name: 'Super Admin',
      });
      const ok = await fetch(`${base}${path}`, {
        headers: { Authorization: `Bearer ${superToken}` },
      });
      assert.equal(ok.status, 200);
      const data = await ok.json();
      assert.equal(data.success, true);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('junior invite email HTML escapes names and blocks multi-address recipients', async () => {
    const html = emailService.generateJuniorInviteEmailHtml('A&B <Ravi>', 'Veg', 'ZIN26-J417');
    assert.ok(html.includes('A&amp;B &lt;Ravi&gt;'));
    assert.equal(html.includes('<Ravi>'), false);

    for (const bad of [
      'ravi,kumar@gmail.com',
      'ravi@x.in, other@y.in',
      'Ravi <ravi@x.in>',
      '(ravi)kumar@gmail.com',
    ]) {
      const res = await emailService.sendJuniorInviteEmail({
        name: 'R',
        email: bad,
        pass_code: 'ZIN26-J417',
      });
      assert.equal(res.success, false);
      assert.match(res.error, /single email address/i);
    }

    assert.deepEqual(exportSvc.ALL_SHEETS, [
      'participants',
      'spot',
      'teams',
      'events',
      'food',
      'payments',
    ]);
  });
});
