import assert from 'node:assert/strict';
import { describe, it, beforeEach, afterEach } from 'node:test';

process.env.AUTH_SECRET_KEY ||= 'test-secret-for-zinnia-2026-suite';
process.env.QR_SIGNING_SECRET ||= 'test-qr-secret-for-zinnia-2026';
process.env.SUPABASE_URL ||= 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-service-role-key';
process.env.SUPABASE_KEY ||= 'test-anon-key';

const { createApp } = await import('./app.js');
const { generateAdminToken } = await import('./middleware/authMiddleware.js');
const { generateParticipantToken } = await import('./services/participantAuthService.js');
const qrSigning = await import('./utils/qrSigning.js');
const passport = await import('./services/passportService.js');
const authService = await import('./services/authService.js');
const db = await import('./services/zin26Db.js');
const rateLimiter = await import('./middleware/rateLimiter.js');

describe('Express acceptance suite (routes, auth, tokens, rate limit, QR)', () => {
  let server;
  let baseUrl;

  beforeEach(async () => {
    rateLimiter.requestHistory.clear();
    rateLimiter.ipRequestHistory.clear();
    db.setFetchImpl(() => {
      throw new Error('network blocked in acceptance suite');
    });
    const app = createApp();
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterEach(async () => {
    db.__resetDbOverrides();
    db.setFetchImpl(null);
    await new Promise((resolve) => server.close(resolve));
  });

  it('participant health check responds 200 and retired /api/register responds 410 Gone', async () => {
    db.__setDbOverrides({ zin26Available: async () => [true, 'ok'] });
    const health = await fetch(`${baseUrl}/api/participant/health`);
    assert.equal(health.status, 200);
    const hBody = await health.json();
    assert.equal(hBody.success, true);

    const reg = await fetch(`${baseUrl}/api/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_code: 'DEBUGGING' }),
    });
    assert.equal(reg.status, 410);
    const rBody = await reg.json();
    assert.equal(rBody.error_code, 'ENDPOINT_RETIRED');
  });

  it('admin login rejects invalid password with 401 and authenticates seed SUPER_ADMIN', async () => {
    const badLogin = await fetch(`${baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'wrong-password' }),
    });
    assert.equal(badLogin.status, 401);

    const goodSeed = await authService.authenticateAdmin('admin', 'Admin@Zinnia2026');
    assert.equal(goodSeed.success, true);
    assert.equal(goodSeed.user.role, 'SUPER_ADMIN');
  });

  it('enforces audience separation between participant and admin JWTs and role matrix on protected endpoints', async () => {
    const [participantToken] = generateParticipantToken('ZIN26-0019');
    const adminToken = generateAdminToken({
      id: '11111111-1111-1111-1111-111111111111',
      username: 'gate_admin',
      role: 'GATE_ADMIN',
      name: 'Gate Admin',
    });

    // Participant token must NOT unlock admin endpoint
    const pOnAdmin = await fetch(`${baseUrl}/api/admin/events`, {
      headers: { Authorization: `Bearer ${participantToken}` },
    });
    assert.equal(pOnAdmin.status, 401);

    // Admin token must NOT unlock participant dashboard endpoint
    const aOnPart = await fetch(`${baseUrl}/api/participant/dashboard`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(aOnPart.status, 401);

    // Gate admin cannot hit treasurer-only payments endpoint
    const gatePayments = await fetch(`${baseUrl}/api/admin/payments`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(gatePayments.status, 403);
  });

  it('QR signing detects tampering and validates legitimate passport tokens', () => {
    const token = qrSigning.generateSignedQrPayloadForMember(
      { id: 'ZIN26-0019', passport_token: 'tok-0019', food_preference: 'VEG' },
      [{ event_id: 'debugging' }]
    );
    const parsed = passport.parseAndValidateScanPayload(token);
    assert.equal(parsed[2], true);
    const decoded = parsed[1];
    assert.equal(decoded.m, 'ZIN26-0019');

    // Tamper signature field `s` inside JSON payload
    decoded.s = `${String(decoded.s).slice(0, -1)}${String(decoded.s).endsWith('0') ? '1' : '0'}`;
    const tampered = passport.parseAndValidateScanPayload(JSON.stringify(decoded));
    assert.equal(tampered[2], false);
  });

  it('rate limiter blocks excess traffic with 429 on OTP request route', async () => {
    let hit429 = false;
    for (let i = 0; i < 10; i += 1) {
      const r = await fetch(`${baseUrl}/api/participant/auth/request-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: 'NOT-VALID' }),
      });
      if (r.status === 429) {
        hit429 = true;
        break;
      }
    }
    assert.equal(hit429, true);
  });
});
