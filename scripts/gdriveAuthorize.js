/**
 * One-time Google Drive authorisation. Run once, never again.
 *
 *   node scripts/gdriveAuthorize.js
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const ENV_PATH = path.join(ROOT, '.env');

dotenv.config({ path: ENV_PATH, override: true });

const CLIENT_ID = (process.env.GOOGLE_OAUTH_CLIENT_ID || '').trim();
const CLIENT_SECRET = (process.env.GOOGLE_OAUTH_CLIENT_SECRET || '').trim();
const SCOPE = 'https://www.googleapis.com/auth/drive';

function writeRefreshToken(token) {
  let text = fs.readFileSync(ENV_PATH, 'utf8');
  const line = `GOOGLE_OAUTH_REFRESH_TOKEN=${token}`;
  if (/^GOOGLE_OAUTH_REFRESH_TOKEN=.*$/m.test(text)) {
    text = text.replace(/^GOOGLE_OAUTH_REFRESH_TOKEN=.*$/m, line);
  } else {
    text = `${text.replace(/\n+$/, '')}\n${line}\n`;
  }
  fs.writeFileSync(ENV_PATH, text, 'utf8');
}

function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {
    // Headless is fine
  }
}

async function main() {
  if (!CLIENT_ID || !CLIENT_SECRET) {
    console.log('[!] GOOGLE_OAUTH_CLIENT_ID / _SECRET missing from .env');
    process.exit(1);
  }

  let resolveCallback;
  const callbackPromise = new Promise((resolve) => {
    resolveCallback = resolve;
  });

  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url || '/', 'http://127.0.0.1');
    const code = parsed.searchParams.get('code') || '';
    const error = parsed.searchParams.get('error') || '';
    const body = code
      ? '<h2>Zinnia 2026 - Drive connected.</h2><p>You can close this tab.</p>'
      : '<h2>Authorisation failed.</h2><p>Check the terminal.</p>';
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
    });
    res.end(body);
    resolveCallback({ code, error });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const redirectUri = `http://localhost:${port}`;

  const authParams = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPE,
    access_type: 'offline',
    prompt: 'consent',
  });
  const authUrl = `https://accounts.google.com/o/oauth2/auth?${authParams.toString()}`;

  console.log(`\n${'='.repeat(78)}`);
  console.log('Open this URL, signed in as the Drive folder\'s owner:\n');
  console.log(authUrl);
  console.log('\nWaiting for the redirect (Ctrl+C to give up)...');
  console.log(`${'='.repeat(78)}\n`);

  openBrowser(authUrl);

  const { code, error } = await callbackPromise;
  server.close();

  if (error || !code) {
    console.log(`[!] Authorisation refused: ${error || 'no code returned'}`);
    process.exit(1);
  }

  const resp = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }).toString(),
    signal: AbortSignal.timeout(30000),
  });

  const text = await resp.text();
  if (resp.status !== 200) {
    console.log(`[!] Token exchange failed: HTTP ${resp.status} ${text.slice(0, 400)}`);
    process.exit(1);
  }

  const refresh = JSON.parse(text).refresh_token || '';
  if (!refresh) {
    console.log(
      '[!] No refresh_token in the response. Revoke the app at ' +
        'https://myaccount.google.com/permissions and run this again.'
    );
    process.exit(1);
  }

  writeRefreshToken(refresh);
  console.log(`[ok] Refresh token stored in .env (length ${refresh.length}).`);
  console.log('[ok] Restart the backend to pick it up.');
}

main();
