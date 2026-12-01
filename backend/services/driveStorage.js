/**
 * Payment screenshots in Google Drive instead of Supabase Storage.
 */

import '../config/env.js';
import crypto from 'node:crypto';

export const PREFIX = 'gdrive:';
export const TIMEOUT_MS = 30000;
export const TOKEN_WINDOW = 60;

const _BYTE_CACHE_MAX_ENTRIES = 24;
const _BYTE_CACHE_MAX_BYTES = 24 * 1024 * 1024;
const _BYTE_CACHE_TTL_MS = 900 * 1000;

const _tokenCache = { value: '', expiresAt: 0 };
const _byteCache = new Map(); // fileId -> { storedAt, data: Buffer, mime }

function getEnv() {
  return {
    folderId: (process.env.GOOGLE_DRIVE_FOLDER_ID || '').trim(),
    clientId: (process.env.GOOGLE_OAUTH_CLIENT_ID || '').trim(),
    clientSecret: (process.env.GOOGLE_OAUTH_CLIENT_SECRET || '').trim(),
    refreshToken: (process.env.GOOGLE_OAUTH_REFRESH_TOKEN || '').trim(),
    authSecretKey: process.env.AUTH_SECRET_KEY || '',
    fetchTimeoutMs: Number.parseInt(process.env.DRIVE_FETCH_TIMEOUT || '20', 10) * 1000,
    authTimeoutMs: 8000,
  };
}

function cacheGet(fileId) {
  const hit = _byteCache.get(fileId);
  if (!hit) return null;
  if (Date.now() - hit.storedAt > _BYTE_CACHE_TTL_MS) {
    _byteCache.delete(fileId);
    return null;
  }
  // LRU refresh
  _byteCache.delete(fileId);
  _byteCache.set(fileId, hit);
  return [hit.data, hit.mime];
}

function cachePut(fileId, data, mime) {
  if (data.length > Math.floor(_BYTE_CACHE_MAX_BYTES / 2)) return;
  _byteCache.delete(fileId);
  _byteCache.set(fileId, { storedAt: Date.now(), data, mime });

  const totalBytes = () => {
    let sum = 0;
    for (const v of _byteCache.values()) sum += v.data.length;
    return sum;
  };
  while (_byteCache.size > _BYTE_CACHE_MAX_ENTRIES || totalBytes() > _BYTE_CACHE_MAX_BYTES) {
    const oldestKey = _byteCache.keys().next().value;
    if (oldestKey === undefined) break;
    _byteCache.delete(oldestKey);
  }
}

let _isConfiguredOverride = null;

export function __setDriveOverrides({ isConfigured } = {}) {
  _isConfiguredOverride = isConfigured ?? null;
}

export function __resetDriveOverrides() {
  _isConfiguredOverride = null;
}

export function isConfigured() {
  if (_isConfiguredOverride) return _isConfiguredOverride();
  const { folderId, clientId, clientSecret, refreshToken } = getEnv();
  return Boolean(folderId && clientId && clientSecret && refreshToken);
}

export function isDriveRef(stored) {
  return (stored || '').startsWith(PREFIX);
}

export function fileIdOf(stored) {
  return isDriveRef(stored) ? (stored || '').slice(PREFIX.length) : '';
}

const _DRIVE_URL_ID = /(?:drive|docs)\.google\.com\/(?:.*?\/d\/|.*?[?&]id=)([A-Za-z0-9_-]{10,})/;

export function fileIdFromUrl(value) {
  const m = _DRIVE_URL_ID.exec(value || '');
  return m ? m[1] : '';
}

async function accessToken() {
  const nowSec = Date.now() / 1000;
  if (_tokenCache.value && _tokenCache.expiresAt - 60 > nowSec) {
    return _tokenCache.value;
  }
  const { clientId, clientSecret, refreshToken, authTimeoutMs } = getEnv();
  const bodyParams = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: bodyParams.toString(),
    signal: AbortSignal.timeout(authTimeoutMs),
  });
  const text = await res.text();
  if (res.status !== 200) {
    throw new Error(`Drive auth failed: HTTP ${res.status} ${text.slice(0, 200)}`);
  }
  const body = JSON.parse(text);
  _tokenCache.value = body.access_token || '';
  _tokenCache.expiresAt = nowSec + Number(body.expires_in || 3600);
  if (!_tokenCache.value) {
    throw new Error('Drive auth returned no access_token');
  }
  return _tokenCache.value;
}

export async function uploadBytes(data, mime, filename) {
  const { folderId, fetchTimeoutMs } = getEnv();
  const metadata = { name: filename, parents: [folderId] };
  const boundary = `zin26${crypto.createHash('sha1').update(filename).digest('hex').slice(0, 16)}`;

  const part1 = Buffer.from(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`,
    'utf8'
  );
  const part2 = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const part3 = Buffer.from(`\r\n--${boundary}--`, 'utf8');
  const body = Buffer.concat([part1, part2, part3]);

  const token = await accessToken();
  const url =
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id&supportsAllDrives=true';
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body,
    signal: AbortSignal.timeout(fetchTimeoutMs),
  });
  const text = await res.text();
  if (res.status !== 200 && res.status !== 201) {
    throw new Error(`Drive upload failed: HTTP ${res.status} ${text.slice(0, 200)}`);
  }
  const fileId = JSON.parse(text).id || '';
  if (!fileId) {
    throw new Error('Drive upload returned no file id');
  }
  return `${PREFIX}${fileId}`;
}

export async function fetchFile(fileId) {
  const cached = cacheGet(fileId);
  if (cached) return cached;

  const { fetchTimeoutMs } = getEnv();
  const token = await accessToken();
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
    {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(fetchTimeoutMs),
    }
  );
  if (res.status !== 200) {
    const text = await res.text();
    throw new Error(`Drive fetch failed: HTTP ${res.status} ${text.slice(0, 200)}`);
  }
  const arrBuf = await res.arrayBuffer();
  const buf = Buffer.from(arrBuf);
  const mime = res.headers.get('content-type') || 'image/jpeg';
  cachePut(fileId, buf, mime);
  return [buf, mime];
}

export async function deleteFile(fileId) {
  const token = await accessToken();
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }
  );
  return res.status === 200 || res.status === 204;
}

function sign(body) {
  const { authSecretKey } = getEnv();
  if (!authSecretKey) {
    throw new Error('AUTH_SECRET_KEY is not set - refusing to sign a proof token');
  }
  return crypto.createHmac('sha256', authSecretKey).update(body).digest('hex').slice(0, 32);
}

export function proxyToken(fileId, ttl = 300) {
  const nowSec = Date.now() / 1000;
  const expiresAt = (Math.floor((nowSec + ttl) / TOKEN_WINDOW) + 1) * TOKEN_WINDOW;
  const payload = { f: fileId, x: expiresAt };
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${body}.${sign(body)}`;
}

export function openProxyToken(token) {
  const raw = token || '';
  const dotIdx = raw.indexOf('.');
  if (dotIdx === -1) return null;
  const body = raw.slice(0, dotIdx);
  const sig = raw.slice(dotIdx + 1);
  try {
    const expected = sign(body);
    const sigBuf = Buffer.from(sig, 'utf8');
    const expBuf = Buffer.from(expected, 'utf8');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (Number.parseInt(payload.x || 0, 10) < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return String(payload.f || '') || null;
  } catch {
    return null;
  }
}
