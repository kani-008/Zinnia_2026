/**
 * Zinnia 2026 — Admin Authentication Service
 */

import '../config/env.js';
import bcrypt from 'bcryptjs';
import { generateAdminToken } from '../middleware/authMiddleware.js';
import { SUPABASE_URL, getHeaders } from '../config/supabase.js';
import { enc } from './zin26Db.js';

export const DISABLE_SEED_FALLBACK =
  (process.env.ADMIN_DISABLE_SEED_FALLBACK || 'false').toLowerCase() === 'true';

const _DUMMY_HASH = '$2b$12$C6UzMDM.H6dfI/f/IKcEe.uQZ9tQ4Ml3Q1Qm0v0aJ0Q0aQ0aQ0aQ0';

const _H_ADMIN = '$2b$12$5uL/sUJ8CptgUJou6Jy0xe5o1h0T05ilrXkftlA3V79PnLoxcT7rW';
const _H_TREAS = '$2b$12$/SpPPmN6vDrb.4xxCbO1NOfMjlbtAtjbzkgb8xvQsQZXnwU8pADOa';
const _H_GATE = '$2b$12$j2o4yGUR03M9ku8zkD.IdufhqWvdxK1UCGtWp3P35fpvKhO/xskm2';
const _H_FOOD = '$2b$12$JfoW6xMgCJfKsJ7BS8Blc.8/owQloH6WuZC/oLkDNMKSoRYYM2CP2';
const _H_COORD = '$2b$12$mi34h1EKd354I.swTIgnE./Jt6F4krsTUZFr3zuC5j7rQGvce4J1m';

function coord(name, event) {
  return { hash: _H_COORD, name, role: 'EVENT_COORDINATOR', events: [event] };
}

export const SEED_ADMINS = {
  admin: { hash: _H_ADMIN, name: 'System Administrator', role: 'SUPER_ADMIN', events: [] },
  treasurer: { hash: _H_TREAS, name: 'Symposium Treasurer', role: 'TREASURER', events: [] },
  gate1: { hash: _H_GATE, name: 'Main Gate Scanner 1', role: 'GATE_ADMIN', events: [] },
  gate2: { hash: _H_GATE, name: 'Main Gate Scanner 2', role: 'GATE_ADMIN', events: [] },
  food1: { hash: _H_FOOD, name: 'Food Counter 1', role: 'FOOD_ADMIN', events: [] },
  food2: { hash: _H_FOOD, name: 'Food Counter 2', role: 'FOOD_ADMIN', events: [] },

  debugging1: coord('Prabakaran D', 'DEBUGGING'),
  debugging2: coord('Deepakala', 'DEBUGGING'),
  signal1: coord('Abdul Razith', 'LAST_SIGNAL'),
  signal2: coord('Sri Karthika', 'LAST_SIGNAL'),
  sql1: coord('Vignesh', 'LOST_IN_SQL'),
  sql2: coord('Indhumathi', 'LOST_IN_SQL'),
  gadget1: coord('Muhammed Umer', 'GADGET_CODES'),
  gadget2: coord('Swathi', 'GADGET_CODES'),
  paper1: coord('Kanishkar', 'PAPER_PRESENTATION'),
  paper2: coord('Karishma', 'PAPER_PRESENTATION'),
  borderland1: coord('Praveenraja', 'BORDERLAND'),
  borderland2: coord('Kaviyasri', 'BORDERLAND'),
  strike1: coord('Sivabalan', 'THINK_STRIKE_WIN'),
  strike2: coord('Yogeshwari', 'THINK_STRIKE_WIN'),
  plottwist1: coord('Hariharan', 'PLOT_TWIST'),
  plottwist2: coord('Akshaya', 'PLOT_TWIST'),
  film1: coord('Aswin Sanjeev Kumar', 'SHORT_FILM'),
  film2: coord('Harshini', 'SHORT_FILM'),
};

