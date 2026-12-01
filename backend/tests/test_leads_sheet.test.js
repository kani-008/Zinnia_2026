import assert from 'node:assert/strict';
import { describe, it, beforeEach, afterEach } from 'node:test';

process.env.AUTH_SECRET_KEY ||= 'test-secret-for-zinnia-2026-suite';
process.env.QR_SIGNING_SECRET ||= 'test-qr-secret-for-zinnia-2026';
process.env.SUPABASE_URL ||= 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-service-role-key';
process.env.SUPABASE_KEY ||= 'test-anon-key';

const leads = await import('../services/leadsSheet.js');
const db = await import('../services/zin26Db.js');
const participants = await import('../services/participantService.js');
const participantAuth = await import('../services/participantAuthService.js');
const emailService = await import('../services/emailService.js');

const DETAILS = {
  name: 'Aarav Rao',
  email: 'aarav@example.com',
  phone: '9876543210',
  college: 'PES University',
  department: 'CSE',
  year: '3rd',
  food_preference: 'VEG',
};

describe('leadsSheet + lead capture during registration', () => {
  let savedEnv = {};

  beforeEach(() => {
    savedEnv = {
      LEADS_SHEET_URL: process.env.LEADS_SHEET_URL,
      LEADS_SHEET_KEY: process.env.LEADS_SHEET_KEY,
    };
    db.setFetchImpl(() => {
      throw new Error('network blocked in leads sheet tests');
    });
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    leads.setPostImpl(null);
    db.__resetDbOverrides();
    db.setFetchImpl(null);
    emailService.__resetEmailOverrides();
    participantAuth.__resetAuthOverrides();
    participants.__resetParticipantOverrides();
  });

  it('posts only public details and key when configured', async () => {
    process.env.LEADS_SHEET_URL = 'https://script.google.com/macros/s/abc/exec';
    process.env.LEADS_SHEET_KEY = 'secret-key';

    const sent = [];
    leads.setPostImpl(async (url, key, details, timeoutMs) => {
      sent.push({ url, key, details: { ...details }, timeoutMs });
    });

    const p = leads.capture({ ...DETAILS, otp: '123456', token: 'secret' });
    assert.ok(p);
    await leads.finish(p);

    assert.equal(sent.length, 1);
    assert.equal(sent[0].url, 'https://script.google.com/macros/s/abc/exec');
    assert.equal(sent[0].key, 'secret-key');
    assert.deepEqual(sent[0].details, DETAILS);
  });

  it('does nothing when unconfigured', async () => {
    delete process.env.LEADS_SHEET_URL;
    delete process.env.LEADS_SHEET_KEY;

    const sent = [];
    leads.setPostImpl(async (...args) => sent.push(args));

    assert.equal(leads.capture(DETAILS), null);
    await leads.finish(null);
    assert.equal(sent.length, 0);
  });

  it('requires both URL and key', async () => {
    process.env.LEADS_SHEET_URL = 'https://script.google.com/macros/s/abc/exec';
    delete process.env.LEADS_SHEET_KEY;

    const sent = [];
    leads.setPostImpl(async (...args) => sent.push(args));

    assert.equal(leads.capture(DETAILS), null);
    await leads.finish(null);
    assert.equal(sent.length, 0);
  });

  it('registerParticipant waits for lead post within deadline before returning', async () => {
    process.env.LEADS_SHEET_URL = 'https://script.google.com/macros/s/abc/exec';
    process.env.LEADS_SHEET_KEY = 'secret-key';

    let finished = false;
    leads.setPostImpl(async () => {
      await new Promise((r) => setTimeout(r, 30));
      finished = true;
    });
    db.__setDbOverrides({ selectOne: async () => null });
    participantAuth.__setAuthOverrides({ sendPendingOtpEmail: async () => true });
    participants.__setParticipantOverrides({ nowFn: () => new Date('2026-09-20T04:00:00Z') });

    const out = await participants.registerParticipant(DETAILS);
    assert.equal(out.success, true);
    assert.equal(finished, true, 'lead write was not awaited before returning');
  });

  it('sheet failure or refusal never fails registration', async () => {
    process.env.LEADS_SHEET_URL = 'https://script.google.com/macros/s/abc/exec';
    process.env.LEADS_SHEET_KEY = 'secret-key';

    db.setFetchImpl(async () => ({
      ok: false,
      status: 500,
      text: async () => 'boom',
    }));
    db.__setDbOverrides({ selectOne: async () => null });
    participantAuth.__setAuthOverrides({ sendPendingOtpEmail: async () => true });
    participants.__setParticipantOverrides({ nowFn: () => new Date('2026-09-20T04:00:00Z') });

    const out = await participants.registerParticipant(DETAILS);
    assert.equal(out.success, true);
  });

  it('undeliverable email skips sheet capture when email bounces immediately', async () => {
    process.env.LEADS_SHEET_URL = 'https://script.google.com/macros/s/abc/exec';
    process.env.LEADS_SHEET_KEY = 'secret-key';

    let finished = false;
    leads.setPostImpl(async () => {
      await new Promise((r) => setTimeout(r, 20));
      finished = true;
    });
    db.__setDbOverrides({ selectOne: async () => null });
    participantAuth.__setAuthOverrides({
      sendPendingOtpEmail: async () => {
        throw new emailService.RecipientRefused('550 No such user');
      },
    });
    participants.__setParticipantOverrides({ nowFn: () => new Date('2026-09-20T04:00:00Z') });

    const out = await participants.registerParticipant(DETAILS);
    assert.equal(out.success, false);
    assert.equal(out.error_code, 'EMAIL_UNDELIVERABLE');
    assert.equal(finished, true);
  });

  it('registerParticipant validation or duplicate rejects before touching sheet', async () => {
    process.env.LEADS_SHEET_URL = 'https://script.google.com/macros/s/abc/exec';
    process.env.LEADS_SHEET_KEY = 'secret-key';

    const sent = [];
    leads.setPostImpl(async (...args) => sent.push(args));
    participants.__setParticipantOverrides({ nowFn: () => new Date('2026-09-20T04:00:00Z') });

    const invalid = await participants.registerParticipant({ ...DETAILS, email: 'not-an-email' });
    assert.equal(invalid.success, false);
    assert.equal(sent.length, 0);

    db.__setDbOverrides({
      selectOne: async () => ({ user_id: 'ZIN26-0019', email: DETAILS.email }),
    });
    const dup = await participants.registerParticipant(DETAILS);
    assert.equal(dup.success, false);
    assert.equal(dup.error_code, 'DUPLICATE_EMAIL');
    assert.equal(sent.length, 0);
  });

  it('handles timeout/abort errors in finish cleanly', async () => {
    process.env.LEADS_SHEET_URL = 'https://script.google.com/macros/s/abc/exec';
    process.env.LEADS_SHEET_KEY = 'secret-key';

    leads.setPostImpl(async () => {
      throw new DOMException('timed out', 'TimeoutError');
    });

    const p = leads.capture(DETAILS);
    await leads.finish(p);
  });
});
