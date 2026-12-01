/**
 * Zinnia 2026 — zin26 schema data-access helpers (PostgREST + Supabase Storage).
 */

import '../config/env.js';
import { SUPABASE_URL, SUPABASE_KEY } from '../config/supabase.js';

export const SCHEMA = 'zin26';
export const TIMEOUT_MS = 8000;

export class Zin26Error extends Error {
  constructor(message, status = 500, code = 'DB_ERROR') {
    super(message);
    this.name = 'Zin26Error';
    this.message = message;
    this.status = status;
    this.code = code;
  }
}

/**
 * Percent-encode a value going into a PostgREST filter (matches Python urllib.parse.quote(val, safe="")).
 */
export function enc(value) {
  return encodeURIComponent(String(value)).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function baseHeaders() {
  return {
    apikey: SUPABASE_KEY,
    Authorization: `Bearer ${SUPABASE_KEY}`,
    'Content-Type': 'application/json',
  };
}

export function readHeaders() {
  return {
    ...baseHeaders(),
    'Accept-Profile': SCHEMA,
  };
}

export function writeHeaders(prefer = 'return=representation') {
  return {
    ...baseHeaders(),
    'Content-Profile': SCHEMA,
    Prefer: prefer,
  };
}

function buildUrl(table, query = '') {
  return `${SUPABASE_URL}/rest/v1/${table}${query ? `?${query}` : ''}`;
}

/**
 * Pooled fetch wrapper with timeout and 1x retry for idempotent GET/HEAD on transient network/read errors.
 * Allows overriding in tests via setFetchImpl.
 */
let _fetchImpl = (...args) => globalThis.fetch(...args);

export function setFetchImpl(fn) {
  _fetchImpl = fn;
}

export function getFetchImpl() {
  return _fetchImpl;
}

export async function httpRequest(url, options = {}, timeoutMs = TIMEOUT_MS) {
  const method = (options.method || 'GET').toUpperCase();
  const canRetry = method === 'GET' || method === 'HEAD';
  const maxAttempts = canRetry ? 2 : 1;

  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await _fetchImpl(url, {
        ...options,
        signal: options.signal || AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text();
      return {
        status: res.status,
        headers: res.headers,
        text,
        json() {
          if (!text) return null;
          return JSON.parse(text);
        },
      };
    } catch (err) {
      lastErr = err;
      if (attempt >= maxAttempts) break;
    }
  }
  throw lastErr;
}

async function _zin26Available() {
  try {
    const r = await httpRequest(
      buildUrl('events', 'select=code&limit=1'),
      { method: 'GET', headers: readHeaders() },
      TIMEOUT_MS
    );
    if (r.status === 200) return [true, 'ok'];
    if (r.text.includes('PGRST106')) {
      return [
        false,
        "schema 'zin26' is not exposed - add it under Supabase Dashboard -> Settings -> API -> Exposed schemas",
      ];
    }
    return [false, `HTTP ${r.status}: ${r.text.slice(0, 200)}`];
  } catch (e) {
    return [false, `unreachable: ${e?.name || 'Error'}: ${e?.message || e}`];
  }
}

const _impl = {
  select: _select,
  selectOne: _selectOne,
  insert: _insert,
  update: _update,
  del: _del,
  count: _count,
  uploadFile: _uploadFile,
  zin26Available: _zin26Available,
};

export function __setDbOverrides(patch) {
  Object.assign(_impl, patch);
}

export function __resetDbOverrides() {
  _impl.select = _select;
  _impl.selectOne = _selectOne;
  _impl.insert = _insert;
  _impl.update = _update;
  _impl.del = _del;
  _impl.count = _count;
  _impl.uploadFile = _uploadFile;
  _impl.zin26Available = _zin26Available;
}

export function zin26Available() {
  return _impl.zin26Available();
}

export function select(table, query = 'select=*') {
  return _impl.select(table, query);
}

export function selectOne(table, query) {
  return _impl.selectOne(table, query);
}

export function insert(table, payload) {
  return _impl.insert(table, payload);
}

export function update(table, query, payload) {
  return _impl.update(table, query, payload);
}

export function del(table, query) {
  return _impl.del(table, query);
}

export function count(table, query = 'select=*') {
  return _impl.count(table, query);
}

export function uploadFile(filePath, data, contentType) {
  return _impl.uploadFile(filePath, data, contentType);
}

async function _select(table, query = 'select=*') {
  const r = await httpRequest(buildUrl(table, query), {
    method: 'GET',
    headers: readHeaders(),
  });
  if (r.status !== 200 && r.status !== 206) {
    throw new Zin26Error(`select ${table} failed: HTTP ${r.status} ${r.text.slice(0, 200)}`);
  }
  return r.json() || [];
}

async function _selectOne(table, query) {
  const q = query.includes('limit=') ? query : `${query}&limit=1`;
  const rows = await select(table, q);
  return rows.length > 0 ? rows[0] : null;
}

async function _insert(table, payload) {
  const r = await httpRequest(buildUrl(table), {
    method: 'POST',
    headers: writeHeaders(),
    body: JSON.stringify(payload),
  });
  if (r.status !== 200 && r.status !== 201) {
    if (r.text.includes('23505')) {
      throw new Zin26Error(`duplicate: ${r.text.slice(0, 200)}`, 409, 'DUPLICATE');
    }
    throw new Zin26Error(`insert ${table} failed: HTTP ${r.status} ${r.text.slice(0, 200)}`);
  }
  return r.json() || [];
}

async function _update(table, query, payload) {
  const r = await httpRequest(buildUrl(table, query), {
    method: 'PATCH',
    headers: writeHeaders(),
    body: JSON.stringify(payload),
  });
  if (r.status !== 200 && r.status !== 204) {
    throw new Zin26Error(`update ${table} failed: HTTP ${r.status} ${r.text.slice(0, 200)}`);
  }
  return (r.text ? r.json() : []) || [];
}

async function _del(table, query) {
  if (!query) {
    throw new Zin26Error('refusing an unfiltered delete', 400, 'UNSAFE_DELETE');
  }
  const r = await httpRequest(buildUrl(table, query), {
    method: 'DELETE',
    headers: writeHeaders(),
  });
  if (r.status !== 200 && r.status !== 204) {
    throw new Zin26Error(`delete ${table} failed: HTTP ${r.status} ${r.text.slice(0, 200)}`);
  }
  return (r.text ? r.json() : []) || [];
}

export async function rpc(fn, payload = {}) {
  const r = await httpRequest(buildUrl(`rpc/${fn}`), {
    method: 'POST',
    headers: writeHeaders(),
    body: JSON.stringify(payload || {}),
  });
  if (r.status !== 200 && r.status !== 201 && r.status !== 204) {
    let detail;
    try {
      detail = (r.json() || {}).message || '';
    } catch {
      detail = r.text.slice(0, 200);
    }
    throw new Zin26Error(
      detail || `rpc ${fn} failed: HTTP ${r.status}`,
      r.status === 400 ? 400 : 500,
      detail ? 'RPC_REJECTED' : 'RPC_ERROR'
    );
  }
  return r.text ? r.json() : null;
}

async function _count(table, query = 'select=*') {
  const h = {
    ...readHeaders(),
    Prefer: 'count=exact',
    Range: '0-0',
  };
  const r = await httpRequest(buildUrl(table, query), { method: 'GET', headers: h });
  const cr = r.headers?.get?.('content-range') || '';
  if (cr.includes('/')) {
    const tail = cr.split('/').pop();
    if (/^\d+$/.test(tail)) return Number.parseInt(tail, 10);
  }
  return 0;
}

// --- Supabase Storage (payment proof screenshots) -----------------------------

export const PROOF_BUCKET = 'payment-proofs';
export const PROOF_MAX_BYTES = 5 * 1024 * 1024;
export const PROOF_MIME_EXT = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

function storageHeaders(contentType = null) {
  const h = {
    apikey: SUPABASE_KEY,
    Authorization: `Bearer ${SUPABASE_KEY}`,
  };
  if (contentType) h['Content-Type'] = contentType;
  return h;
}

export async function ensureProofBucket() {
  const r = await httpRequest(`${SUPABASE_URL}/storage/v1/bucket`, {
    method: 'POST',
    headers: storageHeaders('application/json'),
    body: JSON.stringify({
      id: PROOF_BUCKET,
      name: PROOF_BUCKET,
      public: false,
      file_size_limit: PROOF_MAX_BYTES,
      allowed_mime_types: Object.keys(PROOF_MIME_EXT),
    }),
  });
  const exists =
    r.status === 200 ||
    r.status === 201 ||
    r.text.includes('BucketAlreadyExists') ||
    r.text.includes('"409"');
  if (!exists) {
    throw new Zin26Error(`Could not prepare the proof bucket: ${r.text.slice(0, 200)}`, 502, 'STORAGE_ERROR');
  }
}

async function _uploadFile(filePath, data, contentType) {
  await ensureProofBucket();
  const h = {
    ...storageHeaders(contentType),
    'x-upsert': 'true',
  };
  const r = await httpRequest(
    `${SUPABASE_URL}/storage/v1/object/${PROOF_BUCKET}/${filePath}`,
    {
      method: 'POST',
      headers: h,
      body: data,
    },
    Math.max(TIMEOUT_MS, 30000)
  );
  if (r.status !== 200 && r.status !== 201) {
    throw new Zin26Error(`Screenshot upload failed: ${r.text.slice(0, 200)}`, 502, 'STORAGE_ERROR');
  }
  return `${PROOF_BUCKET}/${filePath}`;
}

export async function signFileUrl(objectPath, expiresIn = 3600) {
  if (!objectPath || !objectPath.includes('/')) return null;
  const idx = objectPath.indexOf('/');
  const bucket = objectPath.slice(0, idx);
  const key = objectPath.slice(idx + 1);
  const r = await httpRequest(`${SUPABASE_URL}/storage/v1/object/sign/${bucket}/${key}`, {
    method: 'POST',
    headers: storageHeaders('application/json'),
    body: JSON.stringify({ expiresIn }),
  });
  if (r.status !== 200) return null;
  const data = r.json() || {};
  const signed = data.signedURL || data.signedUrl;
  return signed ? `${SUPABASE_URL}/storage/v1${signed}` : null;
}

export { SUPABASE_URL, SUPABASE_KEY };
