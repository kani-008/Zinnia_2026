import { AsyncLocalStorage } from 'node:async_hooks';

const storage = new AsyncLocalStorage();

/**
 * Bind an async request lifecycle to an isolated context store
 * holding { req, admin, participantUserId, snapshot }.
 */
export function runWithRequestContext(req, fn) {
  return storage.run(
    {
      req,
      admin: null,
      participantUserId: null,
      snapshot: null,
    },
    fn
  );
}

export function getRequestContext() {
  return storage.getStore() || null;
}

export function getAdminContext() {
  const ctx = storage.getStore();
  if (ctx?.admin) return ctx.admin;
  if (ctx?.req?.admin) return ctx.req.admin;
  return null;
}

export function setAdminContext(admin) {
  const ctx = storage.getStore();
  if (ctx) {
    ctx.admin = admin;
    if (ctx.req) ctx.req.admin = admin;
  }
}

export function getClientIp(req) {
  const target = req || getRequestContext()?.req;
  if (!target) return '127.0.0.1';
  const fwd = target.headers?.['x-forwarded-for'] || '';
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  return target.ip || target.socket?.remoteAddress || '127.0.0.1';
}
