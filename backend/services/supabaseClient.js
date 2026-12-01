/**
 * Zinnia 2026 — Thin PostgREST Client (public schema)
 */

import { SUPABASE_URL, getHeaders } from '../config/supabase.js';
import { httpRequest } from './zin26Db.js';

const DEFAULT_TIMEOUT_MS = 8000;

function urlFor(path) {
  return `${SUPABASE_URL}/rest/v1/${path.replace(/^\/+/, '')}`;
}

export async function get(path, timeoutMs = DEFAULT_TIMEOUT_MS) {
  try {
    const r = await httpRequest(urlFor(path), { method: 'GET', headers: getHeaders() }, timeoutMs);
    if (r.status === 200) {
      return [true, r.json()];
    }
    console.log(`[Supabase GET ${r.status}] ${path} :: ${r.text.slice(0, 200)}`);
    return [false, []];
  } catch (e) {
    console.log(`[Supabase GET error] ${path} :: ${e?.message || e}`);
    return [false, []];
  }
}

export async function getOne(path) {
  const [ok, rows] = await get(path);
  if (ok && Array.isArray(rows) && rows.length > 0) {
    return rows[0];
  }
  return null;
}

export async function count(path) {
  try {
    const headers = {
      ...getHeaders(),
      Prefer: 'count=exact',
      Range: '0-0',
    };
    const r = await httpRequest(urlFor(path), { method: 'GET', headers }, DEFAULT_TIMEOUT_MS);
    const cr = r.headers?.get?.('content-range') || '';
    if (cr.includes('/')) {
      const total = cr.split('/').pop();
      return /^\d+$/.test(total) ? Number.parseInt(total, 10) : 0;
    }
  } catch (e) {
    console.log(`[Supabase count error] ${path} :: ${e?.message || e}`);
  }
  return 0;
}

export async function patch(path, payload) {
  try {
    const r = await httpRequest(
      urlFor(path),
      {
        method: 'PATCH',
        headers: getHeaders(),
        body: JSON.stringify(payload),
      },
      DEFAULT_TIMEOUT_MS
    );
    if (r.status === 200 || r.status === 201 || r.status === 204) {
      const body = r.text ? r.json() : [];
      return [true, Array.isArray(body) ? body : [body]];
    }
    console.log(`[Supabase PATCH ${r.status}] ${path} :: ${r.text.slice(0, 200)}`);
    return [false, []];
  } catch (e) {
    console.log(`[Supabase PATCH error] ${path} :: ${e?.message || e}`);
    return [false, []];
  }
}

export async function post(path, payload) {
  try {
    const r = await httpRequest(
      urlFor(path),
      {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify(payload),
      },
      DEFAULT_TIMEOUT_MS
    );
    if (r.status === 200 || r.status === 201 || r.status === 204) {
      return [true, r.text ? r.json() : {}];
    }
    console.log(`[Supabase POST ${r.status}] ${path} :: ${r.text.slice(0, 200)}`);
    return [false, { status_code: r.status, text: r.text }];
  } catch (e) {
    console.log(`[Supabase POST error] ${path} :: ${e?.message || e}`);
    return [false, { error: String(e?.message || e) }];
  }
}

export async function rpc(fn, payload = null) {
  return post(`rpc/${fn}`, payload || {});
}

export async function getSettings() {
  const [ok, rows] = await get('app_settings?select=key,value');
  if (!ok || !Array.isArray(rows)) return {};
  const out = {};
  for (const r of rows) {
    if (r && 'key' in r) out[r.key] = r.value;
  }
  return out;
}

export async function getSetting(key, defaultVal = null) {
  const row = await getOne(`app_settings?key=eq.${key}&select=value`);
  return row ? row.value : defaultVal;
}
