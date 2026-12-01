import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, beforeEach, afterEach } from 'node:test';

process.env.AUTH_SECRET_KEY ||= 'test-secret-for-zinnia-2026-suite';
process.env.QR_SIGNING_SECRET ||= 'test-qr-secret-for-zinnia-2026';
process.env.SUPABASE_URL ||= 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-service-role-key';
process.env.SUPABASE_KEY ||= 'test-anon-key';

const pending = await import('../services/pendingRegistration.js');
const participants = await import('../services/participantService.js');
const participantAuth = await import('../services/participantAuthService.js');
const db = await import('../services/zin26Db.js');
const adminPanel = await import('../services/adminPanelService.js');
const emailService = await import('../services/emailService.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PARTICIPANT_SVC_PATH = path.resolve(__dirname, '../services/participantService.js');

const DETAILS = {
  name: 'Riya Verma',
  email: 'riya@example.com',
  phone: '9876543210',
  college: 'RVCE',
  department: 'ECE',
  year: '2nd',
  food_preference: 'VEG',
};

const ENV_KEYS = [
  'TREASURER_UPI_ID',
  'TREASURER_PAYEE_NAME',
  'TREASURER_PAYEE_PHONE',
  'TREASURER_BANK_LABEL',
  'TREASURER_UPI_ID_2',
  'TREASURER_PAYEE_NAME_2',
  'TREASURER_PAYEE_PHONE_2',
  'TREASURER_BANK_LABEL_2',
  'TREASURER_UPI_ID_3',
  'TREASURER_PAYEE_NAME_3',
  'TREASURER_PAYEE_PHONE_3',
  'TREASURER_BANK_LABEL_3',
  'TREASURER_UPI_3_ENABLED',
];

describe('payee split + carried payee + tickets + treasurer bank column', () => {
  let savedEnv = {};

  beforeEach(() => {
    savedEnv = {};
    for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
    for (const k of ENV_KEYS) delete process.env[k];

    process.env.TREASURER_UPI_ID = 'zinnia-a@okaxis';
    process.env.TREASURER_PAYEE_NAME = 'Treasurer A';
    process.env.TREASURER_PAYEE_PHONE = '9000000001';
    process.env.TREASURER_BANK_LABEL = 'Axis';

    process.env.TREASURER_UPI_ID_2 = 'zinnia-b@okicici';
    process.env.TREASURER_PAYEE_NAME_2 = 'Treasurer B';
    process.env.TREASURER_PAYEE_PHONE_2 = '9000000002';
    process.env.TREASURER_BANK_LABEL_2 = 'ICICI';

    process.env.TREASURER_UPI_ID_3 = 'zinnia-c@oksbi';
    process.env.TREASURER_PAYEE_NAME_3 = 'Treasurer C';
    process.env.TREASURER_PAYEE_PHONE_3 = '9000000003';
    process.env.TREASURER_BANK_LABEL_3 = 'SBI';

    db.setFetchImpl(() => {
      throw new Error('network blocked in test_payee_split');
    });
  });

  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    db.__resetDbOverrides();
    db.setFetchImpl(null);
    participants.__resetParticipantOverrides();
    participantAuth.__resetAuthOverrides();
    emailService.__resetEmailOverrides();
  });

  it('payee accounts require explicit switch for 3rd account and fall back when unset', () => {
    assert.deepEqual(
      pending.payeeAccounts().map((a) => a.key),
      ['A', 'B']
    );
    assert.deepEqual(
      pending.knownAccounts().map((a) => a.key),
      ['A', 'B', 'C']
    );

    process.env.TREASURER_UPI_3_ENABLED = 'true';
    assert.deepEqual(
      pending.payeeAccounts().map((a) => a.key),
      ['A', 'B', 'C']
    );

    delete process.env.TREASURER_UPI_ID_2;
    delete process.env.TREASURER_UPI_ID_3;
    assert.deepEqual(
      pending.payeeAccounts().map((a) => a.key),
      ['A']
    );
    assert.equal(pending.choosePayee('anyone@example.com'), 'A');
  });

  it('choosePayee deterministically spreads across enabled accounts (~50/50 or 33/33/33)', () => {
    const counts2 = { A: 0, B: 0 };
    for (let i = 0; i < 400; i += 1) {
      const k = pending.choosePayee(`student${i}@college.edu`);
      counts2[k] += 1;
    }
    assert.ok(counts2.A > 140 && counts2.B > 140, `unexpected 2-way split: ${JSON.stringify(counts2)}`);

    process.env.TREASURER_UPI_3_ENABLED = '1';
    const counts3 = { A: 0, B: 0, C: 0 };
    for (let i = 0; i < 600; i += 1) {
      const k = pending.choosePayee(`student${i}@college.edu`);
      counts3[k] += 1;
    }
    assert.ok(
      counts3.A > 130 && counts3.B > 130 && counts3.C > 130,
      `unexpected 3-way split: ${JSON.stringify(counts3)}`
    );
  });

  it('resubmitting pending token or verifying carries original payee even across flag flip', async () => {
    const tok = pending.mint(DETAILS, '123456', { payee: 'B' });
    const [payload] = pending.openToken(tok);
    assert.equal(pending.payeeOf(payload), 'B');

    // Flip 3rd account on and remove A from active split -> token still keeps B!
    process.env.TREASURER_UPI_3_ENABLED = 'true';
    const verifiedTok = pending.mintVerified(DETAILS, {
      payee: pending.resolvePayee(DETAILS.email, payload),
    });
    const [vPayload] = pending.openToken(verifiedTok);
    assert.equal(pending.payeeFor(vPayload).upi_id, 'zinnia-b@okicici');
    assert.equal(pending.payeeFor(vPayload).bank, 'ICICI');
  });

  it('payeeTicket binds account to normalized email, rejects tampered/wrong-email/expired tickets', () => {
    const ticket = pending.payeeTicket('  Riya@Example.com ', 'B');
    assert.equal(pending.payeeFromTickets([ticket], 'riya@example.com'), 'B');
    assert.equal(pending.payeeFromTickets([ticket], 'other@example.com'), '');

    // Tampered payload
    const [prefix, body, sig] = ticket.split('.');
    const decoded = JSON.parse(pending._b64d(body).toString('utf8'));
    decoded.p = 'A';
    const badBody = pending._b64e(Buffer.from(JSON.stringify(decoded), 'utf8'));
    assert.equal(pending.payeeFromTickets([`${prefix}.${badBody}.${sig}`], 'riya@example.com'), '');

    // Expired ticket
    const expiredBody = pending._b64e(
      Buffer.from(
        JSON.stringify({
          e: pending._emailTag('riya@example.com'),
          p: 'B',
          x: Math.floor(Date.now() / 1000) - 10,
        }),
        'utf8'
      )
    );
    const expired = `pay1.${expiredBody}.${pending._ticketSig(expiredBody)}`;
    assert.equal(pending.payeeFromTickets([expired], 'riya@example.com'), '');

    // Duplicate/invalid garbage entries before valid ticket still work within MAX_TICKETS_READ
    assert.equal(pending.payeeFromTickets(['garbage', null, 123, ticket], 'riya@example.com'), 'B');
  });

  it('payment proof upload path updates payment without overwriting stored payee_upi', async () => {
    const source = fs.readFileSync(PARTICIPANT_SVC_PATH, 'utf8');
    // Assert account is read from verified token, not request body, and resubmission never mutates payee_upi
    assert.ok(source.includes('pendingPayeeUpi = pending.payeeFor(payload).upi_id'));
    assert.ok(source.includes('pending.resolvePayee(email, null, data.payee_tickets)'));

    const uid = participants.buildUserId(19);
    const updateCalls = [];
    db.__setDbOverrides({
      selectOne: async (table, query) => {
        if (table === 'participants') {
          return {
            user_id: uid,
            name: DETAILS.name,
            email: DETAILS.email,
            phone: DETAILS.phone,
            college: DETAILS.college,
            department: DETAILS.department,
            year: DETAILS.year,
            food_preference: 'VEG',
            payment_status: 'PENDING',
          };
        }
        if (table === 'login_otps') return { id: 1 };
        if (table === 'payments' && query.includes('txn_ref=eq.')) {
          return null;
        }
        if (table === 'payments') {
          return {
            id: 44,
            user_id: uid,
            txn_ref: null,
            status: 'PENDING',
            payee_upi: 'zinnia-b@okicici',
          };
        }
        return null;
      },
      update: async (table, query, payload) => {
        updateCalls.push({ table, query, payload });
        return [{ id: 44, ...payload }];
      },
      uploadFile: async () => `proofs/${uid}/proof.png`,
    });
    emailService.__setEmailOverrides({
      sendSimpleEmail: async () => true,
      sendRegistrationCompleteEmail: async () => true,
    });

    const out = await participants.submitPayment(
      { user_id: uid, utr_number: '123456789012' },
      { originalname: 'proof.png', mimetype: 'image/png', buffer: Buffer.from('fakepng') }
    );
    assert.equal(out.success, true, JSON.stringify(out));
    const paymentUpdates = updateCalls.filter((c) => c.table === 'payments');
    assert.ok(paymentUpdates.length >= 1);
    for (const call of paymentUpdates) {
      assert.equal('payee_upi' in call.payload, false);
    }
  });

  it('payee_bank label maps known UPI IDs and spot desk accounts correctly', () => {
    assert.equal(adminPanel._payee_bank('zinnia-a@okaxis'), 'Axis');
    assert.equal(adminPanel._payee_bank('zinnia-b@okicici'), 'ICICI');
    assert.equal(adminPanel._payee_bank('zinnia-c@oksbi'), 'SBI');
    assert.equal(adminPanel._payee_bank('unknown@upi'), '');
    assert.equal(adminPanel._payee_bank(''), '');
  });

  it('registration -> OTP verify -> payment submission preserves carried payee end-to-end', async () => {
    participants.__setParticipantOverrides({
      nowFn: () => new Date('2026-09-20T04:00:00Z'),
      _nextUserId: async () => 'ZIN26-0019',
    });
    participantAuth.__setAuthOverrides({ sendPendingOtpEmail: async () => true });
    emailService.__setEmailOverrides({
      sendSimpleEmail: async () => true,
      sendRegistrationCompleteEmail: async () => true,
    });

    const inserted = { participants: [], payments: [] };
    db.__setDbOverrides({
      selectOne: async (table) => {
        if (table === 'participants') {
          return inserted.participants[0] || null;
        }
        if (table === 'payments') {
          return inserted.payments[0] || null;
        }
        if (table === 'login_otps') {
          return { id: 1 };
        }
        return null;
      },
      insert: async (table, row) => {
        if (table === 'participants') inserted.participants.push(row);
        if (table === 'payments') inserted.payments.push(row);
        return [row];
      },
      update: async (table, _q, patch) => {
        if (table === 'payments' && inserted.payments[0]) {
          Object.assign(inserted.payments[0], patch);
        }
        return inserted[table] || [];
      },
    });

    // Pin initial payee to B by monkey-checking openToken on minted registration token
    const reg = await participants.registerParticipant(DETAILS);
    assert.equal(reg.success, true);
    const [rawPayload] = pending.openToken(reg.registration_id);
    const initialKey = pending.payeeOf(rawPayload);
    const expectedUpi = pending.payeeFor(rawPayload).upi_id;

    // Extract OTP via verify using a deterministic minted pending token carrying initialKey
    const deterministicTok = pending.mint(DETAILS, '654321', { payee: initialKey });
    const verified = await participantAuth.verifyRegistrationEmail('', '654321', {
      registration_id: deterministicTok,
    });
    assert.equal(verified.success, true);
    assert.equal(verified.payee_upi_id, expectedUpi);

    const paid = await participants.submitPayment(
      { registration_id: verified.registration_id, utr_number: '998877665544' },
      { originalname: 'receipt.png', mimetype: 'image/png', buffer: Buffer.from('pngbytes') }
    );
    assert.equal(paid.success, true);
    assert.equal(inserted.payments[0].payee_upi, expectedUpi);
  });
});
