/**
 * Zinnia 2026 — Admin Audit Log
 */

import { SUPABASE_URL, getHeaders } from '../config/supabase.js';
import { getAdminContext, getClientIp, getRequestContext } from '../config/requestContext.js';
import { enc, httpRequest } from './zin26Db.js';

const TIMEOUT_MS = 4000;

const _impl = {
  logAction: _logAction,
  latestAt: _latestAt,
  recent: _recent,
};

export function __setAuditOverrides(patch) {
  Object.assign(_impl, patch);
}

export function __resetAuditOverrides() {
  _impl.logAction = _logAction;
  _impl.latestAt = _latestAt;
  _impl.recent = _recent;
}

export function logAction(action, targetType = null, targetId = null, opts = {}) {
  return _impl.logAction(action, targetType, targetId, opts);
}

export function latestAt(action, targetType, targetId) {
  return _impl.latestAt(action, targetType, targetId);
}

export function recent(limit = 50, offset = 0) {
  return _impl.recent(limit, offset);
}

async function _logAction(
  action,
  targetType = null,
  targetId = null,
  { reason = null, detail = null } = {}
) {
  try {
    const admin = getAdminContext() || {};
    const req = getRequestContext()?.req;
    const ip = req ? getClientIp(req) : null;

    const r = await httpRequest(
      `${SUPABASE_URL}/rest/v1/admin_audit_log`,
      {
        method: 'POST',
        headers: getHeaders('minimal'),
        body: JSON.stringify({
          admin_id: String(admin.id ?? 'unknown'),
          admin_name: admin.name ?? 'unknown',
          action,
          target_type: targetType,
          target_id: targetId ? String(targetId) : null,
          reason,
          detail,
          ip,
        }),
      },
      TIMEOUT_MS
    );

    if (r.status === 200 || r.status === 201 || r.status === 204) {
      return true;
    }
    console.log(`[Audit] write refused for ${action}: HTTP ${r.status} ${r.text.slice(0, 200)}`);
    return false;
  } catch (e) {
    console.log(`[Audit] write failed for ${action}: ${e?.name || 'Error'}: ${e?.message || e}`);
    return false;
  }
}

async function _latestAt(action, targetType, targetId) {
  try {
    const r = await httpRequest(
      `${SUPABASE_URL}/rest/v1/admin_audit_log?select=created_at` +
        `&action=eq.${enc(action)}` +
        `&target_type=eq.${enc(targetType)}` +
        `&target_id=eq.${enc(String(targetId))}` +
        `&order=created_at.desc&limit=1`,
      { method: 'GET', headers: getHeaders() },
      TIMEOUT_MS
    );
    const rows = r.status === 200 ? r.json() : [];
    return Array.isArray(rows) && rows.length > 0 ? rows[0].created_at ?? null : null;
  } catch (e) {
    console.log(
      `[Audit] read of ${action} for ${targetId} failed: ${e?.name || 'Error'}: ${e?.message || e}`
    );
    return null;
  }
}

async function _recent(limit = 50, offset = 0) {
  try {
    const r = await httpRequest(
      `${SUPABASE_URL}/rest/v1/admin_audit_log` +
        `?select=*&order=created_at.desc&limit=${Number.parseInt(limit, 10) || 50}` +
        `&offset=${Number.parseInt(offset, 10) || 0}`,
      { method: 'GET', headers: getHeaders() },
      TIMEOUT_MS + 4000
    );
    return r.status === 200 ? r.json() || [] : [];
  } catch (e) {
    console.log(`[Audit] read failed: ${e?.name || 'Error'}: ${e?.message || e}`);
    return [];
  }
}