export const RETIRED_USERNAMES = {
  superadmin: 'admin',
  gate: 'gate1',
  food: 'food1',
  debugging: 'debugging1',
  signal: 'signal1',
  sql: 'sql1',
  gadget: 'gadget1',
  paper: 'paper1',
  borderland: 'borderland1',
  strike: 'strike1',
  plottwist: 'plottwist1',
  film: 'film1',
};

function bcryptOk(password, storedHash) {
  try {
    return bcrypt.compareSync(password, storedHash || '');
  } catch {
    return false;
  }
}

async function fromDatabase(username) {
  try {
    const r = await fetch(
      `${SUPABASE_URL}/rest/v1/admin_users` +
        `?username=eq.${enc(username)}&is_active=eq.true` +
        '&select=id,username,password_hash,name,role',
      { headers: getHeaders(), signal: AbortSignal.timeout(6000) }
    );
    if (r.status !== 200) return null;
    const rows = await r.json();
    return Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
  } catch (e) {
    console.log(`[Auth] admin_users lookup failed: ${e?.name || 'Error'}: ${e?.message || e}`);
    return null;
  }
}

async function allowedEvents(adminUserId) {
  try {
    const r = await fetch(
      `${SUPABASE_URL}/rest/v1/admin_event_scope` +
        `?admin_user_id=eq.${enc(adminUserId)}&select=event_code`,
      { headers: getHeaders(), signal: AbortSignal.timeout(6000) }
    );
    if (r.status === 200) {
      const rows = await r.json();
      if (Array.isArray(rows)) {
        return rows.filter((row) => row.event_code).map((row) => row.event_code);
      }
    }
  } catch (e) {
    console.log(
      `[Auth] admin_event_scope lookup failed: ${e?.name || 'Error'}: ${e?.message || e}`
    );
  }
  return [];
}

export async function authenticateAdmin(usernameOrEmail, password) {
  const raw = (usernameOrEmail || '').trim().toLowerCase();
  const pwd = (password || '').trim();

  if (!raw || !pwd) {
    return {
      success: false,
      error_code: 'INVALID_INPUT',
      message: 'Username and password are required.',
    };
  }

  const username = raw.includes('@') ? raw.split('@')[0] : raw;
  let profile = null;

  const row = await fromDatabase(username);
  if (row) {
    if (bcryptOk(pwd, row.password_hash || '')) {
      profile = {
        id: String(row.id),
        username: row.username,
        name: row.name,
        role: String(row.role).toUpperCase(),
        allowed_events: await allowedEvents(String(row.id)),
      };
    }
  } else if (!DISABLE_SEED_FALLBACK) {
    const seed = SEED_ADMINS[username];
    if (seed && bcryptOk(pwd, seed.hash)) {
      console.log(
        `[Auth] SEED FALLBACK used for '${username}'. These credentials are ` +
          'public in git history - rotate them and set ADMIN_DISABLE_SEED_FALLBACK=true.'
      );
      profile = {
        id: `seed_${username}`,
        username,
        name: seed.name,
        role: seed.role,
        allowed_events: seed.events,
      };
    }
  } else {
    bcryptOk(pwd, _DUMMY_HASH);
  }

  if (!profile) {
    if (!row) {
      bcryptOk(pwd, _DUMMY_HASH);
    }
    const replacement = RETIRED_USERNAMES[username];
    if (replacement) {
      return {
        success: false,
        error_code: 'ACCOUNT_RETIRED',
        message: `The '${username}' account was merged into '${replacement}'. Sign in as '${replacement}' instead.`,
      };
    }
    return {
      success: false,
      error_code: 'INVALID_CREDENTIALS',
      message: 'Invalid username or password.',
    };
  }

  return {
    success: true,
    message: `Signed in as ${profile.name}.`,
    user: profile,
    allowed_events: profile.allowed_events,
    token: generateAdminToken(profile),
  };
}
